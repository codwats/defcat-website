// Deletions are permanent, and Moxfield can return a stale or short list. The stale runs of
// 25 Nov - 3 Dec deleted 6, 9, 20 and 22 live decks; normal runs delete few or none.
const MAX_DELETIONS = 5;

// fetchedIds: every entry on the fetched list, also those the sync drops, so they do not look removed.
// keepIds: decks that may never have been in the bookmark, so missing from it does not mean removed.
// totalResults: how many decks Moxfield says the list has; NaN if it does not say.
export function decideDeletions({ scheduled, fetchedIds, totalResults, storedIds, keepIds }: {
  scheduled: boolean;
  fetchedIds: (string | undefined)[];
  totalResults: number;
  storedIds: string[];
  keepIds: string[];
}): { deleteIds: string[]; wouldDeleteIds: string[]; skipReason: string | null } {
  const fetched = new Set(fetchedIds.filter(Boolean));
  const keep = new Set(keepIds);
  const missing = storedIds.filter((id) => !fetched.has(id) && !keep.has(id));
  let skipReason = null;
  if (fetched.size === 0) {
    skipReason = "empty list";
  } else if (Number.isNaN(totalResults)) {
    skipReason = "Moxfield sent no totalResults";
  } else if (fetched.size < totalResults) {
    skipReason = `partial fetch: ${fetched.size} of ${totalResults} decks`;
  } else if (fetched.size * 10 < storedIds.length * 9) {
    skipReason = `list shrank: ${fetched.size} fetched, ${storedIds.length} stored`;
  } else if (missing.length > MAX_DELETIONS) {
    skipReason = `would delete ${missing.length} decks, more than ${MAX_DELETIONS}`;
  } else if (!scheduled) { // last, so the log of any run shows whether the list passes the checks
    skipReason = "not the scheduled run";
  }
  return { deleteIds: skipReason ? [] : missing, wouldDeleteIds: missing, skipReason };
}
