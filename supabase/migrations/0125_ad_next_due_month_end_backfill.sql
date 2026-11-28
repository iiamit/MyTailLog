-- ===========================================================================
-- 0125 — Data fix: recurring AD next-due dates that overflowed the month end.
--
-- Until 0124 (SQL) and the clamping addMonths (web), a recurring AD complied
-- with on the 29th-31st was stored as due in the first days of the month after
-- the target month (Aug 31 + 6 months = Mar 3, not Feb 28). Recompute only rows
-- whose stored value is exactly what the old overflow arithmetic produced, so a
-- planned or hand-set due date is never touched. Reports the count it changed.
--
-- Owner action: dry-run on the test project first (run inside BEGIN ... ROLLBACK
-- and read the NOTICE), then apply with the other migrations.
-- ===========================================================================

do $$
declare changed int;
begin
  with fixed as (
    update ad_compliance a
       set next_due_date = (a.complied_date + make_interval(months => a.interval_months))::date
     where a.recurring
       and a.status = 'complied'
       and coalesce(a.interval_months, 0) > 0
       and a.complied_date is not null
       and extract(day from a.complied_date) >= 29
       and a.next_due_date = ((date_trunc('month', a.complied_date)::date
                               + make_interval(months => a.interval_months))::date
                              + (extract(day from a.complied_date)::int - 1))
       and a.next_due_date <> (a.complied_date + make_interval(months => a.interval_months))::date
    returning 1
  )
  select count(*) into changed from fixed;
  raise notice '0125: recomputed next_due_date on % recurring ad_compliance row(s) with a 29th-31st compliance date', changed;
end $$;
