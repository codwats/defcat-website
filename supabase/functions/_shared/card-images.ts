// Copies one card's image from Scryfall to storage and returns the change to its `cards` row.
type Card = { scryfall_id: string; name: string; layout: string | null; cache_attempts: number | null };
// Stores the file and returns its public URL; throws if it cannot.
type Upload = (fileName: string, image: Blob) => Promise<string>;

// Layouts printed on both sides. Cards saved without a layout are tried for a back if their name has two halves.
const TWO_SIDED = ["transform", "modal_dfc", "reversible_card", "double_faced_token", "art_series"];

export async function cacheCard(card: Card, upload: Upload, fetchImage: typeof fetch = fetch, now = new Date()) {
  const id = card.scryfall_id;
  const tried = { last_cache_attempt_at: now.toISOString() };

  // Returns null when Scryfall has no such image.
  async function copy(face: "front" | "back", fileName: string) {
    const response = await fetchImage(`https://cards.scryfall.io/normal/${face}/${id[0]}/${id[1]}/${id}.jpg`, {
      headers: { "User-Agent": "defcatmtg.com/1.0", Accept: "image/jpeg" },
      signal: AbortSignal.timeout(10_000), // a download that hangs must not stall every run at the same card
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Scryfall HTTP ${response.status}`);
    return await upload(fileName, await response.blob());
  }

  try {
    const front = await copy("front", `${id}.jpg`);
    // A missing image stays missing, so it counts toward giving up. Other errors may be an outage.
    if (!front) return { ...tried, cache_error: "Scryfall HTTP 404", cache_attempts: (card.cache_attempts ?? 0) + 1 };

    const twoSided = TWO_SIDED.includes(card.layout ?? "") || (!card.layout && card.name.includes(" // "));
    const back = twoSided ? await copy("back", `${id}_back.jpg`) : null;
    return { ...tried, cache_error: null, cached_image_url: front, ...(back && { cached_back_image_url: back }) };
  } catch (error) {
    return { ...tried, cache_error: error instanceof Error ? error.message : String(error) };
  }
}
