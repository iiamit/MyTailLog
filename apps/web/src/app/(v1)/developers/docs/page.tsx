import Link from "next/link";
import { InformationShell } from "@/components/InformationShell";
import { CodeWell, ReadSection } from "@/components/public/Read";
import { DATA_SCOPES, SCOPE_LABELS } from "@/lib/oauth/scopes";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "API documentation",
  description: "Read an owner's aircraft data, with their per-aircraft consent, over OAuth 2.1 with PKCE.",
};

export default function DeveloperDocsPage() {
  const origin = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://mytaillog.com").replace(/\/$/, "");
  const issuer = `${origin}/api/oidc`;

  return (
    <InformationShell
      group="share"
      path="/developers/docs"
      title="API documentation"
      lede={
        <p>
          Read an owner&apos;s maintenance status, equipment, hours, oil analysis and weight and balance, with their consent
          for each aircraft, over OAuth 2.1 (authorization code with PKCE). <Link href="/developers">Register an app</Link>.
        </p>
      }
      toc={[
        { id: "discovery", title: "Discovery" },
        { id: "register", title: "Register" },
        { id: "authorize", title: "Authorize" },
        { id: "token", title: "Exchange the code" },
        { id: "refresh", title: "Refresh and reconnect" },
        { id: "call", title: "Call the API" },
        { id: "airworthiness", title: "Maintenance status" },
        { id: "confidential", title: "Server-to-server apps" },
        { id: "scopes", title: "Scopes" },
        { id: "owner-records", title: "First-party owner records" },
      ]}
    >
      <ReadSection id="discovery" title="Discovery" first>
        <p>Server metadata (endpoints, scopes, PKCE methods):</p>
        <CodeWell label="Discovery URLs">{`${origin}/.well-known/oauth-authorization-server
${issuer}/.well-known/openid-configuration`}</CodeWell>
      </ReadSection>

      <ReadSection id="register" title="Register">
        <p>
          Create an app under <Link href="/developers">API keys</Link>: a name, the exact redirect URIs, and the scopes you
          need. You get a <code>client_id</code>. Apps are <strong>public clients</strong>{" "}by default: no secret, so use PKCE.
        </p>
      </ReadSection>

      <ReadSection id="authorize" title="Authorize">
        <p>Send the owner to the authorization endpoint with a PKCE challenge:</p>
        <CodeWell label="Authorization request">{`${issuer}/auth
  ?response_type=code
  &client_id=YOUR_CLIENT_ID
  &redirect_uri=YOUR_REGISTERED_URI
  &scope=openid airworthiness:read
  &code_challenge=BASE64URL(SHA256(verifier))
  &code_challenge_method=S256`}</CodeWell>
        <p>
          They sign in, pick which aircraft to share, and come back to your redirect URI with <code>?code=…</code>. The
          scope name <code>airworthiness:read</code>{" "}is an identifier kept for existing apps; it grants the maintenance
          status the owner&apos;s records show, not a determination about the aircraft.
        </p>
      </ReadSection>

      <ReadSection id="token" title="Exchange the code">
        <CodeWell label="Token request">{`curl -X POST ${issuer}/token \\
  -d grant_type=authorization_code \\
  -d code=THE_CODE \\
  -d redirect_uri=YOUR_REGISTERED_URI \\
  -d client_id=YOUR_CLIENT_ID \\
  -d code_verifier=THE_VERIFIER`}</CodeWell>
      </ReadSection>

      <ReadSection id="refresh" title="Refresh and reconnect">
        <p>
          Request <code>offline_access</code> during authorization to receive a refresh token for background sync.
          Access tokens last one hour; use the response&apos;s <code>expires_in</code> to schedule a refresh.
          POST to the token endpoint with <code>grant_type=refresh_token</code> and your <code>refresh_token</code>,
          using the same client authentication as the original exchange.
        </p>
        <p>
          Authorization lasts 365 days from consent. For confidential clients requesting <code>offline_access</code>,
          refresh tokens last until that authorization expires, including periods without updates. Public clients and
          other refresh tokens last up to 14 days, capped by authorization expiry. Rotation can return a replacement token: save the returned refresh token together
          with the new access token before using either, and serialize refreshes for each account and client.
          Reusing a replaced token invalidates the token family.
        </p>
        <p>
          On <code>invalid_grant</code>, ask the owner to reconnect: the refresh token or authorization may have expired,
          been revoked, or already been replaced. Retrying the same rejected token will not restore access.
          For temporary network or server errors, retain the saved credentials and retry later.
          Owners can revoke access at any time under <Link href="/profile">Connected apps</Link>.
        </p>
      </ReadSection>

      <ReadSection id="call" title="Call the API">
        <p>Send the access token as a bearer token:</p>
        <CodeWell label="API request">{`curl ${origin}/api/v1/aircraft \\
  -H "Authorization: Bearer ACCESS_TOKEN"`}</CodeWell>
        <p>Endpoints for each aircraft (only the aircraft the owner granted you):</p>
        <CodeWell label="Endpoints">{`GET /api/v1/aircraft
GET /api/v1/aircraft/{id}/airworthiness
GET /api/v1/aircraft/{id}/equipment
GET /api/v1/aircraft/{id}/hours
GET /api/v1/aircraft/{id}/oil
GET /api/v1/aircraft/{id}/weightbalance`}</CodeWell>
        <p>
          A request for an aircraft the owner didn&apos;t grant returns <code>404</code>, a missing scope returns{" "}
          <code>403</code>, and a bad or expired token returns <code>401</code>.
        </p>
      </ReadSection>

      <ReadSection id="airworthiness" title="Maintenance status">
        <p>
          <code>GET /api/v1/aircraft/{"{id}"}/airworthiness</code>{" "}returns what the owner&apos;s records show is coming
          due. Due dates, hours limits, <code>urgency</code>{" "}and the <code>summary</code>{" "}are worked out by the same
          rules as MyTailLog&apos;s own Status screen and reminders: entries read by AI count only after the owner confirms
          them, and hours are counted on recorded meter readings.
        </p>
        <CodeWell label="Response (abridged)">{`{
  "aircraft_id": "…",
  "tail_number": "N734DM",
  "as_of": "2026-11-18",
  "current_hours": 4212.4,
  "current_tach":  { "value": 4212.4, "estimated": false, "rough": false, "as_of": "2026-11-14" },
  "current_hobbs": { "value": 4680.4, "estimated": false, "rough": false, "as_of": "2026-11-14" },
  "summary": { "nothing_overdue": false, "airworthy": false, "overdue": 1, "due_soon": 3 },
  "airworthiness_directives": [
    { "reference": "2011-10-09", "title": "…", "kind": "ad", "status": "complied", "recurring": true,
      "complied_date": "2026-07-14", "complied_hours": 4168.3,
      "next_due_date": null, "next_due_hours": 4268.3, "urgency": "upcoming" }
  ],
  "inspections": [
    { "kind": "vor", "label": "VOR check", "regulatory": true,
      "last_done_date": "2026-10-12", "last_done_hours": null,
      "next_due_date": "2026-11-11", "next_due_hours": null, "meter": "tach", "urgency": "overdue" }
  ]
}`}</CodeWell>
        <ul>
          <li>
            <code>urgency</code>{" "}is <code>overdue</code>, <code>due_soon</code>{" "}(within 90 days, 5 for a VOR check, or 10
            hours), <code>upcoming</code>{" "}(tracked and not yet due) or <code>none</code>{" "}(not enough information to
            assess: no last-done date, or an hours limit with no meter reading). A directive that is not tracked as
            recurring or open, or that the owner marked Does not apply (<code>not_applicable</code>) or{" "}
            <code>superseded</code>, has <code>none</code>{" "}and does not count in the summary.
          </li>
          <li>
            <code>next_due_hours</code>{" "}is on the same scale as <code>current_hours</code>{" "}(what the meter reads
            today), so <code>next_due_hours - current_hours</code>{" "}is the hours left. After a meter was replaced, a
            limit set before the swap can be below zero.
          </li>
          <li>
            <code>as_of</code>{" "}is the calendar date, in the owner&apos;s time zone, the status was worked out for.
          </li>
          <li>
            <code>summary.nothing_overdue</code>{" "}is true when no directive or inspection in the response is overdue.
            Counts cover the directives and inspections in the response, not documents.
          </li>
          <li>
            <code>current_tach</code>{" "}may be projected from hobbs (<code>estimated: true</code>). Urgency is judged on
            recorded readings, so it is not moved by a projected value.
          </li>
          <li>
            <strong>Deprecated:</strong>{" "}<code>summary.airworthy</code>. It has the same value as{" "}
            <code>summary.nothing_overdue</code>{" "}and is still returned. Responses carry a <code>Deprecation</code>{" "}
            header and a <code>Link</code>{" "}to this section with <code>rel=&quot;deprecation&quot;</code>. A removal date will
            be announced with a <code>Sunset</code>{" "}header once the apps that read the field have moved; read{" "}
            <code>nothing_overdue</code>{" "}instead. The <code>Deprecation</code>{" "}header covers that one field only: the endpoint and
            every other field stay.
          </li>
        </ul>
      </ReadSection>

      <ReadSection id="confidential" title="Server-to-server apps">
        <p>
          Check <strong>Confidential</strong>{" "}when registering to get a <strong>client secret</strong>. It is shown once;
          rotate it any time. Server apps authenticate the token request with HTTP Basic (<code>client_id:client_secret</code>)
          as well as PKCE:
        </p>
        <CodeWell label="Confidential token request">{`curl -X POST ${issuer}/token \\
  -u YOUR_CLIENT_ID:YOUR_CLIENT_SECRET \\
  -d grant_type=authorization_code \\
  -d code=THE_CODE \\
  -d redirect_uri=YOUR_REGISTERED_URI \\
  -d code_verifier=THE_VERIFIER`}</CodeWell>
        <p>Public apps skip the secret and rely on PKCE. Either way, access is per aircraft. Reads require the matching scope; adding meter readings requires hours:write.</p>
      </ReadSection>

      <ReadSection id="scopes" title="Scopes">
        <table>
          <thead><tr><th scope="col">Scope</th><th scope="col">Grants</th></tr></thead>
          <tbody>
            {DATA_SCOPES.map((s) => (
              <tr key={s}><td><code>{s}</code></td><td>{SCOPE_LABELS[s]}</td></tr>
            ))}
          </tbody>
        </table>
        <p>Log entries (the transcribed history) are never shared. All access is read-only, except <code>hours:write</code>, which adds hour readings.</p>
      </ReadSection>

      <ReadSection id="owner-records" title="First-party owner records">
        <p>
          Document inbox, annual packets, Engine history and Costs use first-party session APIs under{" "}
          <code>/api/aircraft/{"{id}"}</code>. They accept a MyTailLog web session or signed-in Supabase bearer token,
          not a third-party OAuth access token. They are not additional <code>/api/v1</code> endpoints or OAuth scopes.
          Registering an OAuth app does not grant access to private expenses, inbox originals or logbook scans.
        </p>
        <CodeWell label="First-party endpoint families">{`GET, POST /api/aircraft/{id}/inbox
GET, POST /api/aircraft/{id}/engine-history
GET, POST /api/aircraft/{id}/expenses
POST /api/aircraft/{id}/expenses/import
GET, POST /api/aircraft/{id}/annual-packet`}</CodeWell>
        <p>
          The <a href="https://github.com/iiamit/MyTailLog/blob/main/docs/owner-records-api.md">owner records API contract</a>{" "}
          covers payloads, upload limits, retry identifiers, conflicts, financial permissions and the measured interval
          used for hourly cost estimates. The <a href="https://github.com/iiamit/MyTailLog/blob/main/docs/logbook-review.md">logbook review contract</a>{" "}
          covers identification-page review and native sync mutations. See <Link href="/help#document-inbox">Help</Link>{" "}
          for user instructions and the <Link href="/help#expense-csv">expense CSV guide and template</Link>.
        </p>
      </ReadSection>
    </InformationShell>
  );
}
