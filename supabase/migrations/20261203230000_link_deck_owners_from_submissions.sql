-- A submission's deck_list_url names the deck its submitter owns: the built deck once an admin
-- finishes it, or the submitter's own deck for a roast. Moxfield URLs carry the deck's public_id.
-- Returns null when submissions from more than one user name the deck: a person must pick.
create or replace function public.submission_owner_for(p_public_id text)
returns text
language sql
stable
as $$
  select case when count(distinct s.user_id) = 1 then min(s.user_id) end
  from public.deck_submissions s
  where s.user_id is not null
    and substring(s.deck_list_url from '/decks/([A-Za-z0-9_-]+)') = p_public_id
$$;

-- Insert only: an admin who clears an owner on purpose must not have it put back on update.
-- Upserts that hit an existing row do not change its owner unless the payload names owner_profile_id.
create or replace function public.link_deck_owner_from_submission()
returns trigger
language plpgsql
as $$
begin
  if new.owner_profile_id is null and new.public_id is not null then
    new.owner_profile_id := public.submission_owner_for(new.public_id);
  end if;
  return new;
end
$$;

drop trigger if exists moxfield_decks_link_owner on public.moxfield_decks;
create trigger moxfield_decks_link_owner
  before insert on public.moxfield_decks
  for each row execute function public.link_deck_owner_from_submission();

-- One-time backfill: decks that lost their owner (re-imported after the Nov 25 - Dec 3 deletions)
-- or never had one. Owners an admin set are left alone.
update public.moxfield_decks d
set owner_profile_id = o.owner
from (
  select id, public.submission_owner_for(public_id) as owner
  from public.moxfield_decks
  where owner_profile_id is null and public_id is not null
) o
where d.id = o.id and o.owner is not null;
