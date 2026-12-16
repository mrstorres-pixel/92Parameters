import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createServer } from "vite";
import { createSecureDb, prepareTestPins, sql } from "./helpers/secureDb.js";
import { fixtureAdmin } from "./helpers/fixtureAdmin.js";
import { createHandler } from "../server/backend.js";

process.env.VITE_SECURE_BACKEND = "true";
process.env.VITE_SUPABASE_URL = "https://fixture.supabase.co";
process.env.VITE_SUPABASE_ANON_KEY = "fixture-key";
process.env.SUPABASE_URL = "https://fixture.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
process.env.SECURE_CUTOVER_ACTIVE = "true";
const db = await createSecureDb();
await db.exec(
  `alter table products add column "isAvailable" boolean default true, add column emoji text;create sequence fixture_product_ids start 100;alter table products alter column id set default nextval('fixture_product_ids');`,
);
await db.exec(await sql("20261216122741_owner_pos_categories.sql"));
await prepareTestPins(db);
await db.exec(await sql("20261123123554_secure_pos_cutover.sql"));
const fixture = fixtureAdmin(db),
  handler = createHandler({
    adminFactory: () => fixture.admin,
    secret: () => "test-pepper",
    fetcher: fixture.fetcher,
  });
const server = await createServer({
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "isolated-secure-api",
      configureServer(server) {
        server.middlewares.use("/api", (req, res) => {
          const set = res.setHeader.bind(res);
          res.setHeader = (name, value) =>
            set(
              name,
              name.toLowerCase() === "set-cookie"
                ? value.replace("; Secure", "")
                : value,
            ); // HTTP fixture only; production cookie remains Secure.
          handler(req, res);
        });
      },
    },
  ],
});
let browser;
const errors = [];
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const isWebkit = process.env.REPORT_TEST_BROWSER === "webkit";
  browser = await (isWebkit ? webkit : chromium).launch({
    headless: true,
    executablePath: isWebkit
      ? process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH
      : process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  async function tablet(pin) {
    const context = await browser.newContext({
      viewport: { width: 820, height: 1180 },
      hasTouch: true,
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (
        url.hostname === "fixture.supabase.co" &&
        url.pathname.startsWith("/storage/v1/object/sign/")
      ) {
        const key = decodeURIComponent(url.pathname.split("/object/sign/")[1]);
        const body = fixture.objects.get(key);
        return body
          ? route.fulfill({ status: 200, contentType: "image/jpeg", body })
          : route.abort();
      }
      return route.abort();
    });
    await context.addInitScript(() => {
      window.chimeNotes = 0;
      window.AudioContext = class {
        state = "running";
        currentTime = 0;
        destination = {};
        async resume() {
          this.state = "running";
        }
        async close() {
          this.state = "closed";
        }
        createOscillator() {
          return {
            frequency: { value: 0 },
            connect() {},
            start() {
              window.chimeNotes++;
            },
            stop() {},
          };
        }
        createGain() {
          return {
            gain: {
              setValueAtTime() {},
              linearRampToValueAtTime() {},
              exponentialRampToValueAtTime() {},
            },
            connect() {},
          };
        }
      };
      window.cameraRequests = [];
      window.zoomRequests = [];
      const getUserMedia = async (constraints) => {
        if (window.denyCamera)
          throw new DOMException("Denied", "NotAllowedError");
        const selected = constraints.video.deviceId?.exact || "rear-wide";
        window.cameraRequests.push(selected);
        const controls = (track) => {
          Object.defineProperty(track, "getSettings", {
            value: () => ({ deviceId: selected }),
            configurable: true,
          });
          Object.defineProperty(track, "getCapabilities", {
            value: () => ({ zoom: { min: 1, max: 4 } }),
            configurable: true,
          });
          Object.defineProperty(track, "applyConstraints", {
            value: async (c) => {
              window.zoomRequests.push(c);
            },
            configurable: true,
          });
          return track;
        };
        const canvas = document.createElement("canvas");
        canvas.width = 1600;
        canvas.height = 1200;
        const ctx = canvas.getContext("2d");
        const draw = () => {
          ctx.fillStyle = "white";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "black";
          ctx.font = "30px sans-serif";
          ctx.fillText("TEST PAYMENT APPROVED", 40, 100);
        };
        draw();
        // Playwright's Windows WebKit build has no canvas.captureStream. Supply
        // the camera frame at the media boundary; the app still captures/uploads JPEG.
        if (!canvas.captureStream) {
          const descriptor = Object.getOwnPropertyDescriptor(
            HTMLMediaElement.prototype,
            "srcObject",
          );
          Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
            configurable: true,
            get() {
              return this._fixtureStream;
            },
            set(value) {
              this._fixtureStream = value;
            },
          });
          Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
            configurable: true,
            get() {
              return 1600;
            },
          });
          Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", {
            configurable: true,
            get() {
              return 1200;
            },
          });
          HTMLMediaElement.prototype.play = async () => {};
          const original = CanvasRenderingContext2D.prototype.drawImage;
          CanvasRenderingContext2D.prototype.drawImage = function (
            source,
            ...args
          ) {
            return original.call(
              this,
              source instanceof HTMLVideoElement ? canvas : source,
              ...args,
            );
          };
          const track = controls({ stop() {} });
          return { getTracks: () => [track], getVideoTracks: () => [track] };
        }
        const stream = canvas.captureStream(10);
        controls(stream.getVideoTracks()[0]);
        const timer = setInterval(draw, 100);
        stream
          .getTracks()[0]
          .addEventListener("ended", () => clearInterval(timer));
        return stream;
      };
      if (!navigator.mediaDevices)
        Object.defineProperty(navigator, "mediaDevices", { value: {} });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        value: getUserMedia,
      });
      Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
        value: async () => [
          {
            kind: "videoinput",
            deviceId: "rear-wide",
            label: "Back wide camera",
          },
          { kind: "videoinput", deviceId: "front", label: "Front camera" },
        ],
      });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${origin}/#/pos`);
    await page.getByText("Enter your PIN to clock in").waitFor();
    for (const digit of pin)
      await page.getByRole("button", { name: digit, exact: true }).click();
    return page;
  }
  const counter = await tablet("2468"),
    kitchen = await tablet("9753");
  await kitchen
    .getByRole("heading", { name: "Kitchen tickets", exact: true, level: 1 })
    .waitFor();
  assert.equal(
    await kitchen.getByRole("link", { name: "Reports", exact: true }).count(),
    0,
  );
  assert.equal(
    await kitchen.evaluate(
      async () => (await fetch("/api/data/transactions")).status,
    ),
    403,
  );
  const foodName = "Food with a long preparation note";
  // Owner category operations flow through the actual API and PostgreSQL.
  const observer = await tablet("1357");
  await observer.locator(".product-card").filter({ hasText: foodName }).click();
  assert.equal(
    await observer
      .getByRole("button", { name: "Manage categories", exact: true })
      .count(),
    0,
  );
  await observer
    .locator(".tabs")
    .getByRole("button", { name: "Food", exact: true })
    .click();
  await counter.locator(".product-card").filter({ hasText: foodName }).click();
  await counter
    .getByRole("button", { name: "Manage categories", exact: true })
    .click();
  const categoriesDialog = counter.getByRole("dialog", {
    name: "Manage POS categories",
    exact: true,
  });
  await categoriesDialog
    .getByLabel("Category name", { exact: true })
    .fill("Seasonal");
  await categoriesDialog
    .getByRole("button", { name: "Add category", exact: true })
    .click();
  await categoriesDialog
    .getByLabel("Category level")
    .selectOption({ label: "Subcategory of Seasonal" });
  await categoriesDialog
    .getByLabel("Category name", { exact: true })
    .fill("Special menu");
  await categoriesDialog
    .getByRole("button", { name: "Add subcategory", exact: true })
    .click();
  await categoriesDialog
    .getByRole("button", { name: "Remove category Food", exact: true })
    .click();
  await categoriesDialog
    .getByLabel("Move to category")
    .selectOption({ label: "Seasonal" });
  await categoriesDialog
    .getByLabel("Move to subcategory")
    .selectOption({ label: "Special menu" });
  for (const viewport of [
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
  ]) {
    await counter.setViewportSize(viewport);
    assert.ok(
      await counter.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 2,
      ),
    );
    await categoriesDialog
      .getByRole("button", { name: "Confirm removal", exact: true })
      .scrollIntoViewIfNeeded();
    await counter.screenshot({
      path: `.tmp/category-removal-${isWebkit ? "webkit" : "chromium"}-${viewport.width}.png`,
    });
  }
  await categoriesDialog
    .getByRole("button", { name: "Confirm removal", exact: true })
    .click();
  await categoriesDialog
    .getByRole("button", { name: "Remove category Seasonal", exact: true })
    .waitFor();
  assert.equal(
    await categoriesDialog
      .getByRole("button", { name: "Remove category Food", exact: true })
      .count(),
    0,
  );
  await categoriesDialog
    .getByRole("button", { name: "Done", exact: true })
    .click();
  await counter.locator(".cart-item").filter({ hasText: foodName }).waitFor();
  await counter.getByRole("button", { name: "Clear", exact: true }).click();
  await observer.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });
    window.dispatchEvent(new Event("focus"));
  });
  await observer
    .locator(".tabs")
    .getByRole("button", { name: "Seasonal", exact: true })
    .waitFor();
  assert.equal(
    await observer
      .locator(".tabs")
      .getByRole("button", { name: "Food", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await observer.locator(".cart-item").filter({ hasText: foodName }).count(),
    1,
    "Category updates must not replace existing carts",
  );
  await observer.route("**/api/pos-catalog*", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ message: "Catalog temporarily unavailable" }),
    }),
  );
  await observer.evaluate(() => window.dispatchEvent(new Event("focus")));
  await observer
    .getByRole("alert")
    .filter({ hasText: "Catalog temporarily unavailable" })
    .waitFor();
  assert.equal(
    await observer.getByText("No products found", { exact: true }).count(),
    0,
  );
  await observer.unroute("**/api/pos-catalog*");
  await observer
    .getByRole("button", { name: "Retry products and categories", exact: true })
    .click();
  await observer.locator(".cart-item").filter({ hasText: foodName }).waitFor();
  await observer
    .locator(".product-card")
    .filter({ hasText: foodName })
    .waitFor();
  console.log(
    "PASS: owner category creation, subcategories, atomic product move, removal, tablet synchronization and cart preservation.",
  );
  await kitchen
    .getByRole("status")
    .filter({ hasText: /^Connected/ })
    .waitFor();
  assert.equal(await kitchen.evaluate(() => window.chimeNotes), 0);
  await kitchen
    .getByRole("button", { name: "Enable sound", exact: true })
    .click();
  assert.equal(await kitchen.evaluate(() => window.chimeNotes), 2);
  await counter.locator(".product-card").filter({ hasText: foodName }).click();
  await counter.locator(".product-card").filter({ hasText: "Coffee" }).click();
  await counter
    .locator(".cart-item")
    .filter({ hasText: foodName })
    .getByPlaceholder("Ex: less ice, no sugar, separate sauce...")
    .fill("No onions; sauce separate");
  counter.once("dialog", (dialog) => dialog.accept("Table 7"));
  await counter
    .getByRole("button", { name: "Send to Kitchen", exact: true })
    .click();
  await kitchen
    .getByRole("heading", { name: "Table 7", exact: true })
    .waitFor();
  assert.equal(await kitchen.evaluate(() => window.chimeNotes), 4);
  await kitchen
    .getByRole("button", { name: "Refresh tickets", exact: true })
    .click();
  assert.equal(
    await kitchen.getByText("1 × Coffee", { exact: true }).count(),
    0,
  );
  await kitchen
    .getByText("No onions; sauce separate", { exact: true })
    .waitFor();
  await counter
    .getByRole("button", { name: "Send kitchen updates", exact: true })
    .click();
  assert.equal(
    (await db.query("select count(*) as n from kitchen_tickets")).rows[0].n,
    1,
  );
  await counter.getByRole("button", { name: /Charge ₱250/ }).click();
  const payment = counter.getByRole("dialog", { name: "Payment", exact: true });
  assert.equal(
    await payment.getByRole("button", { name: /^(GCash|Foodpanda)$/ }).count(),
    0,
  );
  await payment.getByRole("button", { name: "Card", exact: true }).click();
  assert.ok(
    await payment
      .getByRole("button", {
        name: "Complete payment & send food",
        exact: true,
      })
      .isDisabled(),
  );
  await counter.evaluate(() => (window.denyCamera = true));
  await payment
    .getByRole("button", { name: "Open camera", exact: true })
    .click();
  await payment
    .getByRole("alert")
    .filter({ hasText: "Allow camera access" })
    .waitFor();
  await counter.evaluate(() => (window.denyCamera = false));
  await payment
    .getByRole("button", { name: "Open camera", exact: true })
    .click();
  await counter.waitForFunction(
    () => document.querySelector(".payment-proof video")?.videoWidth > 0,
  );
  await payment.getByLabel("Card camera selection").selectOption("front");
  await counter.waitForFunction(() => window.cameraRequests.at(-1) === "front");
  await payment.getByLabel("Card camera selection").selectOption("rear-wide");
  await counter.waitForFunction(
    () => window.cameraRequests.at(-1) === "rear-wide",
  );
  await payment
    .getByRole("button", { name: "Widest view", exact: true })
    .click();
  assert.equal(
    await counter.evaluate(() => window.zoomRequests.at(-1).advanced[0].zoom),
    1,
  );
  // The counter has never opened Kitchen. Camera sizing must be owned by POS.
  for (const viewport of [
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
  ]) {
    await counter.setViewportSize(viewport);
    const frame = await payment.locator("video").evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      height: el.getBoundingClientRect().height,
      fit: getComputedStyle(el).objectFit,
      container: el.closest(".modal-body").clientWidth,
    }));
    assert.equal(frame.fit, "contain");
    assert.ok(
      frame.height <= 340.5 && frame.width <= frame.container,
      JSON.stringify(frame),
    );
    assert.ok(
      await counter.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 2,
      ),
    );
    await payment
      .getByRole("button", { name: "Take photo", exact: true })
      .scrollIntoViewIfNeeded();
    await counter.screenshot({
      path: `.tmp/payment-camera-${isWebkit ? "webkit" : "chromium"}-${viewport.width}.png`,
    });
  }
  await payment
    .getByRole("button", { name: "Take photo", exact: true })
    .click();
  await payment
    .getByRole("button", { name: "Use this photo", exact: true })
    .click();
  await payment
    .getByText("Photo uploaded for this payment portion ✓", { exact: true })
    .waitFor();
  // A changed amount discards the previous proof. Both split portions require
  // new photos; a failed upload and a lost checkout response remain retryable.
  await payment
    .locator(".payment-split-row")
    .filter({ hasText: "Card" })
    .locator("input")
    .fill("100");
  await payment
    .getByRole("button", { name: "Bank Transfer", exact: true })
    .click();
  const confirm = payment.getByRole("button", {
    name: "Complete payment & send food",
    exact: true,
  });
  assert.ok(await confirm.isDisabled());
  for (const method of ["Card", "Bank Transfer"]) {
    const section = payment
      .locator(".payment-proof")
      .filter({ hasText: `${method} · payment photo required` });
    await section
      .getByRole("button", { name: "Open camera", exact: true })
      .click();
    await counter.waitForFunction(
      () => document.querySelector(".payment-proof video")?.videoWidth > 0,
    );
    await section
      .getByRole("button", { name: "Take photo", exact: true })
      .click();
    if (method === "Card") {
      await counter.route(
        "**/api/proofs",
        (route) =>
          route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ message: "Upload offline; retry." }),
          }),
        { times: 1 },
      );
      await section
        .getByRole("button", { name: "Use this photo", exact: true })
        .click();
      await section
        .getByRole("alert")
        .filter({ hasText: "Upload offline" })
        .waitFor();
      assert.ok(await confirm.isDisabled());
    }
    await section
      .getByRole("button", { name: "Use this photo", exact: true })
      .click();
    await section.getByRole("status").waitFor();
  }
  await counter.route(
    "**/api/checkout",
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await confirm.click();
  await counter.waitForFunction(
    () =>
      document.querySelector('[role="dialog"] .modal-footer button')
        ?.disabled === false,
  );
  assert.equal(
    (await db.query("select count(*) n from transactions")).rows[0].n,
    1,
  );
  await confirm.click();
  await payment.waitFor({ state: "hidden" });
  await counter.locator(".proof-thumbnail img").waitFor();
  await counter.waitForFunction(
    () => document.querySelector(".proof-thumbnail img")?.naturalWidth > 0,
  );
  assert.equal(
    await counter
      .getByRole("button", { name: "View Card photo", exact: true })
      .count(),
    1,
  );
  await counter
    .getByRole("button", { name: "Enlarge payment photo", exact: true })
    .click();
  await counter
    .getByRole("dialog", { name: "Bank Transfer payment photo", exact: true })
    .waitFor();
  await counter
    .getByRole("button", { name: "Close photo", exact: true })
    .click();
  assert.equal(
    (await db.query("select count(*) as n from transactions")).rows[0].n,
    1,
  );
  assert.equal(
    (await db.query("select count(*) as n from kitchen_tickets")).rows[0].n,
    1,
  );
  assert.equal(
    (
      await db.query(
        "select count(*) n from payment_proofs where status='attached'",
      )
    ).rows[0].n,
    2,
  );
  await kitchen.getByRole("checkbox").click();
  await kitchen.waitForFunction(
    () => document.querySelector(".kitchen-item input")?.checked,
  );
  await kitchen
    .getByRole("button", { name: "Complete ticket", exact: true })
    .click();
  await kitchen
    .getByText("No tickets in this view.", { exact: true })
    .waitFor();
  const staleTicket = (await db.query("select id from kitchen_tickets limit 1"))
    .rows[0];
  const conflict = await kitchen.evaluate(async (ticket) => {
    const response = await fetch("/api/kitchen/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ticketId: ticket.id,
        revision: -1,
        action: "complete",
      }),
    });
    return { status: response.status, body: await response.json() };
  }, staleTicket);
  assert.equal(conflict.status, 409);
  assert.match(conflict.body.message, /Ticket changed/);
  await kitchen
    .getByRole("button", { name: "Completed / cancelled", exact: true })
    .click();
  await kitchen
    .getByRole("heading", { name: "Table 7", exact: true })
    .waitFor();
  await mkdir(".tmp", { recursive: true });
  await kitchen.context().setOffline(true);
  await kitchen
    .getByRole("status")
    .filter({ hasText: "Disconnected" })
    .waitFor();
  assert.ok(
    await kitchen
      .getByRole("button", { name: "Reopen ticket", exact: true })
      .isDisabled(),
  );
  await kitchen.context().setOffline(false);
  await kitchen
    .getByRole("status")
    .filter({ hasText: /^Connected · live updates/ })
    .waitFor();
  assert.ok(
    await kitchen
      .getByRole("button", { name: "Reopen ticket", exact: true })
      .isEnabled(),
  );
  assert.equal(await kitchen.evaluate(() => window.chimeNotes), 4);
  await kitchen
    .getByRole("button", { name: "Mute sound", exact: true })
    .click();
  const business = await counter.evaluate(async () => {
    const response = await fetch("/api/data/rpc/report_business_v2", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_start_ms: 0,
        p_end_exclusive_ms: 9999999999999,
      }),
    });
    return { status: response.status, data: await response.json() };
  });
  assert.equal(business.status, 200, JSON.stringify(business.data));
  assert.equal(business.data.totals.salesCents, 25000);
  await kitchen.screenshot({
    path: ".tmp/kitchen-portrait.png",
    animations: "disabled",
  });
  await kitchen.setViewportSize({ width: 1180, height: 820 });
  await kitchen.screenshot({
    path: ".tmp/kitchen-landscape.png",
    animations: "disabled",
  });
  assert.ok(
    await kitchen
      .locator(".kitchen-surface")
      .evaluate((node) => node.getBoundingClientRect().right <= innerWidth + 2),
  );
  assert.deepEqual(errors, []);
  await counter
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await counter.locator(".product-card").filter({ hasText: foodName }).click();
  counter.once("dialog", (dialog) => dialog.accept("Table 8"));
  await counter
    .getByRole("button", { name: "Send to Kitchen", exact: true })
    .click();
  await kitchen
    .getByRole("button", { name: "Active tickets", exact: true })
    .click();
  await kitchen
    .getByRole("heading", { name: "Table 8", exact: true })
    .waitFor();
  counter.once("dialog", (dialog) =>
    dialog.accept("Customer left before payment"),
  );
  await counter
    .getByRole("button", { name: "Cancel order", exact: true })
    .click();
  await kitchen
    .getByRole("button", { name: "Acknowledge cancellation", exact: true })
    .click();
  await kitchen
    .getByText("No tickets in this view.", { exact: true })
    .waitFor();
  assert.equal(
    (await db.query("select count(*) n from transactions")).rows[0].n,
    1,
  );
  assert.equal(await kitchen.evaluate(() => window.chimeNotes), 4);
  await db.query(
    `insert into products(id,name,category,price,cost,"isAvailable") values(12,'Milk / Waste Full Cream','Drinks',0,10,true)`,
  );
  const cashier = await tablet("1357");
  let failCashierDate = true;
  await cashier.route("**/api/report-access", (route) =>
    failCashierDate
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            message: "Cashier business date temporarily unavailable.",
          }),
        })
      : route.continue(),
  );
  await cashier
    .locator(".product-card")
    .filter({ hasText: foodName })
    .waitFor();
  assert.equal(
    await cashier
      .locator(".product-card")
      .filter({ hasText: "Milk / Waste" })
      .count(),
    0,
  );
  async function navigate(page, name) {
    const menu = page.locator(".header .menu-toggle");
    if (await menu.isVisible()) await menu.click();
    await page.getByRole("link", { name, exact: true }).click();
  }
  await navigate(cashier, "Transaction");
  await cashier.getByText("Today only", { exact: true }).waitFor();
  await cashier
    .getByRole("heading", { name: "Report could not be verified" })
    .waitFor();
  await cashier
    .getByText("Cashier business date temporarily unavailable.", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await cashier.getByText("Cash sales today", { exact: true }).count(),
    0,
  );
  failCashierDate = false;
  let reportRequests = 0;
  cashier.on("request", (request) => {
    if (request.url().endsWith("/api/data/rpc/report_transactions_v2"))
      reportRequests++;
  });
  await cashier
    .getByRole("button", { name: "Refresh report", exact: true })
    .click();
  await cashier.getByText("Cash sales today", { exact: true }).waitFor();
  await cashier
    .getByRole("heading", { name: "Total sales today", exact: true })
    .locator("..")
    .getByText("₱250.00", { exact: true })
    .waitFor();
  await cashier.getByText("Grab today", { exact: true }).waitFor();
  await cashier.getByText("Bank Transfer today", { exact: true }).waitFor();
  await cashier.getByText("Cash sales − cash out", { exact: true }).waitFor();
  assert.equal(
    await cashier.getByText("Cash in today", { exact: true }).count(),
    0,
  );
  assert.equal(
    await cashier
      .getByText("Recorded drawer movement", { exact: true })
      .count(),
    0,
  );
  assert.equal(
    reportRequests,
    1,
    "Refreshing after date failure must fetch exactly one report for the verified day",
  );
  for (const viewport of [
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
  ]) {
    await cashier.setViewportSize(viewport);
    const summary = cashier.getByRole("region", {
      name: "Today's transaction summary",
    });
    assert.ok(
      (await summary.boundingBox()).y <
        (await cashier.getByLabel("Search receipts").boundingBox()).y,
      "Daily totals must appear before the receipt filters",
    );
    assert.ok(
      await cashier.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 2,
      ),
    );
    await cashier.screenshot({
      path: `.tmp/cashier-summary-${isWebkit ? "webkit" : "chromium"}-${viewport.width}.png`,
    });
  }
  await cashier.route(
    "**/api/data/rpc/report_transactions_v2",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route
        .fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ version: 2, totals: {} }),
        })
        .catch(() => {});
    },
  );
  const timeoutMessage = await cashier.evaluate(async () => {
    const { requestReport } = await import("/src/utils/reporting.js");
    try {
      await requestReport("report_transactions_v2", {}, undefined, 50);
      return "did not time out";
    } catch (error) {
      return error.message;
    }
  });
  assert.match(timeoutMessage, /taking too long/);
  await cashier.unroute("**/api/data/rpc/report_transactions_v2");
  assert.equal(
    await cashier.getByRole("button", { name: "30 Days", exact: true }).count(),
    0,
  );
  assert.equal(
    await cashier.getByText("Payment Totals", { exact: true }).count(),
    0,
  );
  await cashier
    .getByRole("button", { name: /^Details for / })
    .first()
    .click();
  assert.equal(
    await cashier
      .getByRole("heading", { name: "Payment photos", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await cashier.getByText("Historical line cost", { exact: true }).count(),
    0,
  );
  await cashier
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await navigate(cashier, "Cash Drawer");
  await cashier
    .getByText("Recorded drawer movement", { exact: true })
    .waitFor();
  assert.equal(
    await cashier
      .getByRole("button", { name: "Monthly Reports", exact: true })
      .count(),
    0,
  );
  await navigate(counter, "Products");
  await counter
    .getByRole("button", { name: "Manage categories", exact: true })
    .click();
  await counter
    .getByRole("dialog", { name: "Manage POS categories", exact: true })
    .getByRole("button", { name: "Done", exact: true })
    .click();
  await counter
    .getByRole("button", { name: "Add Product", exact: true })
    .click();
  const newProduct = counter.getByRole("dialog", {
    name: "Add Product",
    exact: true,
  });
  await newProduct
    .getByLabel("Product name", { exact: true })
    .fill("Seasonal dessert");
  await newProduct
    .getByLabel("Product category", { exact: true })
    .selectOption("Seasonal");
  await newProduct
    .getByLabel("Product subcategory", { exact: true })
    .selectOption("Special menu");
  await newProduct.getByLabel("Product price", { exact: true }).fill("90");
  await newProduct.getByLabel("Preparation routing").selectOption("none");
  await newProduct.getByRole("button", { name: "Save", exact: true }).click();
  await counter
    .getByRole("row")
    .filter({ hasText: "Seasonal dessert" })
    .waitFor();
  await counter
    .getByRole("row")
    .filter({ hasText: foodName })
    .getByTitle("Manage Recipe")
    .click();
  await counter
    .getByRole("dialog", { name: `Recipe: ${foodName}`, exact: true })
    .waitFor();
  await counter
    .getByRole("cell", { name: "Ingredient", exact: true })
    .waitFor();
  await counter.getByRole("cell", { name: "10 g", exact: true }).waitFor();
  await counter.getByRole("cell", { name: "Box", exact: true }).waitFor();
  for (const viewport of [
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
  ]) {
    await counter.setViewportSize(viewport);
    await cashier.setViewportSize(viewport);
    assert.ok(
      await cashier.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 2,
      ),
    );
    assert.ok(
      await counter
        .locator(".recipe-editor")
        .evaluate((node) => node.scrollWidth <= node.clientWidth + 2),
    );
    await counter.screenshot({
      path: `.tmp/recipe-${viewport.width}.png`,
      animations: "disabled",
    });
    await cashier.screenshot({
      path: `.tmp/cashier-cash-${viewport.width}.png`,
      animations: "disabled",
    });
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: two real API sessions, kitchen isolation, fresh camera requirement, private upload, atomic checkout, no duplicate food, and kitchen completion.",
  );
} catch (e) {
  await mkdir(".tmp", { recursive: true });
  for (const [index, page] of (browser?.contexts() || [])
    .flatMap((context) => context.pages())
    .entries())
    await page
      .screenshot({
        path: `.tmp/secure-failure-${index}.png`,
        animations: "disabled",
      })
      .catch(() => {});
  throw e;
} finally {
  await browser?.close();
  await server.close();
  await db.close();
}
