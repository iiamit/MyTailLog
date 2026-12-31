#!/usr/bin/env python3
"""External, read-only Supabase workload and organization egress monitoring."""
import datetime as dt
import hashlib
import json
import math
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

UTC = dt.timezone.utc
API = "https://api.supabase.com"
LIMIT = 1_048_576


class MonitorError(Exception):
    """Only static, non-sensitive diagnostics may leave this process."""


class BillingPending(MonitorError):
    """A new billing cycle has no completed hour to query yet."""


class ApiError(MonitorError):
    def __init__(self, status, unavailable=False):
        super().__init__("Provider request failed")
        self.status = status
        self.unavailable = unavailable


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_json(url, token, payload=None, key=None):
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json",
               "User-Agent": "MyTailLog-Usage-Monitor/1.0"}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    if key:
        headers["Idempotency-Key"] = key
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=25) as response:
            raw = response.read(LIMIT + 1)
    except urllib.error.HTTPError as exc:
        # Inspect only a bounded error marker; never log, email, or retain its body.
        raw = exc.read(4096)
        unavailable = exc.code == 403 and b"not available yet" in raw.lower()
        raise ApiError(exc.code, unavailable) from None
    except (OSError, TimeoutError, urllib.error.URLError):
        raise MonitorError("Provider connection failed") from None
    if len(raw) > LIMIT:
        raise MonitorError("Provider response too large")
    try:
        return json.loads(raw)
    except (ValueError, UnicodeError):
        raise MonitorError("Invalid provider response") from None


def timestamp(value):
    if not isinstance(value, str):
        raise MonitorError("Invalid timestamp")
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise MonitorError("Missing timestamp timezone")
    return parsed.astimezone(UTC)


def iso(value):
    return value.isoformat().replace("+00:00", "Z")


def number(value):
    if isinstance(value, bool) or not isinstance(value, (float, int)) or value < 0 or (isinstance(value, float) and not math.isfinite(value)):
        raise MonitorError("Invalid usage quantity")
    return value


def config(env):
    required = ("SUPABASE_MONITOR_TOKEN", "SUPABASE_MONITOR_ORG", "SUPABASE_MONITOR_PROJECTS",
                "RESEND_API_KEY", "OPS_EMAIL", "OPS_EMAIL_FROM")
    cfg = {k: env.get(k, "") for k in required}
    if any(not v or any(ord(c) < 32 for c in v) for v in cfg.values()):
        raise MonitorError("Missing or invalid configuration")
    if not re.fullmatch(r"[\w-]+", cfg["SUPABASE_MONITOR_ORG"], re.ASCII):
        raise MonitorError("Invalid organization configuration")
    refs = cfg["SUPABASE_MONITOR_PROJECTS"].split(",")
    if not 1 <= len(refs) <= 50 or len(set(refs)) != len(refs) or any(not re.fullmatch(r"[a-z]{20}", x) for x in refs):
        raise MonitorError("Invalid project configuration")
    for name in ("OPS_EMAIL", "OPS_EMAIL_FROM"):
        if not re.fullmatch(r"[^\s<>@,]+@[^\s<>@,]+\.[^\s<>@,]+", cfg[name]):
            raise MonitorError("Invalid email configuration")
    cfg["refs"] = refs
    try:
        cfg["warning"] = int(env.get("SUPABASE_REQUEST_WARNING") or "5000")
        cfg["critical"] = int(env.get("SUPABASE_REQUEST_CRITICAL") or "20000")
        cfg["budget"] = int(env.get("SUPABASE_EGRESS_TARGET_BYTES") or "5000000000")
    except ValueError:
        raise MonitorError("Invalid limit configuration") from None
    if not 0 < cfg["warning"] < cfg["critical"] or cfg["budget"] <= 0:
        raise MonitorError("Invalid limit configuration")
    cfg["token_expiry"] = timestamp(env["SUPABASE_MONITOR_TOKEN_EXPIRES_AT"]) if env.get("SUPABASE_MONITOR_TOKEN_EXPIRES_AT") else None
    return cfg


def request_count(get, ref, end):
    start = end - dt.timedelta(hours=1)
    # Static SQL; no credentials, project names, user data, or dynamic SQL input.
    query = urllib.parse.urlencode({
        "sql": "SELECT count() AS requests FROM logs WHERE source='edge_logs'",
        "iso_timestamp_start": iso(start), "iso_timestamp_end": iso(end),
    })
    data = get(f"/v1/projects/{ref}/analytics/endpoints/logs?{query}")
    if not isinstance(data, dict):
        raise MonitorError("Invalid request aggregate")
    rows = data.get("result")
    if data.get("error") or not isinstance(rows, list) or len(rows) != 1:
        raise MonitorError("Invalid request aggregate")
    count = number(rows[0]["requests"])
    if int(count) != count:
        raise MonitorError("Invalid request aggregate")
    return count


def uncached(value):
    variants = value["variants"]
    matches = [v for v in variants if v["variant"] == "uncached"]
    if len(matches) != 1:
        raise MonitorError("Missing uncached usage")
    return number(matches[0]["quantity"])


def billing_usage(get, org, now):
    """Return real meter quantity, not request-derived or network estimates."""
    subscription = get(f"/v2/organizations/{org}/billing/subscription")["data"]["attributes"]
    cycle = subscription["billing_cycle"]
    start, finish = timestamp(cycle["start"]), timestamp(cycle["end"])
    if not start <= now < finish or finish - start > dt.timedelta(days=35):
        raise MonitorError("Stale billing cycle")
    catalog = get("/v2/public/usage-meter-catalog")["data"]
    definitions = [x["attributes"] for x in catalog if x["id"] == "egress"]
    if len(definitions) != 1 or definitions[0]["unit"] != "byte" or definitions[0]["cycle_aggregation"] != "sum":
        raise MonitorError("Unsupported billing meter")
    end = now.replace(minute=0, second=0, microsecond=0)
    if end <= start:
        raise BillingPending("Billing window not complete")
    params = urllib.parse.urlencode({"start_at": iso(start), "end_at": iso(end), "variants": "uncached"})
    data = get(f"/v2/organizations/{org}/usage/meters/egress?{params}")["data"]
    attrs = data["attributes"]
    # API rounds billing windows out to hour boundaries.
    expected_start = start.replace(minute=0, second=0, microsecond=0)
    if data["id"] != "egress" or attrs["aggregation"] != "sum" or timestamp(attrs["start_at"]) != expected_start or timestamp(attrs["end_at"]) != end:
        raise MonitorError("Stale or mismatched billing window")
    total = uncached(attrs["summary"])
    previous = expected_start
    completed_days = 0
    bucket_total = 0
    for bucket in attrs["buckets"]:
        left, right = timestamp(bucket["start_at"]), timestamp(bucket["end_at"])
        if left != previous or right <= left or right > end:
            raise MonitorError("Incomplete billing buckets")
        bucket_total += uncached(bucket)
        previous = right
        if right - left == dt.timedelta(days=1):
            completed_days += 1
    if previous != end or not math.isclose(bucket_total, total, rel_tol=1e-12, abs_tol=0.01):
        raise MonitorError("Stale or inconsistent billing buckets")
    # Provider windows do not expose ingestion watermarks: never promise real-time completeness.
    projected = total * (finish - start).total_seconds() / (end - start).total_seconds() if completed_days >= 7 else None
    return total, projected


def idempotency_key(org, day, kind):
    return "supabase-usage-" + hashlib.sha256(f"{org}|{day}|{kind}".encode()).hexdigest()


def notify(cfg, now, kind, message, send=request_json):
    # Content must stay identical for a daily key: Resend rejects changed payloads.
    dashboard = "https://supabase.com/dashboard/org/" + cfg["SUPABASE_MONITOR_ORG"] + "/usage"
    payload = {"from": cfg["OPS_EMAIL_FROM"], "to": [cfg["OPS_EMAIL"]],
               "subject": "MyTailLog infrastructure monitor: " + kind,
               "text": message + "\n\n" + dashboard + "\n\nRequest counts are activity signals, not billed egress. Billing data may lag. Expect a private daily monitor message; if it stops, inspect the scheduled workflow and email delivery."}
    result = send("https://api.resend.com/emails", cfg["RESEND_API_KEY"], payload,
                  idempotency_key(cfg["SUPABASE_MONITOR_ORG"], now.date().isoformat(), kind))
    if not isinstance(result, dict) or not isinstance(result.get("id"), str) or not result["id"]:
        raise MonitorError("Email delivery was not accepted")


def run(cfg, now, get, send=request_json):
    failed = False
    expiry = cfg.get("token_expiry")
    if expiry is not None and expiry <= now + dt.timedelta(days=7):
        notify(cfg, now, "credential-expiry", "The monitoring credential expires within seven days or has expired. Rotate the repository secret and its expiry timestamp. Monitoring cannot continue after expiry.", send)
        if expiry <= now:
            return 1
    end = now.replace(minute=0, second=0, microsecond=0)
    try:
        count = sum(request_count(get, ref, end) for ref in cfg["refs"])
        level = "critical" if count >= cfg["critical"] else "warning" if count >= cfg["warning"] else None
        if level:
            notify(cfg, now, "request-" + level,
                   "Combined project request activity exceeded the configured hourly " + level + " threshold. Review worker schedules and API traffic.", send)
    except (MonitorError, KeyError, TypeError, ValueError, AttributeError, IndexError, OverflowError):
        failed = True
        notify(cfg, now, "request-source-failure", "Request monitoring is UNKNOWN. The aggregate source failed or returned invalid data. Investigate monitor access and provider health.", send)
    try:
        actual, projection = billing_usage(get, cfg["SUPABASE_MONITOR_ORG"], now)
        thresholds = [p for p in (60, 80, 90, 100) if actual >= cfg["budget"] * p / 100]
        if thresholds:
            level = max(thresholds)
            notify(cfg, now, "egress-" + str(level),
                   f"Provider-metered uncached organization egress reached at least {level}% of the configured internal target. This target is independent of the subscription allowance.", send)
        if projection is not None and projection >= cfg["budget"]:
            notify(cfg, now, "egress-forecast", "A linear projection of provider-metered uncached usage reaches the internal target before the billing cycle ends. This is a forecast, not a billed total.", send)
        notify(cfg, now, "billing-heartbeat", "The scheduled request and billed-egress monitor ran. Billing meter windows were validated through the latest closed hour; provider ingestion can lag. Review the dashboard for current totals. No warning email is a guarantee of remaining allowance. If this daily message stops, inspect the scheduled workflow and notification delivery.", send)
    except BillingPending:
        notify(cfg, now, "billing-window-pending", "Actual organization egress is UNKNOWN until the new billing cycle has a complete hour. Monitoring will retry on its next scheduled run; check the dashboard for current usage.", send)
    except ApiError as exc:
        if exc.unavailable:
            notify(cfg, now, "billing-unknown", "Actual organization egress is UNKNOWN because the provider billing API is not available. Request warnings do not guarantee detection before the internal egress target. Check the provider usage dashboard.", send)
        else:
            failed = True
            notify(cfg, now, "billing-source-failure", "Actual organization egress is UNKNOWN. The billing source failed. Check credentials, permissions and provider health.", send)
    except (MonitorError, KeyError, TypeError, ValueError, AttributeError, IndexError, OverflowError):
        failed = True
        notify(cfg, now, "billing-source-failure", "Actual organization egress is UNKNOWN. The billing source failed. Check credentials, permissions and provider health.", send)
    return 1 if failed else 0


def main():
    try:
        cfg = config(os.environ)
        get = lambda path: request_json(API + path, cfg["SUPABASE_MONITOR_TOKEN"])
        status = run(cfg, dt.datetime.now(UTC), get)
        print("Monitor completed; billed egress may be UNKNOWN. See private notification." if not status else "Monitor source failed; inspect private notification.")
        return status
    except Exception:
        # Fail closed without traceback, request URLs, identifiers, secrets or provider bodies.
        print("Monitor failed; verify configuration, source access and notification delivery.")
        return 1


if __name__ == "__main__":
    sys.exit(main())
