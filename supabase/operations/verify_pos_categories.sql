-- Read-only check after running the entire owner_pos_categories migration.
select jsonb_array_length(catalog->'categories') as active_categories,
       jsonb_array_length(catalog->'products') as products,
       (catalog->>'revision')::bigint as catalog_revision,
       not exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname like 'app_pos_%' and prosecdef) as invoker_functions,
       not has_function_privilege('anon','public.app_pos_catalog_v1(bigint)','EXECUTE') as public_access_blocked,
       position('product."checkoutReportingType"' in pg_get_functiondef('public.app_checkout_v1(bigint,jsonb,text)'::regprocedure))>0 as checkout_ready,
       position('p."checkoutReportingType"' in pg_get_functiondef('public.app_dispatch_v1(bigint,uuid,integer,jsonb,uuid)'::regprocedure))>0 as kitchen_ready
from (select public.app_pos_catalog_v1() as catalog) snapshot;
