"""Offline operator-policy checks: no credentials or hosted requests required."""
import copy
import importlib.util
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("reader_scheduler", Path(__file__).with_name("configure-reader-scheduler.py"))
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class ReaderSchedulerTests(unittest.TestCase):
    def setUp(self):
        self.job = {
            "schedule": "* * * * *", "timeZone": "Etc/GMT", "attemptDeadline": "180s", "state": "ENABLED",
            "httpTarget": {"uri": "https://app.example/api/cron/reader", "httpMethod": "POST",
                           "headers": {"Authorization": "Bearer private-fixture"}},
            "retryConfig": {"maxRetryDuration": "300s", "minBackoffDuration": "5s", "maxBackoffDuration": "3600s", "maxDoublings": 5},
        }
        self.calls = []

    def request(self, method, payload=None):
        self.calls.append((method, copy.deepcopy(payload)))
        if method == "PATCH":
            self.job["attemptDeadline"] = payload["attemptDeadline"]
            self.job["retryConfig"].update(payload["retryConfig"])
        return copy.deepcopy(self.job)

    def test_check_does_not_mutate_a_mismatched_job(self):
        self.assertFalse(policy.configure(self.request))
        self.assertEqual(self.calls, [("GET", None)])

    def test_apply_and_readback_preserve_auth_schedule_and_backoff(self):
        before = policy.retained(self.job)
        self.assertTrue(policy.configure(self.request, apply=True))
        self.assertEqual([method for method, _ in self.calls], ["GET", "PATCH", "GET"])
        self.assertEqual(self.calls[1][1], {"attemptDeadline": "330s", "retryConfig": {"retryCount": 0, "maxRetryDuration": "0s"}})
        self.assertEqual(policy.UPDATE_MASK, "attemptDeadline,retryConfig.retryCount,retryConfig.maxRetryDuration")
        self.assertEqual(policy.retained(self.job), before)

    def test_already_configured_job_needs_no_write_and_accepts_omitted_zero_defaults(self):
        self.job["attemptDeadline"] = "330s"
        self.job["retryConfig"].pop("maxRetryDuration")
        self.assertTrue(policy.configure(self.request, apply=True))
        self.assertEqual(self.calls, [("GET", None)])

    def test_wrong_job_cannot_have_its_retries_disabled(self):
        for field, value in [("schedule", "0 13 * * *"), ("httpTarget", {"uri": "https://app.example/api/cron/daily", "httpMethod": "POST"})]:
            with self.subTest(field=field):
                original = self.job[field]
                self.job[field] = value
                with self.assertRaises(ValueError):
                    policy.configure(self.request, apply=True)
                self.job[field] = original
        self.assertFalse(any(method == "PATCH" for method, _ in self.calls))

    def test_unexpected_configuration_change_fails_verification(self):
        def changed(method, payload=None):
            if method == "PATCH":
                self.job["httpTarget"]["headers"] = {}
            return self.request(method, payload)
        with self.assertRaisesRegex(ValueError, "outside the requested fields"):
            policy.configure(changed, apply=True)

    def test_readback_rejects_a_policy_that_was_not_applied(self):
        with self.assertRaisesRegex(ValueError, "did not match"):
            policy.configure(lambda *args: copy.deepcopy(self.job), apply=True)

    def test_worker_server_and_caller_deadlines_leave_cleanup_margin(self):
        source = (ROOT / "apps/web/src/lib/extraction/readerExecution.ts").read_text()
        values = {name: int(number.replace("_", "")) for name, number in re.findall(r"export const (READER_\w+) = ([\d_]+);", source)}
        self.assertLess(values["READER_ADMISSION_MS"], values["READER_UPSTREAM_MS"])
        self.assertLess(values["READER_UPSTREAM_MS"], values["READER_CLEANUP_MS"])
        self.assertLess(values["READER_CLEANUP_MS"], values["READER_REQUEST_SECONDS"] * 1000)
        self.assertLess(values["READER_REQUEST_SECONDS"], values["READER_SCHEDULER_SECONDS"])
        self.assertEqual(values["READER_SCHEDULER_SECONDS"], policy.DEADLINE_SECONDS)
        route = (ROOT / "apps/web/src/app/api/cron/reader/route.ts").read_text()
        self.assertEqual(int(re.search(r"export const maxDuration = (\d+)", route)[1]), values["READER_REQUEST_SECONDS"])


if __name__ == "__main__":
    unittest.main()
