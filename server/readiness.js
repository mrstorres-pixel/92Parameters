import { fail } from "./security.js";

export async function checkReadiness(admin, { timeoutMs = 8000 } = {}) {
  const controller = new AbortController();
  let timer;
  try {
    const probe = await Promise.race([
      admin
        .from("app_sessions")
        .select("token_hash,staff_id,auth_version,expires_at")
        .limit(0)
        .abortSignal(controller.signal),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          // Return JSON before Vercel's invocation deadline and cancel the query.
          reject(
            Object.assign(
              new Error(
                "The café database is taking too long to respond. Please try again.",
              ),
              { status: 503, code: "DATABASE_TIMEOUT" },
            ),
          );
          controller.abort();
        }, timeoutMs);
      }),
    ]);
    if (probe.error || probe.status !== 200 || !Array.isArray(probe.data)) {
      if (
        ["42P01", "42703", "PGRST205"].includes(probe.error?.code) ||
        probe.status === 404
      )
        fail(
          503,
          "Database preparation is incomplete or unavailable. Check the café preparation SQL and server settings.",
        );
      if ([401, 403].includes(probe.status))
        fail(
          503,
          "The café database connection needs administrator attention.",
        );
      fail(
        503,
        "The café database is temporarily unavailable. Please try again.",
      );
    }
    return { ready: true };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
