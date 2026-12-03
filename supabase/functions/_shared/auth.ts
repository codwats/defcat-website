// Only the service-role key may call these functions: the pg_cron job and the Next.js server routes.
// The anon key and user tokens are refused, even though both pass the platform's verify_jwt.
export async function isServiceRole(req: Request): Promise<boolean> {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!key || !token) return false;
  // Hash both so the comparison below is fixed-length and constant-time.
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(token)),
    crypto.subtle.digest("SHA-256", enc.encode(key)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
