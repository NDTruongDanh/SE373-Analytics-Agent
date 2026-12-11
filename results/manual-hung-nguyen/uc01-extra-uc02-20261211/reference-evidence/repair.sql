SELECT COUNT(*)::bigint AS order_count FROM public.orders WHERE purchase_date>=DATE '2026-09-01' AND purchase_date<DATE '2026-10-01';
