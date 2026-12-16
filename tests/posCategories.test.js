import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { createSecureDb, sql } from "./helpers/secureDb.js";
import { fixtureAdmin } from "./helpers/fixtureAdmin.js";
import { createHandler } from "../server/backend.js";
import { business } from "./helpers/reportingDb.js";
const migration = "20261216122741_owner_pos_categories.sql";

test("category migration preserves checkout repairs, privacy, historical reports, and atomic category moves beyond page limits", async () => {
  const db = await createSecureDb();
  try {
    // Genuine legacy products with name-derived semantics, not reviewed types.
    await db.exec(`update products set "reportingType"=null,"prepStation"=null where id=10;
      insert into products(id,name,category,"subCategory",price,cost) values(12,'Box','Takeout Box','Takeout Box',5,2);
      insert into products(id,name,category,price,cost,"prepStation") values(13,'Kitchen packing','Takeout Box',5,2,'kitchen');
      insert into transactions(id,"receiptNo",datetime,status,total,items,"paymentMethod") values(1,'LEGACY',1,'completed',155,'[{"productId":10,"name":"Food","category":"Food","quantity":1,"price":150,"cost":60},{"productId":12,"name":"Box","category":"Takeout Box","quantity":1,"price":5,"cost":2}]','Cash');`);
    const before = await business(db);
    await db.exec(await sql(migration));
    const catalog = async () =>
      (await db.query("select app_pos_catalog_v1() r")).rows[0].r;
    const add = async (name, parent = null, revision = null) =>
      (
        await db.query("select app_pos_category_add_v1(1,$1,$2,$3) r", [
          name,
          parent,
          revision ?? (await catalog()).revision,
        ])
      ).rows[0].r;
    const remove = async (
      id,
      destination = null,
      sub = null,
      revision = null,
    ) =>
      (
        await db.query("select app_pos_category_remove_v1(1,$1,$2,$3,$4) r", [
          id,
          revision ?? (await catalog()).revision,
          destination,
          sub,
        ])
      ).rows[0].r;
    let c = await catalog();
    assert.equal(c.categories.length, 17);
    assert.equal(
      (
        await db.query(
          "select count(*) n from pg_class where relname in ('pos_categories','pos_catalog_state') and relrowsecurity",
        )
      ).rows[0].n,
      2,
    );
    assert.equal(
      (
        await db.query(
          "select count(*) n from pg_proc where pronamespace='public'::regnamespace and proname like 'app_pos_%' and prosecdef",
        )
      ).rows[0].n,
      0,
    );
    await db.exec(await sql(migration));
    assert.deepEqual(
      await catalog(),
      c,
      "Migration rerun must preserve the catalog and revisions",
    );
    for (const role of ["anon", "authenticated"]) {
      const privileges = await db.query(
        `select has_table_privilege($1,'pos_categories','SELECT') allowed,has_function_privilege($1,'app_pos_catalog_v1(bigint)','EXECUTE') executable`,
        [role],
      );
      assert.equal(privileges.rows[0].allowed, false);
      assert.equal(privileges.rows[0].executable, false);
    }
    await assert.rejects(
      db.query("select app_pos_category_add_v1(2,$1,null,$2)", [
        "Bad",
        c.revision,
      ]),
      /Owner/,
    );
    for (const name of ["", "  ", "All", "a".repeat(61), "drinks"])
      await assert.rejects(add(name), /name|reserved|exists/i);
    c = await add(" Breakfast ");
    const breakfast = c.categories.find((x) => x.name === "Breakfast");
    c = await add("Hot meals", breakfast.id);
    const hot = c.categories.find((x) => x.name === "Hot meals");
    await assert.rejects(add("Child of child", hot.id), /main category/);
    const stale = c.revision;
    c = await add("Temporary");
    await assert.rejects(
      remove(breakfast.id, null, null, stale),
      (error) => error.code === "PT409",
    );
    const food = c.categories.find((x) => x.name === "Food");
    await assert.rejects(remove(food.id), /destination/);
    await db.exec(
      `insert into products(id,name,category,"subCategory",price,cost) select n,'Meal '||n,'Food','Pasta',150,60 from generate_series(100,1204) n;`,
    );
    c = await remove(food.id, breakfast.id, hot.id);
    assert.equal(c.products.length, 1109);
    assert.equal(
      c.categories.find((x) => x.id === breakfast.id).productCount,
      1106,
    );
    assert.ok(!c.categories.some((x) => x.name === "Food"));
    const moved = c.products.find((x) => x.id === 10);
    assert.equal(moved.category, "Breakfast");
    assert.equal(moved.subCategory, "Hot meals");
    assert.equal(moved.prepStation, "kitchen");
    assert.equal(moved.reportingType, null);
    assert.equal(moved.checkoutReportingType, "sale");
    const after = await business(db);
    delete before.generatedAt;
    delete after.generatedAt;
    assert.deepEqual(
      after,
      before,
      "Category moves must not change historical normalization, costs, totals or review status",
    );
    await assert.rejects(
      db.exec(`update products set category='Food' where id=10`),
      (error) => error.code === "PT409",
    );
    const box = c.categories.find(
      (x) => x.name === "Takeout Box" && x.parent_id === null,
    );
    c = await remove(box.id, breakfast.id);
    assert.equal(
      c.products.find((x) => x.id === 12).checkoutReportingType,
      "packaging",
    );
    assert.equal(c.products.find((x) => x.id === 12).prepStation, "none");
    assert.equal(c.products.find((x) => x.id === 13).prepStation, "kitchen");
    const sent = (
      await db.query("select app_dispatch_v1(1,$1,0,$2::jsonb,$3) r", [
        randomUUID(),
        JSON.stringify({
          label: "Category routing check",
          items: [
            { lineId: "meal", productId: 10, quantity: 1, price: 150 },
            { lineId: "box", productId: 13, quantity: 1, price: 5 },
          ],
        }),
        randomUUID(),
      ])
    ).rows[0].r;
    assert.equal(
      sent.sent_items.length,
      1,
      "Moving packaging into a food group must never add a kitchen preparation ticket",
    );
    assert.equal(sent.sent_items[0].productId, 10);
    const selected = await db.query("select app_pos_catalog_v1($1) r", [
      c.revision,
    ]);
    assert.deepEqual(selected.rows[0].r, {
      revision: c.revision,
      unchanged: true,
    });
    await db.exec(
      `insert into products(id,name,category,price,cost) values(5000,'Unreviewed','Drinks',10,1);update products set "reportingType"=null,category='Drinks' where id=5000;`,
    );
    // Unknown historical classification must be resolved before moving.
    await db.exec(
      `alter table products disable trigger pos_product_category;update products set category='Breakfast',"checkoutReportingType"=null where id=5000;alter table products enable trigger pos_product_category;`,
    );
    const rollback = await catalog();
    await assert.rejects(
      remove(
        breakfast.id,
        rollback.categories.find((x) => x.name === "Drinks").id,
      ),
      /Review product reporting/,
    );
    assert.deepEqual(
      await catalog(),
      rollback,
      "A failed multi-product move must roll back routing, categories, archives and revision",
    );
    const definition = (
      await db.query(
        `select pg_get_functiondef('app_checkout_v1(bigint,jsonb,text)'::regprocedure) d`,
      )
    ).rows[0].d;
    assert.ok(definition.includes('product."checkoutReportingType"'));
    assert.ok(!definition.includes("errcode='40001'"));
    assert.equal(
      (
        await db.query(
          "select count(*) n from audit_log where action='POS_CATEGORY_REMOVE'",
        )
      ).rows[0].n,
      2,
    );
    await db.exec(await sql(migration));
    assert.ok(
      !(await catalog()).categories.some((x) => x.name === "Food"),
      "Reruns must never restore removed groups",
    );
    c = await catalog();
    await remove(c.categories.find((x) => x.name === "Temporary").id);
    c = await catalog();
    await remove(
      c.categories.find((x) => x.name === "Drinks").id,
      breakfast.id,
    );
    await assert.rejects(remove(breakfast.id), /at least one/);
  } finally {
    await db.close();
  }
});

test("catalog APIs authenticate reads, redact cashier costs, enforce owner writes and return refreshable conflicts", async () => {
  const db = await createSecureDb();
  process.env.SUPABASE_URL = "https://fixture.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture";
  const fixture = fixtureAdmin(db),
    handler = createHandler({
      adminFactory: () => fixture.admin,
      secret: () => "test-pepper",
      fetcher: fixture.fetcher,
    });
  async function request(path, { method = "GET", body, cookie } = {}) {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.url = "/api/" + path;
    req.method = method;
    req.headers = {
      host: "cafe.test",
      origin: "https://cafe.test",
      cookie,
      "x-device-id": "catalog-test",
    };
    const headers = {};
    let result;
    await handler(req, {
      setHeader: (k, v) => (headers[k.toLowerCase()] = v),
      set statusCode(v) {
        this.status = v;
      },
      get statusCode() {
        return this.status;
      },
      end(value) {
        result = {
          status: this.status,
          headers,
          data: value ? JSON.parse(value) : null,
        };
      },
    });
    return result;
  }
  try {
    const owner = (
      await request("session", { method: "POST", body: { pin: "2468" } })
    ).headers["set-cookie"];
    const cashier = (
      await request("session", { method: "POST", body: { pin: "1357" } })
    ).headers["set-cookie"];
    assert.equal((await request("pos-catalog")).status, 401);
    const missing = await request("pos-catalog", { cookie: owner });
    assert.equal(missing.status, 503);
    assert.match(missing.data.message, /setup/);
    await db.exec(await sql(migration));
    const loaded = await request("pos-catalog", { cookie: cashier });
    assert.equal(loaded.status, 200);
    assert.equal(loaded.data.products[0].cost, undefined);
    assert.equal(
      (await request("pos-catalog", { cookie: owner })).data.products[0].cost,
      60,
    );
    assert.equal(
      (
        await request("pos-categories", {
          method: "POST",
          cookie: cashier,
          body: {
            name: "Forbidden",
            revision: loaded.data.revision,
            p_actor: 1,
          },
        })
      ).status,
      403,
    );
    const added = await request("pos-categories", {
      method: "POST",
      cookie: owner,
      body: { name: "Seasonal", revision: loaded.data.revision, p_actor: 2 },
    });
    assert.equal(added.status, 200, JSON.stringify(added.data));
    const id = added.data.categories.find((x) => x.name === "Seasonal").id;
    assert.equal(
      (
        await request(`pos-categories/${id}/remove`, {
          method: "POST",
          cookie: owner,
          body: { revision: loaded.data.revision },
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await request(`pos-categories/${id}/remove`, {
          method: "POST",
          cookie: owner,
          body: { revision: added.data.revision },
        })
      ).status,
      200,
    );
    const revision = (await request("pos-catalog", { cookie: owner })).data
      .revision;
    const concurrent = await Promise.all(
      ["First tablet", "Second tablet"].map((name) =>
        request("pos-categories", {
          method: "POST",
          cookie: owner,
          body: { name, revision },
        }),
      ),
    );
    assert.deepEqual(
      concurrent.map((x) => x.status).sort(),
      [200, 409],
      "Only one competing owner edit may commit for a catalog revision",
    );
  } finally {
    await db.close();
  }
});
