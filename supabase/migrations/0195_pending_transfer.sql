-- ===========================================================================
-- 0195 — Claimable transfer to a buyer with no account yet (owner decision 3, 2026-11-29).
--
-- transfer_aircraft (0015) moves an aircraft only to an email that already has a
-- MyTailLog account. A buyer often has none. The owner can now leave a pending
-- transfer for the buyer's email instead: the buyer gets a claim link by email,
-- signs up or signs in with that email, and claims it. Ownership moves only on
-- the claim, in one transaction, with the same effects as transfer_aircraft:
-- the owner-change triggers revoke record rooms, mechanic links and calendar
-- feeds (0068, 0076, 0150), and the buyer's own share row (if any) goes. Signed
-- entries do not block either kind of transfer (they stay with the aircraft).
--
-- Rules:
--   * One pending transfer per aircraft. Making one marks any that already ran
--     out as expired first.
--   * The link lasts 14 days by default (30 at most). Expired, cancelled or
--     claimed links fail; a link can be claimed once.
--   * Only the signed-in account whose email is the buyer's email can claim.
--   * If the aircraft changed hands after the link was made, the claim fails.
--   * The owner can cancel while it is pending.
--   * At most 20 links a day per aircraft and 5 a day per owner (each link sends an email).
--   * Only sha256(token) is stored; the token is made by the app and mailed to
--     the buyer, never shown to the owner and never stored.
--
-- Owner-only RLS: the current owner who made it may read it (not the hash).
-- Every write goes through the three functions below.
-- ===========================================================================

create table pending_transfer (
  id uuid primary key default gen_random_uuid(),
  aircraft_id uuid not null references aircraft(id) on delete cascade,
  from_owner uuid not null references auth.users(id) on delete cascade,
  buyer_email text not null
    check (buyer_email = lower(buyer_email) and length(buyer_email) between 3 and 254 and buyer_email like '_%@_%._%'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  keep_access_as text not null default 'none' check (keep_access_as in ('viewer', 'none')),
  status text not null default 'pending' check (status in ('pending', 'claimed', 'cancelled', 'expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  claimed_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '30 days'),
  check ((status = 'pending') = (closed_at is null))
);
create unique index pending_transfer_one_per_aircraft on pending_transfer (aircraft_id) where status = 'pending';
create index pending_transfer_from_owner_idx on pending_transfer (from_owner);

alter table pending_transfer enable row level security;
create policy pending_transfer_owner_read on pending_transfer for select to authenticated
  using (from_owner = auth.uid()
         and exists (select 1 from aircraft a where a.id = aircraft_id and a.owner_id = auth.uid()));

revoke all on pending_transfer from public, anon, authenticated;
grant select (id, aircraft_id, from_owner, buyer_email, keep_access_as, status, created_at, expires_at, closed_at)
  on pending_transfer to authenticated;
grant all on pending_transfer to service_role;

/**
 * Leave a pending transfer of p_aircraft for p_buyer_email. Owner only. p_token_hash is sha256 hex of the
 * claim token the app mails. Returns { id, expires_at, tail }.
 */
create function create_pending_transfer(p_aircraft uuid, p_buyer_email text, p_token_hash text, p_keep_access text default 'none')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(btrim(coalesce(p_buyer_email, '')));
  v_tail text;
  made pending_transfer%rowtype;
begin
  select tail_number into v_tail from aircraft where id = p_aircraft and owner_id = auth.uid() for update;
  if auth.uid() is null or v_tail is null then
    raise exception 'Only the owner can transfer this aircraft' using errcode = '42501';
  end if;
  if v_email = (select lower(email) from auth.users where id = auth.uid()) then
    raise exception 'You already own this aircraft' using errcode = '22023';
  end if;
  if coalesce(p_keep_access, '') not in ('viewer', 'none') then
    raise exception 'keep_access must be viewer or none' using errcode = '22023';
  end if;
  update pending_transfer set status = 'expired', closed_at = now()
   where aircraft_id = p_aircraft and status = 'pending' and expires_at <= now();
  -- A link left by a former owner can never be claimed (the claim checks from_owner); close it so it can't block
  -- the current owner, who can't see or cancel it.
  update pending_transfer set status = 'cancelled', closed_at = now()
   where aircraft_id = p_aircraft and status = 'pending' and from_owner <> auth.uid();
  if exists (select 1 from pending_transfer where aircraft_id = p_aircraft and status = 'pending') then
    raise exception 'A transfer of this aircraft is already pending. Cancel it first.' using errcode = '23505';
  end if;
  -- The same creation cap as record rooms and calendar links (09 §4.14): 20 a day per aircraft.
  if (select count(*) from pending_transfer where aircraft_id = p_aircraft and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That''s 20 transfer links today for this aircraft. Try again tomorrow.' using errcode = 'PT429';
  end if;
  -- And 5 a day per owner across every aircraft, so one account can't send the buyer email to many addresses.
  if (select count(*) from pending_transfer where from_owner = auth.uid() and created_at > now() - interval '1 day') >= 5 then
    raise exception 'That''s 5 transfer links today. Try again tomorrow.' using errcode = 'PT429';
  end if;
  insert into pending_transfer (aircraft_id, from_owner, buyer_email, token_hash, keep_access_as)
    values (p_aircraft, auth.uid(), v_email, p_token_hash, p_keep_access) returning * into made;
  return jsonb_build_object('id', made.id, 'expires_at', made.expires_at, 'tail', v_tail);
end $$;

/** Cancel the aircraft's pending transfer. Owner only. True when one was cancelled. */
create function cancel_pending_transfer(p_aircraft uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if auth.uid() is null or not exists (select 1 from aircraft where id = p_aircraft and owner_id = auth.uid()) then
    raise exception 'Only the owner can cancel this transfer' using errcode = '42501';
  end if;
  update pending_transfer set status = 'cancelled', closed_at = now()
   where aircraft_id = p_aircraft and status = 'pending';
  get diagnostics n = row_count;
  return n > 0;
end $$;

/**
 * Claim a pending transfer by its token hash, as the signed-in buyer. Moves the aircraft to the caller, removes
 * the caller's share row, gives the old owner view access when they asked to keep it, and closes the link, all in
 * this transaction. Returns { aircraft_id, tail }.
 */
create function claim_pending_transfer(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t pending_transfer%rowtype;
  v_me uuid := auth.uid();
  v_email text;
  v_owner uuid;
  v_tail text;
  v_old_email text;
begin
  if v_me is null then
    raise exception 'Sign in to claim this transfer' using errcode = '42501';
  end if;
  select * into t from pending_transfer where token_hash = p_token_hash for update;
  if t.id is null then
    raise exception 'This transfer link isn''t valid' using errcode = 'P0002';
  end if;
  if t.status = 'claimed' then
    raise exception 'This transfer was already claimed' using errcode = 'PT409';
  elsif t.status = 'cancelled' then
    raise exception 'The owner cancelled this transfer' using errcode = 'PT410';
  elsif t.status = 'expired' or t.expires_at <= now() then
    raise exception 'This transfer link has expired' using errcode = 'PT410';
  end if;
  -- Only a confirmed address proves the buyer controls it.
  select lower(email) into v_email from auth.users where id = v_me and email_confirmed_at is not null;
  if v_email is distinct from t.buyer_email then
    raise exception 'This transfer is for a different email address' using errcode = '42501';
  end if;
  select owner_id, tail_number into v_owner, v_tail from aircraft where id = t.aircraft_id for update;
  if v_owner is distinct from t.from_owner then
    raise exception 'This aircraft changed hands after the link was made' using errcode = 'PT409';
  end if;
  if v_me = v_owner then
    raise exception 'You already own this aircraft' using errcode = '22023';
  end if;

  update aircraft set owner_id = v_me where id = t.aircraft_id;
  delete from aircraft_share where aircraft_id = t.aircraft_id and lower(invited_email) = v_email;
  if t.keep_access_as = 'viewer' then
    select lower(email) into v_old_email from auth.users where id = t.from_owner;
    if v_old_email is not null then
      insert into aircraft_share (aircraft_id, invited_email, role, invited_by)
        values (t.aircraft_id, v_old_email, 'viewer', v_me)
        on conflict (aircraft_id, invited_email) do update set role = 'viewer';
    end if;
  end if;
  update pending_transfer set status = 'claimed', claimed_by = v_me, closed_at = now() where id = t.id;
  return jsonb_build_object('aircraft_id', t.aircraft_id, 'tail', v_tail);
end $$;

revoke all on function create_pending_transfer(uuid, text, text, text), cancel_pending_transfer(uuid),
  claim_pending_transfer(text) from public, anon;
grant execute on function create_pending_transfer(uuid, text, text, text), cancel_pending_transfer(uuid),
  claim_pending_transfer(text) to authenticated, service_role;
