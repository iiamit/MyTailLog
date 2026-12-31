# Supabase usage monitor

The `Supabase usage monitor` GitHub Actions workflow runs hourly outside the
application and database. It makes read-only Management API calls and sends
private operational emails through Resend. It does not query aircraft records,
run on clients, or add database tables. Run its offline checks with:

```sh
python3 scripts/test-supabase-usage.py
```

## Configuration

Repository secrets:

| Secret | Value |
| --- | --- |
| `SUPABASE_MONITOR_TOKEN` | Dedicated fine-grained read-only PAT with organization billing and monitored-project analytics/logs read access |
| `SUPABASE_MONITOR_ORG` | Organization slug |
| `SUPABASE_MONITOR_PROJECTS` | Comma-separated project references, without spaces |
| `RESEND_API_KEY` | Sending key for the verified sender domain |
| `OPS_EMAIL` | Operational recipient |
| `OPS_EMAIL_FROM` | Verified sender email address |
| `SUPABASE_MONITOR_TOKEN_EXPIRES_AT` | Optional ISO 8601 timestamp with timezone; warns seven days before expiry and refuses an expired token |

Repository variables (optional; empty values use defaults):

| Variable | Default | Meaning |
| --- | ---: | --- |
| `SUPABASE_EGRESS_TARGET_BYTES` | `5000000000` | Internal uncached egress target, independent of current subscription allowance |
| `SUPABASE_REQUEST_WARNING` | `5000` | Combined monitored-project requests in the last closed UTC hour |
| `SUPABASE_REQUEST_CRITICAL` | `20000` | Higher request activity threshold |

No token-expiry claim is made without an explicit expiry timestamp. Review PAT
permissions and rotate the token according to the organization's credential
policy. This monitor does not need database write permissions.

## Signals and limitations

- **Billed egress:** The official v2 meter is checked against the current billing
  cycle and catalog unit/aggregation. Only uncached bytes are used. Cached usage
  is a separate allowance and is not added. Contiguous buckets and their sum must
  match the returned summary. Thresholds are 60%, 80%, 90%, and 100% of the
  internal target. After seven complete daily buckets, a linear forecast can
  warn that the target will be reached before the cycle ends.
- **API availability:** The v2 billing API is Alpha and may return 403 with
  `not available yet`. That produces a daily **UNKNOWN** email, while request
  activity monitoring continues. Other source failures notify privately and
  fail the workflow. Missing, malformed or stale windows never mean zero usage.
  Valid windows do not prove ingestion is current: Supabase can report late data.
- **Request activity:** Only a scalar count from `edge_logs` is requested for the
  last closed hour per project. Counts detect request storms, not bytes. They
  cannot establish whether a bandwidth cap is near and must not be converted
  into billing estimates. Aggregate log queries can themselves incur log-query
  usage; inspect that usage before expanding frequency or scope.
- **Email heartbeat:** Expect a daily billing heartbeat or UNKNOWN/source-failure
  message. Identical daily alert types use Resend idempotency keys to suppress
  hourly duplicates; escalation has its own key. Delivery failures fail the job.
  A successful API acceptance is not proof of inbox delivery.
- **Scheduler:** GitHub schedules may be delayed and public-repository schedules
  can be disabled after 60 days without repository activity. Enable GitHub
  workflow-failure notifications and investigate any missing daily message.
  Workflow failure notifications are the fallback when email access breaks.
  No monitor in this repository can notify if GitHub itself stops executing it.

There is no automatic service shutdown: an activity spike may be legitimate, and
cutting off user access would create an outage. Review the private alert and the
Supabase usage dashboard before changing infrastructure or subscription settings.

The public workflow prints generic health information only. It uploads no usage
artifacts and prints no project identifiers, recipients, provider payloads, or
raw provider errors. Do not add verbose HTTP/debug logging to its run step.

Official references: [Egress usage](https://supabase.com/docs/guides/platform/manage-your-usage/egress),
[usage meter](https://supabase.com/docs/reference/api/v2-get-organization-usage-meter),
[billing cycle](https://supabase.com/docs/reference/api/v2-get-organization-billing-subscription),
and [usage catalog](https://supabase.com/docs/reference/api/v2-get-usage-meter-catalog).
