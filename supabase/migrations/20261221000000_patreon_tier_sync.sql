-- The Patreon creator refresh token for the monthly tier sync. One row. Patreon replaces the
-- token on each renewal, so it lives here, not in an env var. Only the service role reads it:
-- RLS is on with no policies.
create table if not exists public.patreon_creator_token (
  id boolean primary key default true check (id),
  refresh_token text not null,
  updated_at timestamptz not null default now()
);
alter table public.patreon_creator_token enable row level security;
revoke all on public.patreon_creator_token from anon, authenticated;

-- Refresh every member's Patreon tier on the 1st at 00:00 UTC, five minutes before
-- monthly-credit-distribution (00:05), so credits follow the current pledge, not the tier at last login.
-- Needs a vault secret 'cron_secret' equal to the site's CRON_SECRET env var.
select cron.schedule(
  'patreon-tier-sync',
  '0 0 1 * *',
  $$
  select net.http_post(
    url := 'https://defcatmtg.com/api/cron/patreon-tier-sync',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);
