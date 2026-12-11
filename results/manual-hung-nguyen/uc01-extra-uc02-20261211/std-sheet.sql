SELECT c.province, SUM(i.price_vnd)::numeric AS revenue_vnd
FROM public.orders o JOIN public.customers c ON c.customer_id=o.customer_id JOIN public.order_items i ON i.order_id=o.order_id
WHERE o.purchase_date >= DATE '2026-07-01' AND o.purchase_date < DATE '2026-10-01' AND o.status='delivered'
GROUP BY c.province ORDER BY revenue_vnd DESC, c.province LIMIT 5;
