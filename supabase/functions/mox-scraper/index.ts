// Deploy: supabase functions deploy mox-scraper --no-verify-jwt  (the key check is in _shared/auth.ts)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { databaseKey, isServiceRole } from "../_shared/auth.ts";
import { decideDeletions } from "../_shared/deletions.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
};
const BATCH_SIZE = 100;
// ===== Logging helpers =====
async function logStart(supabase, bookmarkId, pageSize, fetchCards) {
  const { data } = await supabase.from("update_logs").insert({
    operation_type: "deck_import",
    triggered_by: "api",
    status: "started",
    started_at: new Date().toISOString(),
    metadata: {
      bookmark_id: bookmarkId,
      page_size: pageSize,
      fetch_cards: fetchCards,
      source: "moxfield_scraper"
    }
  }).select().single();
  return data?.id ?? null;
}
async function logSuccess(supabase, logId, totalDecks, insertedCount, pagesFetched, cardsFetched, startTime, bookmarkId, pageSize, fetchCards, changedCount, deletion) {
  const durationMs = Date.now() - startTime;
  await supabase.from("update_logs").update({
    status: "success",
    completed_at: new Date().toISOString(),
    duration_ms: durationMs,
    total_items: totalDecks,
    processed_count: insertedCount,
    success_count: insertedCount,
    metadata: {
      bookmark_id: bookmarkId,
      page_size: pageSize,
      fetch_cards: fetchCards,
      source: "moxfield_scraper",
      pages_fetched: pagesFetched,
      cards_fetched: cardsFetched,
      changed_count: changedCount,
      deleted_count: deletion.deletedCount,
      would_delete_count: deletion.wouldDeleteIds?.length ?? null,
      would_delete_ids: deletion.wouldDeleteIds?.slice(0, 50) ?? null,
      deletion_skip_reason: deletion.skipReason
    }
  }).eq("id", logId);
}
async function logError(supabase, logId, error, startTime) {
  const durationMs = Date.now() - startTime;
  await supabase.from("update_logs").update({
    status: "error",
    completed_at: new Date().toISOString(),
    duration_ms: durationMs,
    error_message: error.message,
    error_details: {
      name: error.name,
      stack: error.stack
    }
  }).eq("id", logId);
}
// ===== Fetch functions =====
async function fetchDeckDetails(publicId) {
  const url = `https://api2.moxfield.com/v3/decks/all/${publicId}`;
  const response = await fetch(url, {
    headers: {
      "accept": "application/json",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    }
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch deck ${publicId}: ${response.status}`);
  }
  return await response.json();
}
async function processDeckCards(supabase, deck, deckDetails) {
  // Use Map to dedupe cards by ID (same card can appear on multiple boards)
  const cardsMap = new Map();
  const deckCardsToInsert = [];
  const boardNames = [
    "commanders",
    "mainboard",
    "sideboard",
    "maybeboard",
    "companions",
    "signatureSpells",
    "attractions",
    "stickers",
    "contraptions",
    "planes",
    "schemes",
    "tokens"
  ];
  for (const boardName of boardNames){
    const board = deckDetails.boards?.[boardName];
    if (!board?.cards) continue;
    for (const [cardKey, cardData] of Object.entries(board.cards)){
      const card = cardData.card;
      // Dedupe cards by ID - only add if not already seen
      if (!cardsMap.has(card.id)) {
        cardsMap.set(card.id, {
          id: card.id,
          name: card.name,
          scryfall_id: card.scryfall_id,
          layout: card.layout || null,
          mana_cost: card.mana_cost,
          cmc: card.cmc,
          type_line: card.type_line,
          oracle_text: card.oracle_text,
          colors: card.colors,
          color_identity: card.color_identity,
          rarity: card.rarity,
          set_code: card.set,
          set_name: card.set_name,
          collector_number: card.cn || null,
          image_url: card.cardKingdomUrl || null,
          prices: card.prices || null
        });
      }
      // deck_cards still gets every entry (composite key includes board)
      deckCardsToInsert.push({
        moxfield_deck_id: deck.moxfield_id,
        card_name: card.name,
        card_id: card.id,
        quantity: cardData.quantity,
        board: boardName,
        card_data: card,
        fetched_at: new Date().toISOString()
      });
    }
  }
  const cardsToUpsert = Array.from(cardsMap.values());
  if (cardsToUpsert.length > 0) {
    for(let i = 0; i < cardsToUpsert.length; i += BATCH_SIZE){
      const batch = cardsToUpsert.slice(i, i + BATCH_SIZE);
      const { error: cardsError } = await supabase.from('cards').upsert(batch, {
        onConflict: 'id',
        ignoreDuplicates: false
      });
      if (cardsError) {
        console.error(`Failed to upsert cards batch ${i}-${i + batch.length}:`, cardsError);
        throw new Error(`Failed to upsert cards: ${cardsError.message} - ${cardsError.hint || ''}`);
      }
    }
  }
  if (deckCardsToInsert.length > 0) {
    for(let i = 0; i < deckCardsToInsert.length; i += BATCH_SIZE){
      const batch = deckCardsToInsert.slice(i, i + BATCH_SIZE);
      const { error: deckCardsError } = await supabase.from('decklist_cards').upsert(batch, {
        onConflict: 'moxfield_deck_id,card_name,board',
        ignoreDuplicates: false
      });
      if (deckCardsError) {
        console.error(`Failed to insert deck_cards batch ${i}-${i + batch.length}:`, deckCardsError);
        throw new Error(`Failed to insert deck cards: ${deckCardsError.message} - ${deckCardsError.hint || ''}`);
      }
    }
  }
  const { error: updateError } = await supabase.from('moxfield_decks').update({
    cards_fetched_at: new Date().toISOString()
  }).eq('moxfield_id', deck.moxfield_id);
  if (updateError) {
    console.error(`Failed to update deck ${deck.moxfield_id}:`, updateError);
  }
  return deckCardsToInsert.length;
}
// Never delete a deck that has an owner (the owner and their settings would be lost), or one saved by the admin Finish
// button, which may not be in the bookmark. Finish stores Moxfield's full deck, with boards; entries from the bookmark
// list have none. That marker goes when the scraper updates the deck from the bookmark; the owner stays.
const FINISH_MARKER = "raw_data->boards";
// Reads until an empty page: Supabase cuts a response off at its row limit (1000 by default) without an error.
async function readStoredDeckIds(supabase: any, protectedOnly = false) {
  const ids: string[] = [];
  while(true){
    let query = supabase.from('moxfield_decks').select('moxfield_id');
    if (protectedOnly) query = query.or(`owner_profile_id.not.is.null,${FINISH_MARKER}.not.is.null`);
    const { data, error } = await query.order('moxfield_id').range(ids.length, ids.length + 999);
    if (error) throw error;
    if (data.length === 0) return ids;
    ids.push(...data.map((d)=>d.moxfield_id));
  }
}
// ===== Main handler =====
serve(async (req)=>{
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: corsHeaders
    });
  }
  if (!await isServiceRole(req)) {
    return new Response(JSON.stringify({
      success: false,
      error: "Unauthorized"
    }), {
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json"
      },
      status: 401
    });
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseKey = databaseKey();
  const supabase = createClient(supabaseUrl, supabaseKey);
  const startTime = Date.now();
  let logId = null;
  let bookmarkId = "xpGzQ";
  try {
    // Callers cannot choose the list: another list would make every deck not in it look removed.
    bookmarkId = Deno.env.get("MOXFIELD_BOOKMARK_ID") || "xpGzQ";
    let pageSize = 101;
    let fetchCards = false;
    let maxDecksToFetch = null;
    // Only the pg_cron job sends this header. Never read it from the body or query string: those carry user input.
    const scheduled = req.headers.get("x-sync-source") === "cron";
    let forceRefresh = false;
    // Parse request parameters
    const url = new URL(req.url);
    const queryFetchCards = url.searchParams.get("fetchCards");
    const queryMaxDecks = url.searchParams.get("maxDecks");
    const queryForceRefresh = url.searchParams.get("forceRefresh");
    if (queryFetchCards === "true") fetchCards = true;
    if (queryMaxDecks) maxDecksToFetch = parseInt(queryMaxDecks);
    if (queryForceRefresh === "true") forceRefresh = true;
    // Check request body
    if (req.body) {
      try {
        const body = await req.json();
        if (body.pageSize) pageSize = body.pageSize;
        if (body.fetchCards !== undefined) fetchCards = body.fetchCards;
        if (body.maxDecks) maxDecksToFetch = body.maxDecks;
        if (body.forceRefresh !== undefined) forceRefresh = body.forceRefresh;
      } catch  {
      // Continue with defaults
      }
    }
    logId = await logStart(supabase, bookmarkId, pageSize, fetchCards);
    // ===== Fetch all deck metadata from Moxfield =====
    let pageNumber = 1;
    let allDecks = [];
    let totalResults = 0;
    let hasMorePages = true;
    console.log(`📚 Fetching bookmark ${bookmarkId}...`);
    while(hasMorePages){
      const fetchUrl = pageNumber === 1 ? `https://api2.moxfield.com/v1/bookmarks/${bookmarkId}/decks?pageSize=${pageSize}` : `https://api2.moxfield.com/v1/bookmarks/${bookmarkId}/decks?pageNumber=${pageNumber}&pageSize=${pageSize}`;
      const response = await fetch(fetchUrl, {
        method: "GET",
        headers: {
          "accept": "application/json, text/plain, */*",
          "accept-language": "en-US,en;q=0.9",
          "cache-control": "no-cache",
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        }
      });
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to fetch page ${pageNumber}: ${response.status} - ${errorText}`);
      }
      const data = await response.json();
      const decks = data.data.map((item)=>item.deck);
      allDecks = allDecks.concat(decks);
      totalResults = Math.max(totalResults, data.totalResults ?? NaN);
      console.log(`✓ Page ${pageNumber}/${data.totalPages} - ${decks.length} decks`);
      hasMorePages = pageNumber < data.totalPages;
      pageNumber++;
      if (hasMorePages) {
        await new Promise((resolve)=>setTimeout(resolve, 500));
      }
    }
    const validDecks = allDecks.filter((deck)=>deck.id && deck.name);
    console.log(`\n🔍 Comparing ${validDecks.length} decks against database...`);
    // ===== Get existing decks from database for comparison =====
    const moxfieldDeckIds = validDecks.map((d)=>d.id);
    const { data: existingDecks } = await supabase.from('moxfield_decks').select('moxfield_id, last_updated_at').in('moxfield_id', moxfieldDeckIds);
    const existingMap = new Map(existingDecks?.map((d)=>[
        d.moxfield_id,
        d.last_updated_at
      ]) || []);
    // ===== Filter to only new or updated decks (unless forceRefresh) =====
    const changedDecks = forceRefresh ? validDecks : validDecks.filter((deck)=>{
      const stored = existingMap.get(deck.id);
      if (!stored) {
        console.log(`  + NEW: ${deck.name}`);
        return true;
      }
      const moxfieldUpdated = new Date(deck.lastUpdatedAtUtc);
      const storedUpdated = new Date(stored);
      if (moxfieldUpdated > storedUpdated) {
        console.log(`  ~ UPDATED: ${deck.name}`);
        return true;
      }
      return false;
    });
    if (forceRefresh) {
      console.log(`\n🔄 Force refresh enabled - processing all ${validDecks.length} decks`);
    } else {
      console.log(`\n📊 Found ${changedDecks.length} new/updated decks (${validDecks.length - changedDecks.length} unchanged)`);
    }
    // ===== Only transform and insert changed decks =====
    let insertedCount = 0;
    if (changedDecks.length > 0) {
      const transformedDecks = changedDecks.map((deck)=>({
          moxfield_id: deck.id,
          name: deck.name,
          public_id: deck.publicId,
          format: deck.format,
          author_name: deck.createdByUser?.displayName || null,
          author_username: deck.createdByUser?.userName || null,
          mainboard_count: deck.mainboardCount || 0,
          sideboard_count: deck.sideboardCount || 0,
          commanders_count: deck.commanders?.length || 0,
          created_at: deck.createdAtUtc,
          last_updated_at: deck.lastUpdatedAtUtc,
          visibility: deck.visibility,
          public_url: deck.publicUrl,
          like_count: deck.likeCount || 0,
          view_count: deck.viewCount || 0,
          comment_count: deck.commentCount || 0,
          is_legal: deck.isLegal ?? true,
          raw_data: deck,
          fetched_at: new Date().toISOString()
        }));
      const { data: insertedData, error: insertError } = await supabase.from("moxfield_decks").upsert(transformedDecks, {
        onConflict: "moxfield_id",
        ignoreDuplicates: false
      }).select();
      if (insertError) throw insertError;
      insertedCount = insertedData?.length || transformedDecks.length;
      console.log(`✅ Upserted ${insertedCount} changed decks`);
    } else {
      console.log(`✅ No deck changes to sync`);
    }
    // ===== Decide which decks left the bookmark =====
    // Before the slow card phase: a deck saved on the site during it is not in the fetched list and would look removed.
    // wouldDeleteIds stays null when the stored decks could not be read.
    const deletion: any = { deletedCount: 0, deleteIds: [], wouldDeleteIds: null, skipReason: null };
    try {
      Object.assign(deletion, decideDeletions({
        scheduled,
        fetchedIds: allDecks.map((d)=>d.id),
        totalResults,
        storedIds: await readStoredDeckIds(supabase),
        keepIds: await readStoredDeckIds(supabase, true)
      }));
    } catch (error) {
      deletion.skipReason = `failed: ${error.message}`;
    }
    // ===== PHASE 2: Fetch card details (optional) =====
    let totalCardsFetched = 0;
    let decksFetchedCount = 0;
    if (fetchCards) {
      console.log(`\n🃏 Fetching card details...`);
      let decksToFetchCards = [];
      if (maxDecksToFetch) {
        const { data: unfetchedDecks } = await supabase.from('moxfield_decks').select('moxfield_id, public_id, name').is('cards_fetched_at', null).limit(maxDecksToFetch);
        decksToFetchCards = unfetchedDecks || [];
      } else if (forceRefresh) {
        // Force refresh: fetch cards for all decks
        decksToFetchCards = validDecks.filter((d)=>d.publicId).map((d)=>({
            moxfield_id: d.id,
            public_id: d.publicId,
            name: d.name
          }));
      } else {
        // Normal: fetch cards for changed decks + unfetched decks
        const changedDeckIds = new Set(changedDecks.map((d)=>d.id));
        const { data: unfetchedDecks } = await supabase.from('moxfield_decks').select('moxfield_id, public_id, name').is('cards_fetched_at', null);
        const changedDecksList = changedDecks.filter((d)=>d.publicId).map((d)=>({
            moxfield_id: d.id,
            public_id: d.publicId,
            name: d.name
          }));
        const unfetchedDecksList = (unfetchedDecks || []).filter((d)=>!changedDeckIds.has(d.moxfield_id));
        decksToFetchCards = [
          ...changedDecksList,
          ...unfetchedDecksList
        ];
      }
      decksToFetchCards = decksToFetchCards.filter((d)=>!deletion.deleteIds.includes(d.moxfield_id));
      console.log(`Processing ${decksToFetchCards.length} decks for card details...`);
      for (const deck of decksToFetchCards){
        try {
          const deckDetails = await fetchDeckDetails(deck.public_id);
          const cardCount = await processDeckCards(supabase, deck, deckDetails);
          totalCardsFetched += cardCount;
          decksFetchedCount++;
          console.log(`  ✓ ${deck.name} - ${cardCount} cards`);
          // Rate limiting
          await new Promise((resolve)=>setTimeout(resolve, 300));
        } catch (error) {
          console.error(`  ✗ ${deck.name} - ${error.message}`);
        }
      }
      console.log(`\n✅ Fetched cards for ${decksFetchedCount} decks (${totalCardsFetched} total cards)`);
    }
    // ===== Delete decks that left the bookmark =====
    // Last, so a run that fails or is killed earlier has deleted nothing.
    if (deletion.deleteIds.length > 0) {
      // One statement: decklist_cards rows go with their deck (ON DELETE CASCADE).
      // The protection is checked again here, in case one of these decks was finished or got an owner during the card phase.
      const { data: deletedDecks, error } = await supabase.from('moxfield_decks').delete().in('moxfield_id', deletion.deleteIds).is('owner_profile_id', null).is(FINISH_MARKER, null).select('name');
      if (error) {
        deletion.skipReason = `failed: ${error.message}`;
      } else {
        deletion.deletedCount = deletedDecks.length;
        for (const deck of deletedDecks){
          console.log(`  - DELETED: ${deck.name}`);
        }
      }
    }
    if (deletion.skipReason) {
      console.log(`\n⚠️  Deleted no decks (${deletion.skipReason}), ${deletion.wouldDeleteIds?.length ?? "unknown"} decks not in bookmark`);
    }
    if (logId) {
      await logSuccess(supabase, logId, allDecks.length, insertedCount, pageNumber - 1, totalCardsFetched, startTime, bookmarkId, pageSize, fetchCards, changedDecks.length, deletion);
    }
    return new Response(JSON.stringify({
      success: true,
      message: `Successfully synced ${changedDecks.length} changed decks out of ${allDecks.length} total${fetchCards ? `, fetched ${totalCardsFetched} cards` : ''}`,
      totalDecks: allDecks.length,
      changedDecks: changedDecks.length,
      unchangedDecks: validDecks.length - changedDecks.length,
      deletedDecks: deletion.deletedCount,
      wouldDeleteDecks: deletion.wouldDeleteIds?.length ?? null,
      deletionSkipReason: deletion.skipReason,
      insertedCount: insertedCount,
      cardsFetched: totalCardsFetched,
      decksFetchedCount: decksFetchedCount,
      bookmarkId: bookmarkId,
      forceRefresh: forceRefresh,
      durationMs: Date.now() - startTime
    }), {
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json"
      },
      status: 200
    });
  } catch (error) {
    if (logId) {
      await logError(supabase, logId, error, startTime);
    }
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json"
      },
      status: 500
    });
  }
});
