import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createSecureDb, sql } from "./helpers/secureDb.js";

test("conflict repair preserves live function bodies, grants and records, and is repeatable", async () => {
  const db = await createSecureDb();
  try {
    await db.exec(await sql("20261123123552_secure_pos_kitchen.sql"));
    const definitions = () =>
      db.query(
        `select proname,pg_get_functiondef(oid) as definition,proacl::text,prosecdef,proconfig from pg_proc where pronamespace='public'::regnamespace and proname in ('app_dispatch_v1','app_ticket_action_v1','app_checkout_v1','app_save_bill_v1','app_link_bill_v1') order by proname`,
      );
    const before = (await definitions()).rows;
    assert.equal(before.length, 5);
    assert.ok(
      before.every((row) => row.definition.includes("errcode='40001'")),
    );
    const records = async () => ({
      products: (await db.query("select * from products order by id")).rows,
      receipts: (await db.query("select * from transactions order by id")).rows,
      stock: (await db.query("select * from ingredients order by id")).rows,
    });
    const original = await records();
    await db.exec(await sql("20261207133222_prevent_conflict_retry_loop.sql"));
    const after = (await definitions()).rows;
    assert.deepEqual(
      after,
      before.map((row) => ({
        ...row,
        definition: row.definition.replace(
          /errcode\s*=\s*'40001'/gi,
          "errcode='PT409'",
        ),
      })),
    );
    assert.deepEqual(await records(), original);
    await db.exec(await sql("20261207133222_prevent_conflict_retry_loop.sql"));
    assert.deepEqual((await definitions()).rows, after);
    assert.deepEqual(await records(), original);
  } finally {
    await db.close();
  }
});

test("stale kitchen and order revisions return PT409 once, leaving current records intact", async () => {
  const db = await createSecureDb();
  const call = async (name, args) =>
    (
      await db.query(
        `select public.${name}(${args.map((_, index) => "$" + (index + 1)).join(",")}) as result`,
        args,
      )
    ).rows[0].result;
  try {
    const orderId = randomUUID(),
      lineId = randomUUID(),
      payload = {
        label: "Repair test",
        orderType: "Dine In",
        items: [
          {
            productId: 10,
            lineId,
            name: "Food",
            price: 150,
            cost: 60,
            quantity: 1,
            reportingType: "sale",
          },
        ],
      };
    await call("app_dispatch_v1", [1, orderId, 0, payload, randomUUID()]);
    const ticket = (await call("app_kitchen_feed_v1", [3, null])).tickets[0];
    await assert.rejects(
      call("app_ticket_action_v1", [3, ticket.id, 999, "toggle", lineId]),
      (error) => error.code === "PT409" && /Ticket changed/.test(error.message),
    );
    assert.deepEqual(
      (await call("app_kitchen_feed_v1", [3, null])).tickets[0],
      ticket,
    );
    await assert.rejects(
      call("app_dispatch_v1", [1, orderId, 0, payload, randomUUID()]),
      (error) => error.code === "PT409",
    );
    const updated = await call("app_ticket_action_v1", [
      3,
      ticket.id,
      ticket.revision,
      "toggle",
      lineId,
    ]);
    assert.equal(updated.items[0].done, true);
  } finally {
    await db.close();
  }
});
