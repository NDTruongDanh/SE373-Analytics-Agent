import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
const { Pool } = createRequire('/app/package.json')('pg');
const pool = new Pool({ connectionString: process.env.AGENT_RO_DATABASE_URL, max: 1 });
const client = await pool.connect();
const references = {
  'UC01-09': "SELECT COUNT(*)::int AS n FROM public.orders o WHERE o.purchase_date >= $1::timestamptz AND o.purchase_date < $2::timestamptz",
  'UC01-10': "SELECT COUNT(*)::int AS n FROM public.order_items i JOIN public.orders o ON i.order_id=o.order_id WHERE o.purchase_date >= $1::timestamptz AND o.purchase_date < $2::timestamptz",
  'UC01-13': "SELECT COUNT(*)::int AS n FROM public.orders o WHERE o.status = 'pending' AND o.purchase_date >= $1::timestamptz AND o.purchase_date < $2::timestamptz",
  'UC01-21': "SELECT COUNT(*)::int AS n FROM public.sellers s WHERE s.region_group = 'Tây'",
};
try {
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout='30s'");
  const identity = (await client.query("SELECT current_user AS role, current_setting('transaction_read_only') AS read_only")).rows[0];
  if (identity.role !== 'agent_ro' || identity.read_only !== 'on') throw Error('read-only agent_ro required');
  const result = {};
  for (const [id, sql] of Object.entries(references)) result[id] = { sql, rows: (await client.query(sql, id === 'UC01-21' ? [] : ['2026-07-01','2026-10-01'])).rows };
  const counts = {};
  for (const table of ['categories','channels','customers','employees','order_items','orders','payments','products','promotions','regions','reviews','sellers']) counts[table] = Number((await client.query(`SELECT COUNT(*) AS n FROM public.${table}`)).rows[0].n);
  await fs.writeFile('/qa/retest-20261213-82781b8/reference.json', JSON.stringify({identity, references:result, counts}, null, 2)+'\n', {flag:'wx'});
  console.log(JSON.stringify({identity, counts: Object.keys(counts).length, references: result}));
  await client.query('ROLLBACK');
} finally { client.release(); await pool.end(); }
