import test from "node:test";
import assert from "node:assert/strict";
import {
  createReportingDb,
  seedRows,
  business,
} from "./helpers/reportingDb.js";
import { cashierReport } from "../server/cashierPolicy.js";

test("cashier summaries reconcile full-day split portions and subtract withdrawals without manual cash in", async () => {
  const db = await createReportingDb();
  try {
    const item = {
      name: "Coffee",
      category: "Drinks",
      quantity: 1,
      price: 100,
      cost: 40,
      reportingType: "sale",
    };
    await seedRows(db, "transactions", [
      {
        id: 1,
        receiptNo: "SPLIT",
        datetime: 100,
        status: "completed",
        total: 100,
        items: [item],
        paymentMethod: "Cash + Grab + Bank Transfer + Card",
        paymentLines: [
          { method: "Cash", amount: 20 },
          { method: "Grab", amount: 30 },
          { method: "Bank Transfer", amount: 40 },
          { method: "Card", amount: 10 },
        ],
      },
      {
        id: 2,
        receiptNo: "CASH",
        datetime: 101,
        status: "completed",
        total: 100,
        items: [item],
        paymentMethod: "Cash",
      },
      {
        id: 3,
        receiptNo: "VOID",
        datetime: 102,
        status: "void",
        total: 100,
        items: [item],
        paymentMethod: "Grab",
      },
      {
        id: 4,
        receiptNo: "BEFORE",
        datetime: 99,
        status: "completed",
        total: 100,
        items: [item],
        paymentMethod: "Bank Transfer",
      },
      {
        id: 5,
        receiptNo: "AFTER",
        datetime: 200,
        status: "completed",
        total: 100,
        items: [item],
        paymentMethod: "Cash",
      },
    ]);
    await seedRows(db, "cash_drawer", [
      { id: 1, datetime: 100, type: "in", amount: 500 },
      { id: 2, datetime: 110, type: "out", amount: 150 },
    ]);
    const snapshot = await business(db, 100, 200);
    const all = cashierReport(snapshot, { p_limit: 0 });
    assert.equal(all.totals.salesCents, 20000);
    assert.equal(all.totals.salesReady, true);
    assert.equal(all.totals.cashSalesCents, 12000);
    assert.equal(all.totals.grabSalesCents, 3000);
    assert.equal(all.totals.bankTransferSalesCents, 4000);
    assert.equal(all.totals.cashSalesCents - all.totals.cashOutCents, -3000);
    assert.equal(all.totals.cashInCents, 50000);
    assert.ok(all.totals.paymentsReady);
    assert.equal(
      all.paymentBreakdown.reduce((n, p) => n + p.amountCents, 0),
      20000,
    );
    const bank = cashierReport(snapshot, {
      p_search: "SPLIT",
      p_payment: "Bank Transfer",
      p_limit: 1,
    });
    assert.equal(bank.matchingCount, 1);
    assert.equal(bank.selectedPaymentCents, 4000);
    assert.equal(bank.transactions[0].report.totalCents, 10000);
    assert.deepEqual(bank.totals, all.totals);
    assert.deepEqual(bank.paymentBreakdown, all.paymentBreakdown);
    assert.equal(bank.transactions[0].items[0].cost, undefined);
    assert.equal(bank.totals.cogsCents, undefined);
    snapshot.transactions
      .find((tx) => tx.status === "completed")
      .report.issues.push({
        code: "payment_mismatch",
        itemIndex: -1,
      });
    assert.equal(cashierReport(snapshot).totals.paymentsReady, false);
  } finally {
    await db.close();
  }
});
