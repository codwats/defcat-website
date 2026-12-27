// Run: deno test --no-config supabase/functions/_shared/card-images_test.ts
import { cacheCard } from "./card-images.ts";

const NOW = new Date("2026-12-27T12:00:00Z");
const card = { id: "Ab1", name: "Sol Ring", scryfall_id: "cd123", layout: "normal", cache_attempts: 0 };

// Answers each Scryfall URL with the given status (200 for any not listed) and records what was asked and stored.
async function run(overrides: Partial<typeof card> | { layout: string | null }, statuses: Record<string, number> = {}) {
  const fetched: string[] = [];
  const stored: string[] = [];
  const update = await cacheCard(
    { ...card, ...overrides },
    (fileName) => {
      stored.push(fileName);
      return Promise.resolve(`https://store/${fileName}`);
    },
    (url) => {
      fetched.push(String(url));
      return Promise.resolve(new Response("jpg", { status: statuses[String(url)] ?? 200 }));
    },
    NOW,
  );
  return { fetched, stored, update };
}

function equal(got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}

const FRONT = "https://cards.scryfall.io/normal/front/c/d/cd123.jpg";

Deno.test("single-faced card: stores the front image and records its URL", async () => {
  equal(await run({}), {
    fetched: [FRONT],
    stored: ["cd123.jpg"],
    update: {
      last_cache_attempt_at: "2026-12-27T12:00:00.000Z",
      cache_error: null,
      cached_image_url: "https://store/cd123.jpg",
    },
  });
});

Deno.test("missing image (404): stores nothing and counts the attempt, so the card is given up after a few", async () => {
  equal(await run({ cache_attempts: 2 }, { [FRONT]: 404 }), {
    fetched: [FRONT],
    stored: [],
    update: { last_cache_attempt_at: "2026-12-27T12:00:00.000Z", cache_error: "Scryfall HTTP 404", cache_attempts: 3 },
  });
});

Deno.test("outage (503, network error, storage error): records the error without counting the attempt", async () => {
  const later = (cache_error: string) => ({ last_cache_attempt_at: "2026-12-27T12:00:00.000Z", cache_error });
  equal((await run({}, { [FRONT]: 503 })).update, later("Scryfall HTTP 503"));

  const fail = () => Promise.reject(new Error("quota exceeded"));
  const ok = () => Promise.resolve(new Response("jpg"));
  equal(await cacheCard(card, fail, ok, NOW), later("quota exceeded"));
  equal(await cacheCard(card, fail, fail, NOW), later("quota exceeded"));
});

const BACK = "https://cards.scryfall.io/normal/back/c/d/cd123.jpg";

Deno.test("double-faced card: stores both faces, also when the layout was never recorded", async () => {
  for (const faces of [{ layout: "transform" }, { layout: null, name: "Delver of Secrets // Insectile Aberration" }]) {
    const { stored, update } = await run(faces);
    equal(stored, ["cd123.jpg", "cd123_back.jpg"]);
    equal(update, {
      last_cache_attempt_at: "2026-12-27T12:00:00.000Z",
      cache_error: null,
      cached_image_url: "https://store/cd123.jpg",
      cached_back_image_url: "https://store/cd123_back.jpg",
    });
  }
});

Deno.test("no back image (split card with no layout): the front is still cached", async () => {
  const { stored, update } = await run({ layout: null, name: "Wear // Tear" }, { [BACK]: 404 });
  equal(stored, ["cd123.jpg"]);
  equal(update, {
    last_cache_attempt_at: "2026-12-27T12:00:00.000Z",
    cache_error: null,
    cached_image_url: "https://store/cd123.jpg",
  });
});

Deno.test("back image fails in an outage: the card is not marked cached, so both faces are retried", async () => {
  const { update } = await run({ layout: "modal_dfc" }, { [BACK]: 503 });
  equal(update, { last_cache_attempt_at: "2026-12-27T12:00:00.000Z", cache_error: "Scryfall HTTP 503" });
});
