import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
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
async function logSuccess(supabase, logId, totalDecks, insertedCount, pagesFetched, cardsFetched, startTime, bookmarkId, pageSize, fetchCards, changedCount, deletedCount) {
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
      deleted_count: deletedCount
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
    const cardIds = cardsToUpsert.map((c)=>c.id);
    const cacheUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/cache-images`;
    fetch(cacheUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        cardIds: cardIds
      })
    }).catch((err)=>{
      console.warn('Image cache trigger failed (non-blocking):', err.message);
    });
    console.log(`Triggered image caching for ${cardIds.length} cards`);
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
// ===== Main handler =====
serve(async (req)=>{
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: corsHeaders
    });
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const supabase = createClient(supabaseUrl, supabaseKey);
  const startTime = Date.now();
  let logId = null;
  let bookmarkId = "xpGzQ";
  try {
    bookmarkId = Deno.env.get("MOXFIELD_BOOKMARK_ID") || "xpGzQ";
    let pageSize = 101;
    let fetchCards = false;
    let maxDecksToFetch = null;
    let handleDeletions = false;
    let forceRefresh = false;
    // Parse request parameters
    const url = new URL(req.url);
    const queryBookmarkId = url.searchParams.get("bookmarkId");
    const queryFetchCards = url.searchParams.get("fetchCards");
    const queryMaxDecks = url.searchParams.get("maxDecks");
    const queryHandleDeletions = url.searchParams.get("handleDeletions");
    const queryForceRefresh = url.searchParams.get("forceRefresh");
    if (queryBookmarkId) bookmarkId = queryBookmarkId;
    if (queryFetchCards === "true") fetchCards = true;
    if (queryMaxDecks) maxDecksToFetch = parseInt(queryMaxDecks);
    if (queryHandleDeletions === "true") handleDeletions = true;
    if (queryForceRefresh === "true") forceRefresh = true;
    // Check request body
    if (req.body) {
      try {
        const body = await req.json();
        if (body.bookmarkId) bookmarkId = body.bookmarkId;
        if (body.pageSize) pageSize = body.pageSize;
        if (body.fetchCards !== undefined) fetchCards = body.fetchCards;
        if (body.maxDecks) maxDecksToFetch = body.maxDecks;
        if (body.handleDeletions !== undefined) handleDeletions = body.handleDeletions;
        if (body.forceRefresh !== undefined) forceRefresh = body.forceRefresh;
      } catch  {
      // Continue with defaults
      }
    }
    logId = await logStart(supabase, bookmarkId, pageSize, fetchCards);
    // ===== Fetch all deck metadata from Moxfield =====
    let pageNumber = 1;
    let allDecks = [];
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
    // ===== Handle deletions if requested =====
    let deletedCount = 0;
    if (handleDeletions) {
      const { data: allStoredDecks } = await supabase.from('moxfield_decks').select('moxfield_id, name');
      const removedDecks = allStoredDecks?.filter((d)=>!moxfieldDeckIds.includes(d.moxfield_id)) || [];
      if (removedDecks.length > 0) {
        console.log(`\n🗑️  Removing ${removedDecks.length} decks no longer in bookmark...`);
        for (const deck of removedDecks){
          console.log(`  - DELETED: ${deck.name}`);
        }
        const removedIds = removedDecks.map((d)=>d.moxfield_id);
        await supabase.from('decklist_cards').delete().in('moxfield_deck_id', removedIds);
        await supabase.from('moxfield_decks').delete().in('moxfield_id', removedIds);
        deletedCount = removedDecks.length;
      }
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
    if (logId) {
      await logSuccess(supabase, logId, allDecks.length, insertedCount, pageNumber - 1, totalCardsFetched, startTime, bookmarkId, pageSize, fetchCards, changedDecks.length, deletedCount);
    }
    return new Response(JSON.stringify({
      success: true,
      message: `Successfully synced ${changedDecks.length} changed decks out of ${allDecks.length} total${fetchCards ? `, fetched ${totalCardsFetched} cards` : ''}`,
      totalDecks: allDecks.length,
      changedDecks: changedDecks.length,
      unchangedDecks: validDecks.length - changedDecks.length,
      deletedDecks: deletedCount,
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
