-- ===========================================================================
-- 0122 — ad_reference is written by the server only.
--
-- 0008 let any signed-in user insert and update the shared AD reference text
-- (`with check (true)` / `using (true)`), and the app upserted it from a
-- browser-supplied Federal Register payload. Sign-up is open, so anyone could
-- rewrite the "official" title, abstract or links every owner tracking that AD
-- sees (0060 narrowed only who receives the row). From here:
--   - authenticated keeps SELECT only and anon gets nothing; no write grant
--     and no write policy, so RLS refuses a write even where a grant lingers;
--   - the web server verifies the AD (ad_catalog, the Federal Register or DRS,
--     fetched server-side) and writes with the service role, which bypasses RLS.
-- Owner-specific notes stay on ad_compliance.
--
-- Rows written before this migration came from browsers. Where the public
-- ad_catalog (service-role only, fetched from the Federal Register) has the same
-- AD number, its fields replace the cached ones; the count is reported.
-- ===========================================================================

drop policy if exists ad_reference_insert on ad_reference;
drop policy if exists ad_reference_update on ad_reference;
drop policy if exists ad_reference_delete on ad_reference;

-- Revoke everything (REFERENCES and TRIGGER included), then grant back only
-- SELECT to authenticated. anon has no read policy (0008 is `to authenticated`).
revoke all on ad_reference from public, anon, authenticated;
grant select on ad_reference to authenticated;
grant all on ad_reference to service_role;

do $$
declare repaired int;
begin
  with fixed as (
    update ad_reference r
       set source         = 'federal_register',
           title          = c.title,
           abstract       = c.abstract,
           effective_date = c.effective_date,
           fr_html_url    = c.fr_html_url,
           pdf_url        = c.pdf_url,
           citation       = c.citation,
           full_text_url  = null,
           rin            = null,
           fetched_at     = now()
      from ad_catalog c
     where c.ad_number = r.ad_number
       and (r.title is distinct from c.title
            or r.abstract is distinct from c.abstract
            or r.effective_date is distinct from c.effective_date
            or r.fr_html_url is distinct from c.fr_html_url
            or r.pdf_url is distinct from c.pdf_url
            or r.citation is distinct from c.citation)
    returning 1
  )
  select count(*) into repaired from fixed;
  raise notice '0122: refreshed % ad_reference row(s) from ad_catalog', repaired;
end $$;
