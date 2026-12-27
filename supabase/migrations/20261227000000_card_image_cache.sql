-- Deploy the cache-images Edge Function before applying this.

-- The deck queue tables are gone, so this job has failed every night since 2026-02-07.
select cron.unschedule(jobname) from cron.job where jobname = 'cleanup_deck_queue';

-- Everything that used the dropped deck_process_queue and image_cache_queue tables. increment_cache_attempts
-- goes too: only the old image functions called it, and anyone with the anon key could run it.
drop function if exists
  public.cleanup_deck_queue(integer),
  public.enqueue_decks_for_processing(jsonb),
  public.claim_deck_batch(integer, text),
  public.complete_deck_batch(text[]),
  public.fail_deck_batch(text[], text),
  public.release_stale_deck_claims(integer),
  public.enqueue_cards_for_caching(text[]),
  public.claim_cache_batch(integer),
  public.complete_cache_batch(text[]),
  public.fail_cache_batch(text[], text),
  public.increment_cache_attempts(text, text, timestamptz);

-- Cache up to 100 card images every 5 minutes. Needs the vault secret 'secret_key' that scrape_moxfield uses.
select cron.schedule(
  'cache-card-images',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://paerhoqoypdezkqhzimk.supabase.co/functions/v1/cache-images',
    headers := jsonb_build_object(
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'secret_key'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
  $$
);
