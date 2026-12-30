-- Dec 30 2026 (Nic: "so like hormozi would i can identify the constraint of the business")
-- One straight line of PEOPLE, not activity: every step is a subset of the step before it.
-- Leads half   = Meta leads that came in 31-120 days ago (old enough to have signed).
-- Contract half = contracts signed 90-180 days ago, all sources (old enough to have closed).
-- Read-only. Owner login only.
create or replace function public.owner_constraint_funnel()
returns json language plpgsql stable security definer set search_path to 'public' as $function$
declare d0 date := (now() at time zone 'America/Chicago')::date; r json;
begin
  if coalesce(auth.jwt() -> 'app_metadata' ->> 'acq_role','') <> 'owner' then raise exception 'owner only'; end if;
  with l as (
    -- one row per person, dated by the first time they came in
    select distinct on (a.ghl_contact_id) a.ghl_contact_id cid, a.created_at, (a.created_at at time zone 'America/Chicago')::date ld
    from acq_leads a where a.source = 'Meta' and a.ghl_contact_id is not null order by a.ghl_contact_id, a.created_at
  ), lf as (
    select l.cid,
      -- acq_offers.ghl_opp_id holds the CONTACT id, not the opportunity id
      exists (select 1 from acq_offers o where o.ghl_opp_id = l.cid or o.ghl_contact_id = l.cid) offered,
      exists (select 1 from acq_lead_msgs x where x.contact_id = l.cid and x.at >= l.created_at - interval '10 min'
              and ((x.kind = 'sms' and x.direction = 'inbound') or (x.kind = 'call' and x.duration_sec >= 60))) spoke,
      exists (select 1 from acq_leads z where z.ghl_contact_id = l.cid and z.contracted_on is not null) signed
    from l where l.ld between d0 - 120 and d0 - 31
  ), k as (
    select d.stage, d.contract_date cd, c.fee, c.closed_on,
      (c.id is not null or d.stage = 'closed' or d.closed_at is not null) closed,
      (d.assignment_signed_on is not null or d.emd_in_at is not null) has_buyer
    from dispo_deals d
    left join lateral (select * from closings_ledger c where c.ghl_opp_id = d.ghl_opportunity_id and c.closed_on is not null
                       order by c.closed_on desc limit 1) c on true
    where d.contract_date is not null
  ), kw as (select * from k where cd between d0 - 180 and d0 - 90)
  select json_build_object(
    'lead_from', d0 - 120, 'lead_to', d0 - 31, 'con_from', d0 - 180, 'con_to', d0 - 90,
    'spend', (select coalesce(sum(spend),0) from meta_spend_daily where day between d0 - 120 and d0 - 31),
    'leads', (select count(*) from lf),
    'talked', (select count(*) from lf where spoke or offered or signed),
    'offered', (select count(*) from lf where offered or signed),
    'signed', (select count(*) from lf where signed),
    'contracts', (select count(*) from kw),
    'buyer', (select count(*) from kw where has_buyer or closed),
    'closed', (select count(*) from kw where closed),
    'paid', (select count(*) from kw where closed and fee > 0),
    'fees', (select coalesce(sum(fee),0) from kw where closed),
    'dead', (select count(*) from kw where stage = 'dead'),
    'days_to_close', (select percentile_cont(0.5) within group (order by closed_on - cd) from kw where closed_on is not null),
    'open_no_buyer', (select count(*) from k where stage not in ('dead','closed') and not has_buyer and not closed),
    'open_no_buyer_30', (select count(*) from k where stage not in ('dead','closed') and not has_buyer and not closed and cd < d0 - 30)
  ) into r;
  return r;
end $function$;
revoke all on function public.owner_constraint_funnel() from public, anon;
grant execute on function public.owner_constraint_funnel() to authenticated, service_role;
