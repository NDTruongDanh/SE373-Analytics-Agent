SELECT c.province, SUM(CASE WHEN o.status = 'delivered' THEN i.price_vnd WHEN o.status = 'returned' THEN -i.price_vnd ELSE 0 END)::numeric AS net_revenue_vnd
FROM public.orders o JOIN public.customers c ON c.customer_id=o.customer_id JOIN public.order_items i ON i.order_id=o.order_id
WHERE o.purchase_date >= DATE '2026-07-01' AND o.purchase_date < DATE '2026-10-01' AND o.status IN ('delivered','returned')
GROUP BY c.province ORDER BY net_revenue_vnd DESC, c.province LIMIT 5;
