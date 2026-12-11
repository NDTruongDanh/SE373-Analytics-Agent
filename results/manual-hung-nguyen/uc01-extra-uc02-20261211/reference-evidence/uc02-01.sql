SELECT COALESCE(SUM(CASE WHEN o.status='delivered' THEN i.price_vnd WHEN o.status='returned' THEN -i.price_vnd ELSE 0 END),0)::numeric AS net_revenue_vnd
FROM public.orders o JOIN public.order_items i ON i.order_id=o.order_id
WHERE o.purchase_date>=DATE '2026-08-01' AND o.purchase_date<DATE '2026-09-01' AND o.status IN ('delivered','returned');
