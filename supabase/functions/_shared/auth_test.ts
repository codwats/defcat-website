// Run: deno test --no-config --allow-env supabase/functions/_shared/auth_test.ts
import { isServiceRole } from "./auth.ts";

const req = (auth?: string) => new Request("http://x", { headers: auth ? { Authorization: auth } : {} });

Deno.test("only the exact service-role key passes", async () => {
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  const cases: [string | undefined, boolean][] = [
    [undefined, false],
    ["", false],
    ["Bearer ", false],
    ["Bearer anon-key", false],
    ["Bearer service-ke", false],
    ["Bearer service-keyX", false],
    ["service-key", true], // bare key, no scheme
    ["Bearer service-key", true],
    ["bearer service-key", true],
  ];
  for (const [auth, want] of cases) {
    if (await isServiceRole(req(auth)) !== want) throw new Error(`${auth} should be ${want}`);
  }
});

Deno.test("refuses everything when the key is not configured", async () => {
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  if (await isServiceRole(req("Bearer "))) throw new Error("empty key must not pass");
  if (await isServiceRole(req("Bearer undefined"))) throw new Error("missing key must not pass");
});
