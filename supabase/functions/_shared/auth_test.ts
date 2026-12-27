// Run: deno test --no-config --allow-env supabase/functions/_shared/auth_test.ts
import { databaseKey, isServiceRole } from "./auth.ts";

const req = (headers: Record<string, string>) => new Request("http://x", { headers });

async function expect(headers: Record<string, string>, want: boolean) {
  if (await isServiceRole(req(headers)) !== want) throw new Error(`${JSON.stringify(headers)} should be ${want}`);
}

Deno.test("legacy key only: exact match on either header", async () => {
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "legacy-key");
  Deno.env.delete("SUPABASE_SECRET_KEYS");
  await expect({}, false);
  await expect({ Authorization: "Bearer " }, false);
  await expect({ Authorization: "Bearer anon-key" }, false);
  await expect({ Authorization: "Bearer legacy-ke" }, false);
  await expect({ Authorization: "Bearer legacy-keyX" }, false);
  await expect({ apikey: "anon-key", Authorization: "Bearer user-jwt" }, false);
  await expect({ Authorization: "Bearer legacy-key" }, true);
  await expect({ Authorization: "bearer legacy-key" }, true);
  await expect({ apikey: "legacy-key" }, true);
  await expect({ apikey: "anon-key", Authorization: "Bearer legacy-key" }, true);
});

Deno.test("new secret keys from SUPABASE_SECRET_KEYS", async () => {
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "legacy-key");
  Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ default: "sb_secret_abc", cron: "sb_secret_def" }));
  await expect({ apikey: "sb_secret_abc" }, true);
  await expect({ apikey: "sb_secret_def" }, true);
  await expect({ Authorization: "Bearer sb_secret_abc" }, true);
  await expect({ apikey: "sb_secret_ab" }, false);
  await expect({ apikey: "sb_publishable_abc" }, false);
  await expect({ Authorization: "Bearer legacy-key" }, true); // legacy still works during migration
});

Deno.test("LEGACY_SERVICE_ROLE_KEY is accepted alongside the platform keys", async () => {
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "platform-key");
  Deno.env.set("LEGACY_SERVICE_ROLE_KEY", "old-legacy-key");
  Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ default: "sb_secret_abc" }));
  await expect({ Authorization: "Bearer old-legacy-key" }, true);
  await expect({ Authorization: "Bearer platform-key" }, true);
  await expect({ apikey: "sb_secret_abc" }, true);
  await expect({ Authorization: "Bearer old-legacy-ke" }, false);
  Deno.env.delete("LEGACY_SERVICE_ROLE_KEY");
});

Deno.test("refuses everything when no key is configured or the JSON is bad", async () => {
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  Deno.env.delete("LEGACY_SERVICE_ROLE_KEY");
  Deno.env.set("SUPABASE_SECRET_KEYS", "not json");
  await expect({ Authorization: "Bearer " }, false);
  await expect({ apikey: "undefined" }, false);
  await expect({ apikey: "not json" }, false);
  Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ empty: "", num: 1 }));
  await expect({ apikey: "1" }, false);
});

Deno.test("databaseKey prefers a new secret key and falls back to the legacy one", () => {
  const check = (want: string | undefined) => {
    if (databaseKey() !== want) throw new Error(`databaseKey() should be ${want}`);
  };
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "legacy-key");
  Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ cron: "sb_secret_def", default: "sb_secret_abc" }));
  check("sb_secret_abc");
  Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({ cron: "sb_secret_def" })); // no key named default
  check("sb_secret_def");
  for (const none of ["{}", "not json"]) {
    Deno.env.set("SUPABASE_SECRET_KEYS", none);
    check("legacy-key");
  }
  Deno.env.delete("SUPABASE_SECRET_KEYS");
  check("legacy-key");
});
