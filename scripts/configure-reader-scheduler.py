#!/usr/bin/env python3
"""Read/check the minute reader job; --apply fixes only its deadline and retries.

GOOGLE_OAUTH_ACCESS_TOKEN must identify an operator allowed to get/update this
job. Never pass tokens as arguments or print the job: its HTTP headers are secret.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

DEADLINE_SECONDS = 330
POLICY = {"attemptDeadline": f"{DEADLINE_SECONDS}s", "retryConfig": {"retryCount": 0, "maxRetryDuration": "0s"}}
UPDATE_MASK = "attemptDeadline,retryConfig.retryCount,retryConfig.maxRetryDuration"


def matches(job):
    retry = job.get("retryConfig", {})
    return (job.get("attemptDeadline") == POLICY["attemptDeadline"]
            and retry.get("retryCount", 0) == 0 and retry.get("maxRetryDuration", "0s") == "0s")


def retained(job):
    """Compare configuration privately; server-maintained execution times can change."""
    fields = ("schedule", "timeZone", "httpTarget", "pubsubTarget", "appEngineHttpTarget", "description", "state")
    return {**{k: job[k] for k in fields if k in job},
            "backoff": {k: v for k, v in job.get("retryConfig", {}).items() if k not in ("retryCount", "maxRetryDuration")}}


def configure(request, apply=False):
    before = request("GET")
    target = before.get("httpTarget", {})
    uri = urllib.parse.urlsplit(target.get("uri", ""))
    if (uri.scheme != "https" or uri.path != "/api/cron/reader" or target.get("httpMethod") != "POST"
            or before.get("schedule") != "* * * * *"):
        raise ValueError("Refusing: expected the HTTPS POST reader job scheduled every minute")
    if not apply or matches(before):
        return matches(before)
    request("PATCH", POLICY)
    after = request("GET")
    if retained(before) != retained(after):
        raise ValueError("Job configuration changed outside the requested fields; inspect it privately")
    if not matches(after):
        raise ValueError("Reader deadline/retry policy did not match after update")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--location", default="us-central1")
    parser.add_argument("--job", default="mytaillog-reader")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not all(re.fullmatch(r"[a-z0-9-]+", v) for v in (args.project, args.location, args.job)):
        parser.error("Project, location and job must contain only lowercase letters, numbers and hyphens")
    token = os.environ.get("GOOGLE_OAUTH_ACCESS_TOKEN")
    if not token:
        parser.error("Set GOOGLE_OAUTH_ACCESS_TOKEN privately before running")
    url = f"https://cloudscheduler.googleapis.com/v1/projects/{args.project}/locations/{args.location}/jobs/{args.job}"

    def request(method, payload=None):
        endpoint = url + ("?updateMask=" + UPDATE_MASK if method == "PATCH" else "")
        req = urllib.request.Request(endpoint, method=method,
                                     data=json.dumps(payload).encode() if payload is not None else None,
                                     headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
        # Fixed HTTPS API host; all path components are validated above.
        # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
        with urllib.request.urlopen(req, timeout=30) as response:
            return json.load(response)

    try:
        ok = configure(request, args.apply)
    except urllib.error.HTTPError as error:
        print(f"Scheduler API returned HTTP {error.code}; no job payload was printed", file=sys.stderr)
        return 1
    except (ValueError, OSError):
        print("Reader policy could not be verified; inspect the job privately", file=sys.stderr)
        return 1
    print("Reader scheduler policy matches" if ok else "Reader scheduler policy differs (no changes made; use --apply)")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
