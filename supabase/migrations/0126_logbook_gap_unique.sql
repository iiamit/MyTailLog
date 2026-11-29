-- ===========================================================================
-- 0126 — One stored gap per (logbook, span, source).
--
-- Gap detection (lib/writes/gaps.ts refreshGaps) inserts the gaps a run finds
-- that no stored row matches. Two runs at once (a confirm on the web and one
-- from a phone, or the nightly pass) could both insert the same gap. Remove
-- existing duplicates, keeping the row the owner explained (latest status_set_at)
-- or else the oldest, then make the key unique; refreshGaps upserts with
-- ON CONFLICT DO NOTHING on it. Source is part of the key so an owner-declared
-- gap may share a span with a detected one.
-- ===========================================================================

do $$
declare removed int;
begin
  with ranked as (
    select id, row_number() over (
             partition by logbook_id, from_date, to_date, source
             order by status_set_at desc nulls last, created_at, id) as n
      from logbook_gap
  ), gone as (
    delete from logbook_gap g using ranked r where g.id = r.id and r.n > 1 returning 1
  )
  select count(*) into removed from gone;
  raise notice '0126: removed % duplicate logbook_gap row(s)', removed;
end $$;

alter table logbook_gap
  add constraint logbook_gap_span_key unique (logbook_id, from_date, to_date, source);
