require('dotenv').config();
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'chandan.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sku TEXT UNIQUE,
  category TEXT DEFAULT 'General', description TEXT DEFAULT '', price REAL NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0, unit TEXT DEFAULT 'piece', image TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL,
  email TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_code TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id), address TEXT NOT NULL,
  city TEXT NOT NULL, notes TEXT DEFAULT '', subtotal REAL NOT NULL, delivery_fee REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL, status TEXT NOT NULL DEFAULT 'Pending', payment_method TEXT NOT NULL DEFAULT 'Cash on delivery',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id), product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL, unit_price REAL NOT NULL, line_total REAL NOT NULL
);
`);

const adminEmail = process.env.ADMIN_EMAIL || 'admin@example.com';
const existingAdmin = db.prepare('SELECT id FROM admins WHERE email = ?').get(adminEmail);
if (!existingAdmin) {
  const hash = bcrypt.hashSync(process.env.ADMIN_PASSWORD || 'ChangeMe123!', 12);
  db.prepare('INSERT INTO admins (name,email,password_hash) VALUES (?,?,?)').run(
    process.env.ADMIN_NAME || 'Administrator', adminEmail, hash
  );
}

const productCount = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
if (!productCount) {
  const add = db.prepare(`INSERT INTO products (name,sku,category,description,price,stock,unit,image) VALUES (?,?,?,?,?,?,?,?)`);
  [
    ['Sample Product A','CH-001','Mouth freshener','Replace this description with your product details.',120,50,'box',''],
    ['Sample Product B','CH-002','Wholesale pack','Add your wholesale pack size and product details.',250,30,'pack',''],
    ['Sample Product C','CH-003','General','Update this sample with your real catalogue.',500,20,'carton','']
  ].forEach(p => add.run(...p));
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  store: new SQLiteStore({ db: 'sessions.db', dir: dataDir }),
  secret: process.env.SESSION_SECRET || 'development-secret-change-before-deploying',
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 1000 * 60 * 60 * 8 }
}));
app.use(express.static(path.join(__dirname, 'public')));
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false });
const orderLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
const requireAdmin = (req,res,next) => req.session.admin ? next() : res.status(401).json({ error: 'Please log in as an administrator.' });
const clean = v => String(v ?? '').trim();
const money = n => Math.round(Number(n) * 100) / 100;

app.get('/api/products', (req,res) => {
  const q = clean(req.query.q);
  const category = clean(req.query.category);
  let sql = 'SELECT id,name,sku,category,description,price,stock,unit,image FROM products WHERE active=1';
  const params = [];
  if (q) { sql += ' AND (name LIKE ? OR sku LIKE ? OR description LIKE ?)'; params.push(`%${q}%`,`%${q}%`,`%${q}%`); }
  if (category) { sql += ' AND category=?'; params.push(category); }
  sql += ' ORDER BY name COLLATE NOCASE';
  res.json(db.prepare(sql).all(...params));
});
app.get('/api/categories', (req,res) => res.json(db.prepare('SELECT DISTINCT category FROM products WHERE active=1 ORDER BY category').all().map(x => x.category)));
app.post('/api/orders', orderLimiter, (req,res) => {
  const { name, phone, email, address, city, notes, items } = req.body || {};
  if (!clean(name) || !clean(phone) || !clean(address) || !clean(city) || !Array.isArray(items) || !items.length) return res.status(400).json({error:'Please complete your name, phone, delivery address, city and cart.'});
  if (items.length > 50) return res.status(400).json({error:'Too many different products in one order.'});
  const normalized = [];
  for (const item of items) {
    const id = Number(item.id), qty = Number(item.quantity);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 10000) return res.status(400).json({error:'Invalid product or quantity.'});
    const product = db.prepare('SELECT id,name,price,stock,active FROM products WHERE id=?').get(id);
    if (!product || !product.active) return res.status(400).json({error:'A product in your cart is no longer available.'});
    if (qty > product.stock) return res.status(400).json({error:`Only ${product.stock} ${product.name} available.`});
    normalized.push({ ...product, quantity: qty, line: money(product.price * qty) });
  }
  const subtotal = money(normalized.reduce((s,p) => s + p.line, 0));
  const orderCode = `CH${Date.now().toString().slice(-8)}${Math.floor(Math.random()*90+10)}`;
  const create = db.transaction(() => {
    let customer = db.prepare('SELECT id FROM customers WHERE phone=?').get(clean(phone));
    if (customer) db.prepare('UPDATE customers SET name=?,email=? WHERE id=?').run(clean(name),clean(email),customer.id);
    else { const result = db.prepare('INSERT INTO customers (name,phone,email) VALUES (?,?,?)').run(clean(name),clean(phone),clean(email)); customer = {id:result.lastInsertRowid}; }
    const result = db.prepare(`INSERT INTO orders (order_code,customer_id,address,city,notes,subtotal,total) VALUES (?,?,?,?,?,?,?)`).run(orderCode,customer.id,clean(address),clean(city),clean(notes),subtotal,subtotal);
    const orderId = result.lastInsertRowid;
    const insertItem = db.prepare('INSERT INTO order_items (order_id,product_id,product_name,quantity,unit_price,line_total) VALUES (?,?,?,?,?,?)');
    const updateStock = db.prepare('UPDATE products SET stock=stock-? WHERE id=?');
    normalized.forEach(p => { insertItem.run(orderId,p.id,p.name,p.quantity,p.price,p.line); updateStock.run(p.quantity,p.id); });
    return orderId;
  });
  const orderId = create();
  res.status(201).json({message:'Your order has been received.',orderCode,orderId,total:subtotal});
});
app.get('/api/orders/track/:code', (req,res) => {
  const order = db.prepare(`SELECT o.order_code,o.status,o.total,o.created_at,c.name FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.order_code=?`).get(clean(req.params.code));
  if (!order) return res.status(404).json({error:'We could not find that order number.'});
  res.json(order);
});

app.post('/api/admin/login', loginLimiter, (req,res) => {
  const email = clean(req.body.email).toLowerCase(), password = String(req.body.password || '');
  const admin = db.prepare('SELECT id,name,email,password_hash FROM admins WHERE email=?').get(email);
  if (!admin || !bcrypt.compareSync(password,admin.password_hash)) return res.status(401).json({error:'Incorrect email or password.'});
  req.session.regenerate(err => {
    if (err) return res.status(500).json({error:'Could not start admin session.'});
    req.session.admin = {id:admin.id,name:admin.name,email:admin.email};
    res.json({admin:req.session.admin});
  });
});
app.post('/api/admin/logout', requireAdmin, (req,res) => req.session.destroy(() => res.json({ok:true})));
app.get('/api/admin/me', requireAdmin, (req,res) => res.json(req.session.admin));
app.get('/api/admin/summary', requireAdmin, (req,res) => {
  const products = db.prepare('SELECT COUNT(*) n FROM products WHERE active=1').get().n;
  const orders = db.prepare('SELECT COUNT(*) n FROM orders').get().n;
  const customers = db.prepare('SELECT COUNT(*) n FROM customers').get().n;
  const revenue = db.prepare("SELECT COALESCE(SUM(total),0) n FROM orders WHERE status!='Cancelled'").get().n;
  const pending = db.prepare("SELECT COUNT(*) n FROM orders WHERE status='Pending'").get().n;
  const recent = db.prepare(`SELECT o.id,o.order_code,o.total,o.status,o.created_at,c.name,c.phone FROM orders o JOIN customers c ON c.id=o.customer_id ORDER BY o.id DESC LIMIT 8`).all();
  res.json({products,orders,customers,revenue,pending,recent});
});
app.get('/api/admin/products', requireAdmin, (req,res) => res.json(db.prepare('SELECT * FROM products ORDER BY id DESC').all()));
app.post('/api/admin/products', requireAdmin, (req,res) => {
  const p=req.body||{};
  if (!clean(p.name) || !Number.isFinite(Number(p.price)) || Number(p.price)<0 || !Number.isInteger(Number(p.stock)) || Number(p.stock)<0) return res.status(400).json({error:'Enter a product name, valid price and whole-number stock.'});
  try {
    const result=db.prepare(`INSERT INTO products (name,sku,category,description,price,stock,unit,image,active) VALUES (?,?,?,?,?,?,?,?,?)`).run(clean(p.name),clean(p.sku)||null,clean(p.category)||'General',clean(p.description),Number(p.price),Number(p.stock),clean(p.unit)||'piece',clean(p.image),p.active===false?0:1);
    res.status(201).json({id:result.lastInsertRowid});
  } catch(e) { res.status(400).json({error:e.code==='SQLITE_CONSTRAINT_UNIQUE'?'That SKU is already in use.':'Could not save product.'}); }
});
app.put('/api/admin/products/:id', requireAdmin, (req,res) => {
  const p=req.body||{};
  if (!clean(p.name) || !Number.isFinite(Number(p.price)) || Number(p.price)<0 || !Number.isInteger(Number(p.stock)) || Number(p.stock)<0) return res.status(400).json({error:'Enter a product name, valid price and whole-number stock.'});
  try {
    const r=db.prepare(`UPDATE products SET name=?,sku=?,category=?,description=?,price=?,stock=?,unit=?,image=?,active=? WHERE id=?`).run(clean(p.name),clean(p.sku)||null,clean(p.category)||'General',clean(p.description),Number(p.price),Number(p.stock),clean(p.unit)||'piece',clean(p.image),p.active===false?0:1,Number(req.params.id));
    if(!r.changes) return res.status(404).json({error:'Product not found.'});
    res.json({ok:true});
  } catch(e) { res.status(400).json({error:e.code==='SQLITE_CONSTRAINT_UNIQUE'?'That SKU is already in use.':'Could not update product.'}); }
});
app.delete('/api/admin/products/:id', requireAdmin, (req,res) => {
  const r=db.prepare('UPDATE products SET active=0 WHERE id=?').run(Number(req.params.id));
  if(!r.changes) return res.status(404).json({error:'Product not found.'});
  res.json({ok:true});
});
app.get('/api/admin/orders', requireAdmin, (req,res) => res.json(db.prepare(`SELECT o.*,c.name customer_name,c.phone,c.email FROM orders o JOIN customers c ON c.id=o.customer_id ORDER BY o.id DESC`).all()));
app.get('/api/admin/orders/:id', requireAdmin, (req,res) => {
  const order=db.prepare(`SELECT o.*,c.name customer_name,c.phone,c.email FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=?`).get(Number(req.params.id));
  if(!order) return res.status(404).json({error:'Order not found.'});
  order.items=db.prepare('SELECT * FROM order_items WHERE order_id=?').all(order.id);
  res.json(order);
});
app.patch('/api/admin/orders/:id/status', requireAdmin, (req,res) => {
  const allowed=['Pending','Confirmed','Processing','Dispatched','Delivered','Cancelled'];
  const status=clean(req.body.status);
  if(!allowed.includes(status)) return res.status(400).json({error:'Invalid order status.'});
  const r=db.prepare('UPDATE orders SET status=? WHERE id=?').run(status,Number(req.params.id));
  if(!r.changes) return res.status(404).json({error:'Order not found.'});
  res.json({ok:true});
});
app.get('/api/admin/customers', requireAdmin, (req,res) => res.json(db.prepare(`SELECT c.*,COUNT(o.id) order_count,COALESCE(SUM(CASE WHEN o.status!='Cancelled' THEN o.total ELSE 0 END),0) total_spent FROM customers c LEFT JOIN orders o ON o.customer_id=c.id GROUP BY c.id ORDER BY c.id DESC`).all()));
app.get('/api/admin/export/orders.csv', requireAdmin, (req,res) => {
  const rows=db.prepare(`SELECT o.order_code,c.name,c.phone,c.email,o.address,o.city,o.subtotal,o.total,o.status,o.created_at FROM orders o JOIN customers c ON c.id=o.customer_id ORDER BY o.id DESC`).all();
  const fields=['order_code','name','phone','email','address','city','subtotal','total','status','created_at'];
  const csv=[fields.join(','),...rows.map(r=>fields.map(f=>'"'+String(r[f]??'').replace(/"/g,'""')+'"').join(','))].join('\n');
  res.setHeader('Content-Type','text/csv'); res.setHeader('Content-Disposition','attachment; filename="chandan-orders.csv"'); res.send(csv);
});
app.get('/admin', (req,res) => res.sendFile(path.join(__dirname,'public','admin.html')));
app.get('*', (req,res) => res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT, () => console.log(`Chandan Wholesale running at http://localhost:${PORT}`));
