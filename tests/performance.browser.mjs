import assert from "node:assert/strict";
import { build, preview } from "vite";
import { chromium, webkit } from "playwright";

// Verify real production chunks, with isolated API fixtures and no live records.
Object.assign(process.env, {
  VITE_SECURE_BACKEND: "true",
  VITE_SUPABASE_URL: "https://fixture.supabase.co",
  VITE_SUPABASE_ANON_KEY: "fixture-public-key",
});
await build({
  mode: "test",
  build: { outDir: ".tmp/performance-dist", emptyOutDir: true },
});
const server = await preview({
  build: { outDir: ".tmp/performance-dist" },
  preview: { host: "127.0.0.1", port: 0 },
});
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const isWebkit = process.env.REPORT_TEST_BROWSER === "webkit";
const browser = await (isWebkit ? webkit : chromium).launch({
  headless: true,
  executablePath: isWebkit
    ? process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH
    : process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
try {
  const context = await browser.newContext({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
  });
  const scripts = [],
    apiErrors = [],
    owner = { id: 1, name: "Fixture owner", role: "owner" };
  let loggedIn = false,
    orderStarted = false,
    billsParallel = false;
  let startOrders;
  const ordersStarted = new Promise((resolve) => {
    startOrders = resolve;
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.endsWith(".js")) {
      scripts.push(url.pathname);
      if (/\/Inventory-/.test(url.pathname)) return route.abort();
      if (/\/PointOfSale-/.test(url.pathname))
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const reply = (body, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (url.pathname === "/api/health") return reply({ ready: true });
    if (url.pathname === "/api/session") {
      if (route.request().method() === "POST") loggedIn = true;
      return loggedIn
        ? reply(owner)
        : reply({ error: "Sign in required" }, 401);
    }
    if (url.pathname === "/api/pos-catalog")
      return reply({
        revision: 1,
        categories: [
          { id: 1, name: "Food", parent_id: null, productCount: 0 },
          { id: 2, name: "Drinks", parent_id: null, productCount: 0 },
        ],
        products: [],
      });
    if (url.pathname === "/api/orders") {
      orderStarted = true;
      startOrders();
      return reply([]);
    }
    if (url.pathname === "/api/data/running_bills") {
      await Promise.race([
        ordersStarted,
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
      billsParallel = orderStarted;
      return reply([]);
    }
    if (
      [
        "/api/data/transactions",
        "/api/data/ingredients",
        "/api/data/products",
      ].includes(url.pathname)
    )
      return reply([]);
    apiErrors.push(url.pathname);
    return reply({ error: "Unexpected fixture API" }, 500);
  });
  const page = await context.newPage();
  async function openNavigation() {
    if (
      (await page.locator(".menu-toggle").isVisible()) &&
      !(await page
        .locator(".sidebar")
        .evaluate((el) => el.classList.contains("mobile-open")))
    )
      await page.locator(".menu-toggle").click();
  }
  await page.goto(origin);
  await page.getByText("Enter your PIN to clock in").waitFor();
  assert.equal(
    scripts.some((path) =>
      /\/(PointOfSale|BusinessReport|TransactionReport|CashManagement|Kitchen|Inventory|Dashboard)-/.test(
        path,
      ),
    ),
    false,
    "PIN screen must not download workspaces",
  );
  const startupBytes = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => e.name.endsWith(".js"))
      .reduce((sum, e) => sum + e.decodedBodySize, 0),
  );
  assert.ok(
    startupBytes < 450_000,
    `Initial JS budget exceeded: ${startupBytes}`,
  );
  await page.keyboard.type("1234");
  await page.getByRole("heading", { name: "Today's Overview" }).waitFor();
  await openNavigation();
  const posLoaded = page.waitForRequest((request) =>
    /\/PointOfSale-.*\.js$/.test(new URL(request.url()).pathname),
  );
  await page.getByRole("link", { name: "Point of Sale", exact: true }).click();
  await posLoaded;
  assert.equal(
    await page.locator(".header").isVisible(),
    true,
    "Navigation controls must remain visible while a workspace loads",
  );
  await page.getByRole("status").filter({ hasText: "Opening page" }).waitFor();
  await page.getByPlaceholder("Search products...").waitFor();
  await ordersStarted;
  await page.waitForFunction(
    () => !document.body.textContent.includes("Opening page"),
  );
  assert.equal(
    billsParallel,
    true,
    "Saved bills and orders must be fetched concurrently",
  );
  await page.setViewportSize({ width: 1180, height: 820 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
  );
  await openNavigation();
  await page.getByRole("link", { name: "Inventory", exact: true }).click();
  await page
    .getByRole("heading", { name: "Unable to open this page" })
    .waitFor();
  assert.ok(
    await page.getByRole("button", { name: "Reload page" }).isVisible(),
  );
  await openNavigation();
  await page.getByRole("link", { name: "Point of Sale", exact: true }).click();
  await page.getByPlaceholder("Search products...").waitFor();
  assert.equal(
    await page
      .getByRole("heading", { name: "Unable to open this page" })
      .count(),
    0,
  );
  assert.deepEqual(apiErrors, []);
  console.log(
    `PASS: production PIN screen loads ${startupBytes} bytes of JavaScript without page chunks; navigation stays available during lazy loading; POS reads are parallel; failed chunks offer recovery; tablet rotation works.`,
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
