WITH july_orders AS (
  SELECT order_id,status FROM public.orders WHERE purchase_date>=DATE '2026-07-01' AND purchase_date<DATE '2026-08-01'
), items_by_order AS (
  SELECT i.order_id,SUM(i.price_vnd)::numeric AS items_vnd FROM public.order_items i JOIN july_orders o ON o.order_id=i.order_id GROUP BY i.order_id
), payments_by_order AS (
  SELECT p.order_id,SUM(p.value_vnd)::numeric AS payments_vnd FROM public.payments p JOIN july_orders o ON o.order_id=p.order_id GROUP BY p.order_id
)
SELECT o.order_id,o.status,COALESCE(i.items_vnd,0) AS items_vnd,
 CASE WHEN o.status='delivered' THEN COALESCE(i.items_vnd,0) WHEN o.status='returned' THEN -COALESCE(i.items_vnd,0) ELSE 0 END AS net_revenue_vnd,
 COALESCE(p.payments_vnd,0) AS payments_vnd
FROM july_orders o LEFT JOIN items_by_order i ON i.order_id=o.order_id LEFT JOIN payments_by_order p ON p.order_id=o.order_id ORDER BY o.order_id;
