import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createServer } from "vite";
process.env.VITE_SECURE_BACKEND = "true";
process.env.VITE_SUPABASE_URL = "https://fixture.supabase.co";
process.env.VITE_SUPABASE_ANON_KEY = "fixture-public-key";
const server = await createServer({
  server: { host: "127.0.0.1", port: 0 },
  mode: "test",
});
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const useWebkit = process.env.REPORT_TEST_BROWSER === "webkit";
  browser = await (useWebkit ? webkit : chromium).launch({
    headless: true,
    executablePath: useWebkit
      ? process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH
      : process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  const context = await browser.newContext({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
  });
  let mode = "platform";
  const stalled = [],
    errors = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/health") {
      if (mode === "stall") {
        stalled.push(route);
        return;
      }
      return route.fulfill(
        mode === "platform"
          ? {
              status: 504,
              contentType: "text/plain",
              body: "An error occurred with your deployment. FUNCTION_INVOCATION_TIMEOUT",
            }
          : mode === "database"
            ? {
                status: 503,
                contentType: "application/json",
                body: JSON.stringify({
                  message:
                    "The café database is taking too long to respond. Please try again.",
                }),
              }
            : mode === "invalid"
              ? { status: 200, body: "not JSON" }
              : {
                  status: 200,
                  contentType: "application/json",
                  body: '{"ready":true}',
                },
      );
    }
    if (url.pathname === "/api/session")
      return route.fulfill({
        status: 401,
        contentType: "application/json",
        body: '{"message":"Sign in with your staff PIN."}',
      });
    if (url.pathname.startsWith("/api/"))
      throw Error("Unexpected API request before sign-in: " + url.pathname);
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await page
    .getByRole("heading", {
      name: "Unable to connect to the café",
      exact: true,
    })
    .waitFor();
  assert.match(await page.getByRole("alert").innerText(), /taking too long/);
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /Unexpected token|not valid JSON|FUNCTION_INVOCATION/,
  );
  mode = "healthy";
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await page.getByText("Enter your PIN to clock in", { exact: true }).waitFor();
  for (const failure of ["database", "invalid", "stall"]) {
    mode = failure;
    const started = Date.now();
    await page.reload();
    await page
      .getByRole("heading", {
        name: "Unable to connect to the café",
        exact: true,
      })
      .waitFor();
    if (failure === "stall")
      assert.ok(
        Date.now() - started < 17000,
        "Startup exceeded its bounded client deadline.",
      );
    assert.doesNotMatch(
      await page.getByRole("alert").innerText(),
      /Unexpected token|JSON/,
    );
    for (const route of stalled.splice(0)) await route.abort().catch(() => {});
    mode = "healthy";
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await page
      .getByText("Enter your PIN to clock in", { exact: true })
      .waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
  }
  await page.setViewportSize({ width: 1180, height: 820 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: platform text/HTML-style failure, database outage, malformed response and hung startup all show readable errors; retry reaches PIN screen in tablet browsers. No live requests or sales.",
  );
} finally {
  await browser?.close();
  await server.close();
}
