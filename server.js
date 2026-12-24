const express = require('express'), fs = require('fs'), bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken');
const { Pool } = require('pg'), { createClient } = require('redis');
const env = process.env;
if (!env.JWT_SECRET) throw Error('JWT_SECRET is required');
const pool = new Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 10000 });
const q = async (s, a, db = pool) => (await db.query(s, a)).rows;
// Redis is optional: the app still works without it
const redis = env.REDIS_URL && createClient({ url: env.REDIS_URL, disableOfflineQueue: true });
if (redis) { redis.on('error', e => console.error(e.message)); redis.connect().catch(console.error); }
const cache = redis ? { get: () => redis.get('dash').catch(() => null), set: v => redis.set('dash', v, { EX: 30 }).catch(() => {}), del: () => redis.del('dash').catch(() => {}) }
  : { get: async () => null, set: async () => {}, del: async () => {} };

const app = express();
app.use(express.json(), express.static('public'));
const fail = (status, m) => { throw Object.assign(Error(m), { status }); };
const h = f => (req, res, next) => f(req, res).then(d => d !== undefined && res.json(d)).catch(next);
const rank = { staff: 1, manager: 2, admin: 3 };
const allow = min => (req, res, next) => rank[req.user.role] >= rank[min] ? next() : res.status(403).json({ error: 'Your role cannot do this' });

app.post('/api/login', h(async ({ body }) => {
  const [u] = await q('SELECT * FROM users WHERE email=$1', [String(body.email).toLowerCase()]);
  if (!u || !(await bcrypt.compare(String(body.password), u.hash))) fail(401, 'Wrong email or password');
  return { token: jwt.sign({ id: u.id }, env.JWT_SECRET, { expiresIn: '8h' }), role: u.role };
}));
app.use('/api', async (req, res, next) => {
  try {
    const { id } = jwt.verify((req.headers.authorization || '').slice(7), env.JWT_SECRET);
    [req.user] = await q('SELECT id,role FROM users WHERE id=$1', [id]);
    if (!req.user) throw Error();
    next();
  } catch { res.status(401).json({ error: 'Sign in again' }); }
});

const tables = { categories: ['name'], suppliers: ['name', 'email'], warehouses: ['name'],
  products: ['sku', 'name', 'category_id', 'supplier_id', 'price', 'reorder_level'] };
for (const [t, cols] of Object.entries(tables)) {
  app.get(`/api/${t}`, h(() => q(`SELECT * FROM ${t} ORDER BY id`)));
  app.post(`/api/${t}`, allow('manager'), h(async r => {
    const used = cols.filter(c => r.body[c] !== undefined && r.body[c] !== '');
    if (!used.length) fail(400, 'Nothing to save');
    const [row] = await q(`INSERT INTO ${t}(${used}) VALUES(${used.map((_, i) => '$' + (i + 1))}) RETURNING *`, used.map(c => r.body[c]));
    await cache.del(); return row;
  }));
}
app.post('/api/users', allow('admin'), h(async ({ body: b }) => {
  if (String(b.password).length < 8) fail(400, 'Password needs 8+ characters');
  await q('INSERT INTO users(email,hash,role) VALUES($1,$2,$3)', [String(b.email).toLowerCase(), await bcrypt.hash(String(b.password), 12), b.role]);
  return { ok: true };
}));

async function tx(work) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const out = await work(c); await c.query('COMMIT'); await cache.del(); return out; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
async function move(c, product, warehouse, change, reason, user) {
  await c.query('INSERT INTO stock(product_id,warehouse_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [product, warehouse]);
  await c.query('UPDATE stock SET qty=qty+$3 WHERE product_id=$1 AND warehouse_id=$2', [product, warehouse, change]);
  await c.query('INSERT INTO movements(product_id,warehouse_id,change,reason,user_id) VALUES($1,$2,$3,$4,$5)', [product, warehouse, change, reason, user]);
}
app.post('/api/orders', h(async ({ body: b }) => {
  const [o] = await q(`INSERT INTO orders(type,product_id,warehouse_id,qty,total)
    SELECT $1,id,$3,$4::int,price*$4::int FROM products WHERE id=$2 RETURNING *`, [b.type, b.product_id, b.warehouse_id, b.qty]);
  return o || fail(404, 'No such product');
}));
const next = { pending: ['approved', 'cancelled'], approved: ['completed', 'cancelled'] };
app.patch('/api/orders/:id', allow('manager'), h(async r => tx(async c => {
  const [o] = await q('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [r.params.id], c);
  if (!o || !next[o.status]?.includes(r.body.status)) fail(400, 'That status change is not allowed');
  await c.query('UPDATE orders SET status=$1 WHERE id=$2', [r.body.status, o.id]);
  if (r.body.status === 'completed')
    await move(c, o.product_id, o.warehouse_id, o.type === 'sale' ? -o.qty : o.qty, `${o.type} order #${o.id}`, r.user.id);
  return { ok: true };
})));
app.post('/api/transfer', allow('manager'), h(async r => tx(async c => {
  const { product_id: p, from, to } = r.body, n = Number(r.body.qty);
  if (!Number.isInteger(n) || n < 1 || from === to) fail(400, 'Check quantity and warehouses');
  await move(c, p, from, -n, 'transfer out', r.user.id);
  await move(c, p, to, n, 'transfer in', r.user.id);
  return { ok: true };
})));

const reports = {
  orders: `SELECT o.id,o.type,p.name AS product,w.name AS warehouse,o.qty,o.total,o.status FROM orders o
    JOIN products p ON p.id=product_id JOIN warehouses w ON w.id=warehouse_id ORDER BY o.id DESC LIMIT 500`,
  inventory: `SELECT p.sku,p.name AS product,w.name AS warehouse,s.qty FROM stock s
    JOIN products p ON p.id=product_id JOIN warehouses w ON w.id=warehouse_id ORDER BY 1,3`,
  movements: `SELECT to_char(m.created,'YYYY-MM-DD HH24:MI') AS time,p.name AS product,w.name AS warehouse,m.change,m.reason
    FROM movements m JOIN products p ON p.id=product_id JOIN warehouses w ON w.id=warehouse_id ORDER BY m.id DESC LIMIT 500`,
  alerts: `SELECT p.sku,p.name AS product,COALESCE(SUM(s.qty),0)::int AS on_hand,p.reorder_level FROM products p
    LEFT JOIN stock s ON s.product_id=p.id GROUP BY p.id HAVING COALESCE(SUM(s.qty),0)<=p.reorder_level ORDER BY 3`
};
app.get('/api/reports/:name', h(async (r, res) => {
  if (!Object.hasOwn(reports, r.params.name)) fail(404, 'No report');
  const rows = await q(reports[r.params.name]);
  if (!r.query.csv) return rows;
  const cell = v => '"' + String(v ?? '').replace(/^([=+@]|-(?!\d))/, "'$1").replace(/"/g, '""') + '"';
  res.type('text/csv').send([Object.keys(rows[0] || {}), ...rows.map(Object.values)].map(x => x.map(cell).join(',')).join('\n'));
}));
app.get('/api/dashboard', h(async () => {
  const hit = await cache.get(); if (hit) return JSON.parse(hit);
  const [totals] = await q(`SELECT (SELECT COUNT(*) FROM products)::int AS products,
    (SELECT COALESCE(SUM(qty),0) FROM stock)::int AS units,
    (SELECT COALESCE(SUM(s.qty*p.price),0) FROM stock s JOIN products p ON p.id=product_id)::float AS stock_value,
    (SELECT COALESCE(SUM(total),0) FROM orders WHERE type='sale' AND status='completed')::float AS sales`);
  const data = { totals, alerts: await q(reports.alerts),
    sales: await q(`SELECT to_char(created,'MM-DD') AS day,SUM(total)::float AS total FROM orders
      WHERE type='sale' AND status='completed' AND created>now()-interval '14 days' GROUP BY 1 ORDER BY 1`),
    warehouses: await q(`SELECT w.name,COALESCE(SUM(s.qty),0)::int AS units FROM warehouses w
      LEFT JOIN stock s ON s.warehouse_id=w.id GROUP BY w.id ORDER BY w.id`) };
  await cache.set(JSON.stringify(data)); return data;
}));
app.use((e, req, res, _next) => {
  const status = e.status || (/^(22|23)/.test(e.code) ? 400 : 500);
  if (status === 500) console.error(e);
  const msg = e.code === '23514' ? 'Not enough stock or invalid value' : e.code === '23505' ? 'Already exists' : status === 500 ? 'Server error' : e.message;
  res.status(status).json({ error: msg });
});

(async () => {
  await q(fs.readFileSync('schema.sql', 'utf8'));
  if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD)
    await q("INSERT INTO users(email,hash,role) VALUES($1,$2,'admin') ON CONFLICT(email) DO NOTHING",
      [env.ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(env.ADMIN_PASSWORD, 12)]);
  if (env.SEED === 'true' && !(await q('SELECT 1 FROM products LIMIT 1')).length)
    await q(`INSERT INTO categories(name) VALUES('Electronics'),('Stationery') ON CONFLICT DO NOTHING;
      INSERT INTO suppliers(name,email) VALUES('Demo Supplies','sales@example.com');
      INSERT INTO warehouses(name) VALUES('Delhi'),('Mumbai') ON CONFLICT DO NOTHING;
      INSERT INTO products(sku,name,category_id,supplier_id,price,reorder_level) VALUES
        ('8901001','Wireless mouse',1,1,599,15),('8901002','USB-C cable',1,1,249,25),('8901003','Notebook A5',2,1,80,50);
      INSERT INTO stock VALUES(1,1,40),(1,2,12),(2,1,8),(2,2,10),(3,1,200),(3,2,90)`);
  app.listen(env.PORT || 3000, () => console.log('Ready'));
})().catch(e => { console.error(e); process.exit(1); });
