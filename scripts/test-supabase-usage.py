#!/usr/bin/env python3
"""Offline contract and failure-path checks; never sends mail or calls a provider."""
import contextlib
import datetime as dt
import importlib.util
import io
import pathlib
import unittest
import urllib.error
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("usage_monitor", pathlib.Path(__file__).with_name("check-supabase-usage.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
NOW = dt.datetime(2026, 12, 15, 12, 23, tzinfo=m.UTC)
ENV = {"SUPABASE_MONITOR_TOKEN": "private-token", "SUPABASE_MONITOR_ORG": "private-org",
       "SUPABASE_MONITOR_PROJECTS": "a" * 20 + "," + "b" * 20,
       "RESEND_API_KEY": "private-mail-token", "OPS_EMAIL": "ops@example.test",
       "OPS_EMAIL_FROM": "monitor@example.test"}


def fixture(now=NOW, total=1_000_000_000):
    """Public v2 documented envelope/field names, synthetic quantities only.

    https://supabase.com/docs/reference/api/v2-get-organization-usage-meter
    https://supabase.com/docs/reference/api/v2-get-organization-billing-subscription
    https://supabase.com/docs/reference/api/v2-get-usage-meter-catalog
    """
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    finish = (start.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    end = now.replace(minute=0, second=0, microsecond=0)
    def quantity(amount):
        return {"quantity": amount + 9_000_000_000, "breakdown": [], "variants": [
            {"variant": "cached", "quantity": 9_000_000_000, "breakdown": []},
            {"variant": "uncached", "quantity": amount, "breakdown": []}]}
    bounds = [start]
    while bounds[-1] + dt.timedelta(days=1) < end:
        bounds.append(bounds[-1] + dt.timedelta(days=1))
    bounds.append(end)
    buckets = [{"start_at": m.iso(left), "end_at": m.iso(right),
                **quantity(total if index == 0 else 0)}
               for index, (left, right) in enumerate(zip(bounds, bounds[1:]))]
    return {
        "subscription": {"data": {"attributes": {"billing_cycle": {"start": m.iso(start), "end": m.iso(finish)}}}},
        "catalog": {"data": [{"id": "egress", "attributes": {"unit": "byte", "cycle_aggregation": "sum"}}]},
        "meter": {"data": {"id": "egress", "attributes": {
            "start_at": m.iso(start), "end_at": m.iso(end), "granularity": "day", "aggregation": "sum",
            "summary": quantity(total), "buckets": buckets}}},
    }


class MonitorTests(unittest.TestCase):
    def setUp(self):
        self.cfg = m.config(ENV)
        self.payloads = []

    def send(self, url, token, payload, key):
        self.payloads.append((payload, key))
        return {"id": "accepted"}

    def getter(self, data=None, counts=(1, 2), billing_error=None):
        data = data or fixture()
        def get(path):
            if "/analytics/" in path:
                return {"result": [{"requests": counts[0] if "/" + "a" * 20 + "/" in path else counts[1]}]}
            if billing_error:
                raise billing_error
            return data["subscription" if path.endswith("subscription") else "catalog" if path.endswith("catalog") else "meter"]
        return get

    def kinds(self):
        return [x[0]["subject"].split(": ", 1)[1] for x in self.payloads]

    def test_empty_workflow_variables_use_defaults_and_bad_config_rejected(self):
        env = dict(ENV, SUPABASE_REQUEST_WARNING="", SUPABASE_REQUEST_CRITICAL="", SUPABASE_EGRESS_TARGET_BYTES="")
        self.assertEqual(m.config(env)["budget"], 5_000_000_000)
        for changes in ({"OPS_EMAIL": "bad\naddress"}, {"SUPABASE_MONITOR_PROJECTS": "../secret"},
                        {"SUPABASE_REQUEST_CRITICAL": "1"}, {"SUPABASE_EGRESS_TARGET_BYTES": "no"}):
            with self.subTest(changes=changes), self.assertRaises(m.MonitorError):
                m.config(dict(ENV, **changes))

    def test_actual_uncached_bytes_not_cached_total_and_daily_heartbeat(self):
        actual, forecast = m.billing_usage(self.getter(), "private-org", NOW)
        self.assertEqual(actual, 1_000_000_000)
        self.assertGreater(forecast, actual)
        self.assertEqual(m.run(self.cfg, NOW, self.getter(), self.send), 0)
        self.assertEqual(self.kinds(), ["billing-heartbeat"])

    def test_threshold_boundaries_combined_projects_and_forecast(self):
        for actual, expected in ((2_999_999_999, None), (3_000_000_000, "egress-60"),
                                 (4_000_000_000, "egress-80"), (4_500_000_000, "egress-90"),
                                 (5_000_000_000, "egress-100")):
            self.payloads.clear()
            m.run(self.cfg, NOW, self.getter(fixture(total=actual)), self.send)
            self.assertEqual(next((k for k in self.kinds() if k in ("egress-60", "egress-80", "egress-90", "egress-100")), None), expected)
        self.payloads.clear()
        m.run(self.cfg, NOW, self.getter(counts=(2500, 2500)), self.send)
        self.assertIn("request-warning", self.kinds())
        self.payloads.clear()
        m.run(self.cfg, NOW, self.getter(fixture(total=2_900_000_000), counts=(10_000, 10_000)), self.send)
        self.assertIn("request-critical", self.kinds())
        self.assertIn("egress-forecast", self.kinds())

    def test_new_cycle_uses_its_own_bounds_and_does_not_forecast_partial_days(self):
        now = NOW.replace(day=1)
        total, forecast = m.billing_usage(self.getter(fixture(now=now)), "private-org", now)
        self.assertEqual(total, 1_000_000_000)
        self.assertIsNone(forecast)

    def test_first_cycle_hour_is_pending_not_zero_or_source_failure(self):
        now = NOW.replace(day=1, hour=0)
        self.assertEqual(m.run(self.cfg, now, self.getter(fixture(now=now)), self.send), 0)
        self.assertEqual(self.kinds(), ["billing-window-pending"])

    def test_stale_incomplete_inconsistent_and_invalid_billing_data_fail_closed(self):
        mutations = [
            lambda d: d["subscription"]["data"]["attributes"]["billing_cycle"].update(end="2026-12-10T00:00:00Z"),
            lambda d: d["meter"]["data"]["attributes"].update(end_at="2026-12-14T00:00:00Z"),
            lambda d: d["meter"]["data"]["attributes"]["buckets"].pop(),
            lambda d: d["meter"]["data"]["attributes"]["buckets"][0]["variants"][1].update(quantity=0),
            lambda d: d["meter"]["data"]["attributes"]["summary"].update(variants=[]),
            lambda d: d["meter"]["data"]["attributes"]["summary"]["variants"].append({"variant": "uncached", "quantity": 0}),
            lambda d: d["meter"]["data"]["attributes"]["summary"]["variants"][1].update(quantity=float("nan")),
            lambda d: d["catalog"]["data"][0]["attributes"].update(unit="GB"),
        ]
        for mutation in mutations:
            data = fixture()
            mutation(data)
            self.payloads.clear()
            self.assertEqual(m.run(self.cfg, NOW, self.getter(data), self.send), 1)
            self.assertIn("billing-source-failure", self.kinds())
            self.assertNotIn("billing-heartbeat", self.kinds())

    def test_malformed_request_aggregate_does_not_look_like_zero(self):
        for response in (None, {}, [], {"result": []}, {"result": [{"requests": -1}]},
                         {"result": [{"requests": True}]}, {"result": [{"requests": 1.5}]},
                         {"result": [{"requests": "1"}]}, {"result": [{"requests": None}]}):
            normal = self.getter()
            self.payloads.clear()
            def get(path):
                return response if "/analytics/" in path else normal(path)
            self.assertEqual(m.run(self.cfg, NOW, get, self.send), 1)
            self.assertIn("request-source-failure", self.kinds())

    def test_closed_hour_query_and_no_request_derived_bytes(self):
        paths = []
        m.request_count(lambda path: paths.append(path) or {"result": [{"requests": 20000}]}, "a" * 20, NOW.replace(minute=0))
        self.assertIn("2026-12-15T11%3A00%3A00Z", paths[0])
        self.assertIn("2026-12-15T12%3A00%3A00Z", paths[0])
        m.run(self.cfg, NOW, self.getter(counts=(1_000_000, 1_000_000), billing_error=m.ApiError(403, True)), self.send)
        self.assertEqual(self.kinds(), ["request-critical", "billing-unknown"])

    def test_known_alpha_unavailable_warns_unknown_auth_failure_fails(self):
        for error, status, kind in ((m.ApiError(403, True), 0, "billing-unknown"),
                                    (m.ApiError(401), 1, "billing-source-failure"),
                                    (m.MonitorError("sensitive"), 1, "billing-source-failure")):
            self.payloads.clear()
            self.assertEqual(m.run(self.cfg, NOW, self.getter(billing_error=error), self.send), status)
            self.assertEqual(self.kinds(), [kind])

    def test_daily_idempotency_same_payload_different_day_and_escalation(self):
        m.notify(self.cfg, NOW, "request-warning", "constant", self.send)
        m.notify(self.cfg, NOW + dt.timedelta(hours=1), "request-warning", "constant", self.send)
        self.assertEqual(self.payloads[0], self.payloads[1])
        self.assertNotEqual(m.idempotency_key("private-org", "2026-12-16", "request-warning"), self.payloads[0][1])
        self.assertNotEqual(m.idempotency_key("private-org", "2026-12-15", "request-critical"), self.payloads[0][1])
        self.assertNotIn("private-org", self.payloads[0][1])

    def test_notification_failure_fails(self):
        for response in (None, {}, {"id": ""}):
            with self.assertRaises(m.MonitorError):
                m.run(self.cfg, NOW, self.getter(billing_error=m.ApiError(403, True)), lambda *args: response)

    def test_expiry_warning_and_expired_credential_stop(self):
        self.cfg["token_expiry"] = NOW + dt.timedelta(days=6)
        self.assertEqual(m.run(self.cfg, NOW, self.getter(), self.send), 0)
        self.assertIn("credential-expiry", self.kinds())
        self.cfg["token_expiry"] = NOW
        self.assertEqual(m.run(self.cfg, NOW, lambda _: self.fail("Expired credential used"), self.send), 1)

    def test_http_timeouts_oversized_malformed_and_errors_are_sanitized(self):
        class Response(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *args): self.close()
        for raw in (b"not json private", b"{" + b"x" * m.LIMIT):
            with patch.object(m.urllib.request, "build_opener") as opener:
                opener.return_value.open.return_value = Response(raw)
                with self.assertRaises(m.MonitorError):
                    m.request_json("https://api.supabase.com/private", "secret")
                self.assertEqual(opener.return_value.open.call_args.kwargs["timeout"], 25)
                request = opener.return_value.open.call_args.args[0]
                self.assertEqual(request.get_header("User-agent"), "MyTailLog-Usage-Monitor/1.0")
        for error in (TimeoutError("private"), urllib.error.URLError("private"),
                      urllib.error.HTTPError("private", 401, "secret", {}, io.BytesIO(b"private"))):
            with patch.object(m.urllib.request, "build_opener") as opener:
                opener.return_value.open.side_effect = error
                with self.assertRaises(m.MonitorError) as caught:
                    m.request_json("https://api.supabase.com/private", "secret")
                self.assertNotIn("private", str(caught.exception))
                self.assertNotIn("secret", str(caught.exception))
        self.assertIsNone(m.NoRedirect().redirect_request(None, None, 302, "", {}, "https://example.test"))

    def test_main_never_prints_secrets_identifiers_payload_or_traceback(self):
        output = io.StringIO()
        with patch.dict(m.os.environ, ENV, clear=True), patch.object(m, "request_json", side_effect=RuntimeError("private-org private-token ops@example.test")), contextlib.redirect_stdout(output):
            self.assertEqual(m.main(), 1)
        for private in ("private-org", "private-token", "ops@example.test", "Traceback"):
            self.assertNotIn(private, output.getvalue())


if __name__ == "__main__":
    unittest.main()
