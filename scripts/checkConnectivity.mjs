// Trusted build diagnostic: read-only, zero-row probes. Never logs credentials or rows.
import { createClient } from "@supabase/supabase-js";
const origin = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!origin || !key)
  throw Error("Private server connection configuration is missing.");
const target = new URL(origin);
if (target.hostname !== "glbrfvqdtwvwzxbumeac.supabase.co")
  throw Error("Unexpected café database target.");
console.log(
  JSON.stringify({
    diagnostic: "server-config",
    hostname: target.hostname,
    keyPresent: true,
    cutover: process.env.SECURE_CUTOVER_ACTIVE === "true",
  }),
);
await Promise.all(
  ["app_sessions", "products"].map(async (table) => {
    const started = Date.now();
    try {
      const response = await fetch(
        new URL(
          `/rest/v1/${table}?select=${table === "products" ? "id" : "token_hash"}&limit=0`,
          origin,
        ),
        {
          headers: { apikey: key, Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(10000),
        },
      );
      const text = await response.text();
      let result;
      try {
        result = JSON.parse(text);
      } catch {}
      console.log(
        JSON.stringify({
          diagnostic: "database-read",
          table,
          status: response.status,
          ms: Date.now() - started,
          validArray: Array.isArray(result),
          code: result?.code,
          message: response.ok ? undefined : result?.message?.slice(0, 200),
          type: response.headers.get("content-type"),
        }),
      );
    } catch (error) {
      console.log(
        JSON.stringify({
          diagnostic: "database-read",
          table,
          error: error.name,
          cause: error.cause?.code,
          ms: Date.now() - started,
        }),
      );
    }
  }),
);
const admin = createClient(origin, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  started = Date.now();
const result = await admin
  .from("app_sessions")
  .select("token_hash,staff_id,auth_version,expires_at")
  .limit(0)
  .abortSignal(AbortSignal.timeout(10000));
console.log(
  JSON.stringify({
    diagnostic: "sdk-health",
    status: result.status,
    ms: Date.now() - started,
    validArray: Array.isArray(result.data),
    code: result.error?.code,
    message: result.error?.message?.slice(0, 200),
  }),
);
