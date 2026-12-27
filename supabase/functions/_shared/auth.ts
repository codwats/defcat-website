// Only a secret key may call these functions: the pg_cron job and the Next.js server routes.
// The anon/publishable key and user tokens are refused. Accepts the legacy service_role key
// (retired early 2027) and the new sb_secret_ keys, which are not JWTs, so deploy with
// verify_jwt off and rely on this check.
function secretKeys(): string[] {
  // shortcut: LEGACY_SERVICE_ROLE_KEY is a custom secret holding the legacy key, because once new keys exist
  // the platform's SUPABASE_SERVICE_ROLE_KEY no longer matches it. Remove when defcatmtg.com sends sb_secret_ (before 2027).
  const keys: unknown[] = [Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), Deno.env.get("LEGACY_SERVICE_ROLE_KEY")];
  try {
    const { default: main, ...others } = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    keys.unshift(main, ...Object.values(others));
  } catch {
    // Malformed or absent: fall back to the legacy key only.
  }
  return keys.filter((k): k is string => typeof k === "string" && k.length > 0);
}

// The key for a function's own database client. New secret keys come first: Supabase documents
// SUPABASE_SERVICE_ROLE_KEY as a legacy key, so it cannot be relied on once legacy keys are disabled.
export function databaseKey(): string | undefined {
  return secretKeys()[0];
}

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

export async function isServiceRole(req: Request): Promise<boolean> {
  // New keys go on the apikey header; legacy callers send Authorization: Bearer.
  const tokens = [
    req.headers.get("apikey") ?? "",
    (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, ""),
  ].filter((t) => t.length > 0);
  const keys = secretKeys();
  for (const token of tokens) {
    const x = await sha256(token);
    for (const key of keys) {
      // Compare digests so the check is fixed-length and constant-time.
      const y = await sha256(key);
      let diff = 0;
      for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
      if (diff === 0) return true;
    }
  }
  return false;
}
