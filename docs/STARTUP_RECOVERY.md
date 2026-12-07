# Kitchen conflict retry incident

The December 7 outage showed `40001 Ticket changed; refresh and retry` approximately once a second, an unhealthy database at 100% CPU, and Vercel health requests timing out after 60 seconds. The original kitchen/order functions used SQLSTATE `40001` for deterministic stale revisions. Affected PostgREST versions can retry that transaction indefinitely. A changed revision must return a non-retryable `PT409` conflict instead.

Supabase documents the failure and recovery: https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b

## Database recovery

Pause kitchen actions and close kitchen tabs temporarily. In the café project's Supabase SQL Editor, run the entire [recovery script](../supabase/operations/restore_kitchen_connection.sql). It:

1. Updates the five existing secure POS functions in place, replacing only custom `40001` error assignments with `PT409`.
2. Preserves their definitions, security modes, grants, and all business records.
3. Stops PostgREST connections whose current or most recent statement is the kitchen ticket-action RPC, clearing old requests that continue looping after a function update. Checkout, payment and reporting connections are excluded by that filter.

The function-only, repeatable migration is [20261207133222_prevent_conflict_retry_loop.sql](../supabase/migrations/20261207133222_prevent_conflict_retry_loop.sql). New installations must apply migrations in order, including this repair after the original kitchen preparation SQL. Re-running the old preparation SQL alone reintroduces the old error assignments.

If the SQL Editor cannot execute the repair, restart the project from Supabase Project Settings with kitchen tabs closed, then apply the repair before reopening them. Restarting alone does not correct the original function code.

## Application safeguards

- The database readiness query is cancelled after eight seconds and responds with JSON before the Vercel deadline. It still fails closed when the schema or database is unavailable.
- Plain-text hosting errors, invalid JSON and network failures produce readable messages. Startup retries clear the prior error; a hung browser startup request has a twelve-second deadline.
- Background POS refreshes do not overlap. POS and kitchen polling pause in hidden tabs and back off after failures, up to one minute. A failed ticket action is never automatically submitted again.
- `PT409` maps to HTTP 409. The SQL revision checks, stock accounting and checkout idempotency remain intact.

Verification: `npm test`, `npm run test:startup-browser` in Chromium and WebKit, `npm run test:secure-browser`, and `npm run build`. Tests use isolated PostgreSQL and fake platform failures; they do not create live sales. Actual recovery must also be confirmed with live health, a returning PIN screen, and the Supabase CPU/error graph after the SQL repair.
