-- Existing accounts are exempt by product policy, not recorded as having granted permission.
create table public.ai_consent_exemption (
 user_id uuid primary key references auth.users(id) on delete cascade,
 exempted_at timestamptz not null default now()
);
alter table public.ai_consent_exemption enable row level security;
revoke all on public.ai_consent_exemption from anon,authenticated;
grant select on public.ai_consent_exemption to authenticated;
grant all on public.ai_consent_exemption to service_role;
create policy ai_consent_exemption_read_own on public.ai_consent_exemption for select to authenticated using (user_id=auth.uid());
insert into public.ai_consent_exemption(user_id) select id from auth.users;
create table public.ai_consent (
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('anthropic','openai')),
  version text not null check (length(version) between 1 and 64),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (user_id,provider)
);
alter table public.ai_consent enable row level security;
revoke all on public.ai_consent from anon,authenticated;
grant select on public.ai_consent to authenticated;
grant all on public.ai_consent to service_role;
create policy ai_consent_read_own on public.ai_consent for select to authenticated using (user_id=auth.uid());
comment on table public.ai_consent is 'Explicit provider-specific AI data-sharing permission. Only the authenticated consent API writes grants; never populated from account creation or general preferences.';

-- One transaction prevents a revocation from leaving an exemption or provider grant active.
create function public.set_ai_consent(p_user_id uuid,p_version text,p_granted boolean)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_version<>'2026-12-04' or p_granted is null then raise exception 'AI disclosure changed' using errcode='22023'; end if;
 perform 1 from auth.users where id=p_user_id for update;
 if not found then raise exception 'Account not found' using errcode='22023'; end if;
 if p_granted then
  insert into public.ai_consent(user_id,provider,version,granted_at,revoked_at)
  select p_user_id,provider,p_version,now(),null from unnest(array['anthropic','openai']) provider
  on conflict(user_id,provider) do update set version=excluded.version,granted_at=excluded.granted_at,revoked_at=null;
 else
  delete from public.ai_consent_exemption where user_id=p_user_id;
  update public.ai_consent set revoked_at=now() where user_id=p_user_id;
 end if;
end $$;
revoke all on function public.set_ai_consent(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.set_ai_consent(uuid,text,boolean) to service_role;

-- Queue permission belongs to the requesting editor, never a client-chosen exempt owner.
create function public.check_page_reader_actor() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then return new; end if;
 if new.extraction_status in ('queued','waiting_allowance','processing') and
    (tg_op='INSERT' or new.queued_by is distinct from old.queued_by or old.extraction_status not in ('queued','waiting_allowance','processing')) and
    new.queued_by is distinct from auth.uid()
 then raise exception 'The reading requester must be the signed-in account' using errcode='42501'; end if;
 return new;
end $$;
create trigger page_reader_actor before insert or update of queued_by,extraction_status on public.page
for each row execute function public.check_page_reader_actor();
