# POS categories: one database setup step

The owner controls are prepared on the `owner-pos-categories` branch. Apply the database change before activating that build.

1. Open [the category SQL file](https://github.com/mrstorres-pixel/92Parameters/blob/owner-pos-categories/supabase/migrations/20261216122741_owner_pos_categories.sql) and copy its **entire contents**.
2. Open [the café SQL Editor](https://supabase.com/dashboard/project/glbrfvqdtwvwzxbumeac/sql/new), paste the SQL, and click **Run**.
3. Send the result back in chat. The expected result is a row labeled **POS categories ready**, with category/product counts and the three readiness checks set to **true**. If an error appears, send its wording so it can be addressed before activation.

No environment variables or API keys need changing. Existing categories and any additional labels used by products are imported automatically. The migration is transactional and can be rerun without restoring removed categories. It also preserves the installed kitchen conflict repair.

An optional [read-only verification query](https://github.com/mrstorres-pixel/92Parameters/blob/owner-pos-categories/supabase/operations/verify_pos_categories.sql) returns category/product counts and readiness checks; the boolean checks should all be `true`.

## Once the prepared build is activated

Finish any current sale, then refresh each counter tablet.

As the owner, open **Point of Sale → Manage categories**, or **Products → Manage categories**. Add a main category, or choose a parent to add a subcategory. To remove an occupied group, select where its products should move and confirm. Removing a main category also removes its subcategories; products and past receipts are kept.

New groups appear on other visible POS tablets within 30 seconds, or when the page regains focus. Current carts are retained. Cashiers and managers can use the groups; only the owner can manage them.

If a move says a product needs reporting review, open that product's existing **Reporting** action first. This prevents a menu reorganization from changing packaging or other financial treatment. For new products in custom categories, choose **Kitchen** or **No kitchen ticket** explicitly.
