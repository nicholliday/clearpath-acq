-- Rule 66 (Nic, Dec 14, RKAR): when a rep has texted/emailed a seller in the last 24h, Tom sends nothing in that thread.
-- Run once in the Supabase SQL editor (project voitbqpvynbvlibuzxbz). Safe to re-run.
create or replace function public.tom_drafts_rep_thread_guard() returns trigger language plpgsql as $$
declare l record;
begin
  if coalesce(NEW.kind, '') = 'flag' then return NEW; end if;
  if (TG_OP = 'INSERT' and NEW.status in ('pending', 'approved'))
     or (TG_OP = 'UPDATE' and NEW.status = 'approved' and OLD.status is distinct from 'approved' and coalesce(NEW.approved_by, 'auto') in ('auto', 'cron')) then
    select last_rep_touch_at, last_rep_touch into l from public.tom_leads where contact_id = NEW.contact_id;
    if l.last_rep_touch_at is not null and l.last_rep_touch_at > now() - interval '24 hours' and coalesce(l.last_rep_touch, '') ~ '^(sms|email)' then
      NEW.status := 'blocked';
      NEW.guard := 'rep texted them in the last 24h - rep''s thread, Tom stays out (rule 66)';
      NEW.approved_at := null;
    end if;
  end if;
  return NEW;
end $$;

drop trigger if exists tom_drafts_rep_thread on public.tom_drafts;
create trigger tom_drafts_rep_thread before insert or update on public.tom_drafts
  for each row execute function public.tom_drafts_rep_thread_guard();
