// Caches the card images still missing from storage. pg_cron calls it every 5 minutes; a card needs
// caching while `cached_image_url` is null, so there is no queue and overlapping runs only repeat work.
// Deploy: supabase functions deploy cache-images --no-verify-jwt  (the key check is in _shared/auth.ts)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { databaseKey, isServiceRole } from "../_shared/auth.ts";
import { cacheCard } from "../_shared/card-images.ts";

const BATCH_SIZE = 100;
const TIME_BUDGET_MS = 120_000; // answer before the 150s request limit; the next run takes the rest
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000; // Supabase calls; a hung upload must not stall the run before the card is stamped

serve(async (req) => {
  if (!await isServiceRole(req)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, databaseKey()!, {
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }) },
  });
  const startTime = Date.now();

  const logRun = async (run: { status: "success" | "partial" | "error"; [column: string]: unknown }) => {
    const { error } = await supabase.from("update_logs").insert({
      operation_type: "image_cache",
      triggered_by: "scheduled",
      started_at: new Date(startTime).toISOString(),
      completed_at: new Date().toISOString(),
      duration_ms: Date.now() - startTime,
      ...run,
    });
    if (error) console.error("Failed to log the run:", error.message);
  };

  // Cards never tried come first, so failing ones cannot hold up the rest.
  const { data: cards, error } = await supabase
    .from("cards")
    .select("id, name, scryfall_id, layout")
    .is("cached_image_url", null)
    .not("scryfall_id", "is", null)
    .or(`last_cache_attempt_at.is.null,last_cache_attempt_at.lt.${new Date(startTime - RETRY_AFTER_MS).toISOString()}`)
    .order("last_cache_attempt_at", { nullsFirst: true })
    .limit(BATCH_SIZE);
  if (error) {
    console.error("Failed to read uncached cards:", error.message);
    await logRun({ status: "error", error_message: error.message });
    return Response.json({ error: error.message }, { status: 500 });
  }

  const bucket = supabase.storage.from("media");
  const upload = async (fileName: string, image: Blob) => {
    const path = `card-images/${fileName}`;
    const { error } = await bucket.upload(path, image, { contentType: "image/jpeg", upsert: true });
    if (error) throw error;
    return bucket.getPublicUrl(path).data.publicUrl;
  };

  let cached = 0;
  let failed = 0;
  let lastProblem: string | undefined;
  for (const card of cards) {
    if (Date.now() - startTime > TIME_BUDGET_MS) break;
    const update = await cacheCard(card, upload);
    const { error: saveError } = await supabase.from("cards").update(update).eq("id", card.id);
    const problem = saveError?.message ?? update.cache_error;
    if (problem) {
      failed++;
      lastProblem = problem;
      console.error(`${card.name} (${card.id}): ${problem}`);
    } else {
      cached++;
    }
  }

  if (cached + failed > 0) {
    await logRun({
      status: failed === 0 ? "success" : cached === 0 ? "error" : "partial",
      error_message: lastProblem,
      total_items: cards.length,
      processed_count: cached + failed,
      success_count: cached,
      failed_count: failed,
    });
  }

  return Response.json({ processed: cached + failed, cached, failed });
});
