WITH monthly AS (
  SELECT p.category_id, date_trunc('month',o.purchase_date)::date AS month,
    SUM(CASE WHEN o.status='delivered' THEN i.price_vnd WHEN o.status='returned' THEN -i.price_vnd ELSE 0 END)::numeric AS revenue
  FROM public.orders o JOIN public.order_items i ON i.order_id=o.order_id JOIN public.products p ON p.product_id=i.product_id
  WHERE o.purchase_date >= DATE '2026-06-01' AND o.purchase_date < DATE '2026-10-01' AND o.status IN ('delivered','returned')
  GROUP BY p.category_id,date_trunc('month',o.purchase_date)::date
), top_categories AS (
  SELECT category_id, SUM(revenue) AS q3_revenue FROM monthly WHERE month>=DATE '2026-07-01'
  GROUP BY category_id ORDER BY q3_revenue DESC,category_id LIMIT 3
), calendar AS (
  SELECT generate_series(DATE '2026-06-01',DATE '2026-09-01',INTERVAL '1 month')::date AS month
), series AS (
  SELECT t.category_id,cal.month,COALESCE(m.revenue,0) AS revenue
  FROM top_categories t CROSS JOIN calendar cal LEFT JOIN monthly m ON m.category_id=t.category_id AND m.month=cal.month
), with_previous AS (
  SELECT s.*,LAG(revenue) OVER (PARTITION BY category_id ORDER BY month) AS previous_revenue FROM series s
)
SELECT c.name_vi AS category, w.month, w.revenue AS net_revenue_vnd,w.previous_revenue AS previous_revenue_vnd,
  ROUND(100*(w.revenue-w.previous_revenue)/NULLIF(w.previous_revenue,0),6) AS mom_pct
FROM with_previous w JOIN public.categories c ON c.category_id=w.category_id
WHERE w.month>=DATE '2026-07-01' ORDER BY c.name_vi,w.month;
