// Run: deno test --no-config supabase/functions/_shared/deletions_test.ts
import { decideDeletions } from "./deletions.ts";

// Deck IDs "d1".."dN"; a list with decks missing starts later, e.g. ids(100, 4) lacks d1, d2 and d3.
const ids = (last: number, first = 1) => Array.from({ length: last - first + 1 }, (_, i) => `d${first + i}`);

function expect(run: Partial<Parameters<typeof decideDeletions>[0]>, want: ReturnType<typeof decideDeletions>) {
  const fetchedIds = run.fetchedIds ?? [];
  const got = decideDeletions({ scheduled: true, fetchedIds, totalResults: fetchedIds.length, storedIds: [], keepIds: [], ...run });
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}

Deno.test("normal removal: deletes the stored decks that left the bookmark, and ignores new ones", () => {
  expect({ fetchedIds: [...ids(100, 3), "new"], storedIds: ids(100) }, {
    deleteIds: ["d1", "d2"],
    wouldDeleteIds: ids(2),
    skipReason: null,
  });
});

Deno.test("decks saved by the Finish button: never deleted, and not counted as removals", () => {
  expect({ fetchedIds: ids(100, 3), storedIds: ids(100), keepIds: ["d1", "d50"] }, {
    deleteIds: ["d2"],
    wouldDeleteIds: ["d2"],
    skipReason: null,
  });
  // 6 are missing, but only 5 of them could go.
  expect({ fetchedIds: ids(100, 7), storedIds: ids(100), keepIds: ["d1"] }, {
    deleteIds: ["d2", "d3", "d4", "d5", "d6"],
    wouldDeleteIds: ["d2", "d3", "d4", "d5", "d6"],
    skipReason: null,
  });
});

Deno.test("more than 5 removals: deletes nothing", () => {
  expect({ fetchedIds: ids(413, 6), storedIds: ids(413) }, {
    deleteIds: ["d1", "d2", "d3", "d4", "d5"],
    wouldDeleteIds: ["d1", "d2", "d3", "d4", "d5"],
    skipReason: null,
  });
  // The first stale run: 407 fetched, 413 stored.
  expect({ fetchedIds: ids(413, 7), storedIds: ids(413) }, {
    deleteIds: [],
    wouldDeleteIds: ids(6),
    skipReason: "would delete 6 decks, more than 5",
  });
});

Deno.test("list under 90% of the stored count: deletes nothing", () => {
  expect({ fetchedIds: ids(30, 4), storedIds: ids(30) }, {
    deleteIds: ["d1", "d2", "d3"], // 27 of 30 is exactly 90%
    wouldDeleteIds: ids(3),
    skipReason: null,
  });
  expect({ fetchedIds: ids(30, 5), storedIds: ids(30) }, {
    deleteIds: [],
    wouldDeleteIds: ids(4),
    skipReason: "list shrank: 26 fetched, 30 stored",
  });
  // A deck repeated across pages counts once.
  expect({ fetchedIds: [...ids(30, 5), "d30"], totalResults: 26, storedIds: ids(30) }, {
    deleteIds: [],
    wouldDeleteIds: ids(4),
    skipReason: "list shrank: 26 fetched, 30 stored",
  });
});

Deno.test("partial fetch: deletes nothing", () => {
  const partial = (totalResults: number, fetchedIds: (string | undefined)[], reason: string) =>
    expect({ fetchedIds, totalResults, storedIds: ids(100) }, { deleteIds: [], wouldDeleteIds: ids(1), skipReason: reason });
  partial(100, ids(100, 2), "partial fetch: 99 of 100 decks");
  // A deck repeated across pages hides that another one was missed.
  partial(100, [...ids(100, 2), "d100"], "partial fetch: 99 of 100 decks");
  // An entry without an ID could be any stored deck.
  partial(100, [...ids(100, 2), undefined], "partial fetch: 99 of 100 decks");
  // Moxfield did not say how many decks there are.
  partial(NaN, ids(100, 2), "Moxfield sent no totalResults");
});

Deno.test("empty list: deletes nothing", () => {
  expect({ fetchedIds: [], storedIds: ids(3) }, { deleteIds: [], wouldDeleteIds: ids(3), skipReason: "empty list" });
});

Deno.test("any run but the scheduled one: deletes nothing", () => {
  expect({ scheduled: false, fetchedIds: ids(100, 3), storedIds: ids(100) }, {
    deleteIds: [],
    wouldDeleteIds: ids(2),
    skipReason: "not the scheduled run",
  });
  // The other checks still report, so the log shows whether a scheduled run would pass them.
  expect({ scheduled: false, fetchedIds: ids(100, 7), storedIds: ids(100) }, {
    deleteIds: [],
    wouldDeleteIds: ids(6),
    skipReason: "would delete 6 decks, more than 5",
  });
});
