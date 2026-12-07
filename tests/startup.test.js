import test from "node:test";
import assert from "node:assert/strict";
import { fetchApi, readApiResponse } from "../src/utils/apiResponse.js";
import { checkReadiness } from "../server/readiness.js";
import { pollRetryDelay } from "../src/utils/polling.js";

test("failed background reads back off to a bounded one-minute interval", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 100].map(pollRetryDelay),
    [10000, 20000, 40000, 60000, 60000],
  );
});

test("API accepts JSON success and preserves meaningful server errors", async () => {
  assert.deepEqual(await readApiResponse(new Response('{"ready":true}')), {
    ready: true,
  });
  assert.deepEqual(await readApiResponse(new Response("[]")), []);
  await assert.rejects(
    readApiResponse(
      new Response('{"message":"Sign in with your staff PIN."}', {
        status: 401,
      }),
    ),
    (error) => error.status === 401 && /staff PIN/.test(error.message),
  );
});
test("plain text platform timeouts, HTML and malformed/empty JSON produce readable errors", async () => {
  for (const [status, body] of [
    [504, "An error occurred with your deployment."],
    [502, "<html>Bad gateway</html>"],
    [200, ""],
    [200, '{"ready":'],
    [200, "null"],
  ]) {
    await assert.rejects(
      readApiResponse(new Response(body, { status })),
      (error) =>
        error.status === status &&
        error.code === "INVALID_API_RESPONSE" &&
        !/Unexpected token|JSON|<html>/.test(error.message),
    );
  }
});
test("API requests time out with an actionable message and cancel their fetch", async () => {
  let signal;
  const fetcher = (_url, options) =>
    new Promise((_, reject) => {
      signal = options.signal;
      signal.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  await assert.rejects(
    fetchApi(fetcher, "/api/health", {}, 15),
    (error) => error.status === 504 && error.code === "REQUEST_TIMEOUT",
  );
  assert.equal(signal.aborted, true);
});
test("caller abort stays an AbortError, while network failures get a readable message", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    fetchApi(
      async () => {
        throw new DOMException("Aborted", "AbortError");
      },
      "/api/health",
      { signal: controller.signal },
    ),
    { name: "AbortError" },
  );
  await assert.rejects(
    fetchApi(async () => {
      throw new TypeError("Failed to fetch");
    }, "/api/health"),
    (error) =>
      error.code === "NETWORK_ERROR" &&
      /internet connection/.test(error.message),
  );
});
function healthAdmin(result) {
  return {
    from(table) {
      assert.equal(table, "app_sessions");
      return {
        select() {
          return this;
        },
        limit(limit) {
          assert.equal(limit, 0);
          return this;
        },
        abortSignal(signal) {
          return typeof result === "function"
            ? result(signal)
            : Promise.resolve(result);
        },
      };
    },
  };
}
test("database readiness stays false on missing schema, denial, outage and stalled queries", async () => {
  assert.deepEqual(
    await checkReadiness(healthAdmin({ status: 200, data: [] })),
    { ready: true },
  );
  for (const result of [
    { status: 404, data: null },
    { status: 400, error: { code: "42P01" } },
    { status: 401, error: { message: "Invalid key" } },
    { status: 503, error: { message: "Unavailable" } },
    { status: 200, data: null },
  ])
    await assert.rejects(
      checkReadiness(healthAdmin(result)),
      (error) => error.status === 503,
    );
  let cancelled = false;
  const stalled = healthAdmin(
    (signal) =>
      new Promise(() => {
        signal.addEventListener("abort", () => (cancelled = true));
      }),
  );
  await assert.rejects(
    checkReadiness(stalled, { timeoutMs: 15 }),
    (error) => error.status === 503 && error.code === "DATABASE_TIMEOUT",
  );
  assert.equal(cancelled, true);
});
