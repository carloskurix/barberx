// BARBERX — App para Barbería, reconstrucción independiente lista para la nube.
// Stack: Node 22+ / Express / SQLite (node:sqlite, sin dependencias nativas).
// Un solo código, datos separados por barbería (multi-tenant por shop_id):
// una actualización del código llega a todas las barberías a la vez.
// NO depende de Muse. Sin pagos en línea ni WhatsApp automático (ver README).
'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-change-me';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'barberia.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);

// ---------- Esquema ----------
db.exec(`
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, phone TEXT DEFAULT '',
  address TEXT DEFAULT '', open_days TEXT NOT NULL DEFAULT '[1,2,3,4,5,6]',
  open_time TEXT NOT NULL DEFAULT '09:00', close_time TEXT NOT NULL DEFAULT '20:00',
  slot_minutes INTEGER NOT NULL DEFAULT 30, booking_window_days INTEGER NOT NULL DEFAULT 90,
  min_lead_hours INTEGER NOT NULL DEFAULT 0, deposit_percent INTEGER NOT NULL DEFAULT 0,
  cancellation_hours INTEGER NOT NULL DEFAULT 24, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  username TEXT NOT NULL, display_name TEXT NOT NULL, phone TEXT DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('dueno','barbero','cliente')),
  barber_id INTEGER, password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
  created_at TEXT NOT NULL, UNIQUE (shop_id, username)
);
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, description TEXT DEFAULT '', price_cents INTEGER NOT NULL,
  duration_minutes INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS barbers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, specialty TEXT DEFAULT '', active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  service_id INTEGER NOT NULL, barber_id INTEGER NOT NULL,
  client_name TEXT NOT NULL, client_phone TEXT DEFAULT '', user_id INTEGER,
  date TEXT NOT NULL, start_time TEXT NOT NULL, duration_minutes INTEGER NOT NULL,
  price_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pendiente',
  notes TEXT DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  barber_id INTEGER, date TEXT DEFAULT '', weekday INTEGER,
  start_time TEXT DEFAULT '', end_time TEXT DEFAULT '', reason TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  booking_id INTEGER NOT NULL, kind TEXT NOT NULL, method TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, tip_cents INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, price_cents INTEGER NOT NULL, stock INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS product_sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  product_id INTEGER NOT NULL, qty INTEGER NOT NULL, total_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, price_cents INTEGER NOT NULL, sessions INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS client_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  client_name TEXT NOT NULL, package_id INTEGER NOT NULL, sessions_left INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  client_name TEXT NOT NULL, client_phone TEXT DEFAULT '', date TEXT NOT NULL,
  service_id INTEGER, barber_id INTEGER, status TEXT NOT NULL DEFAULT 'esperando',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reminder_marks (
  booking_id INTEGER NOT NULL, kind TEXT NOT NULL, sent_at TEXT NOT NULL,
  UNIQUE (booking_id, kind)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL REFERENCES shops(id),
  user_id INTEGER, action TEXT NOT NULL, detail TEXT DEFAULT '', created_at TEXT NOT NULL
);
`);

const nowIso = () => new Date().toISOString();
const money = (cents) => (cents / 100).toFixed(2);

// ---------- Datos semilla (DE PRUEBA, verificados en la v4 de Muse) ----------
// Barbería Axel (Prueba), Lun-Sáb 09:00-20:00, slot 30 min, ventana 90 días.
// 5 servicios y 3 barberos de prueba. Sin reservas reales: la copia nace vacía
// de citas, como debe ser para un barbero cliente nuevo.
function seed() {
  const n = db.prepare('SELECT COUNT(*) c FROM shops').get().c;
  if (n > 0) return;
  const ins = db.prepare(`INSERT INTO shops (slug,name,phone,address,open_days,open_time,close_time,
    slot_minutes,booking_window_days,min_lead_hours,deposit_percent,cancellation_hours,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const r = ins.run('axel-prueba', 'Barbería Axel (Prueba)', '+52 55 1234 5678',
    'Av. Prueba 123, Ciudad de México', '[1,2,3,4,5,6]', '09:00', '20:00', 30, 90, 0, 0, 24, nowIso());
  const shopId = Number(r.lastInsertRowid);
  const svc = db.prepare('INSERT INTO services (shop_id,name,description,price_cents,duration_minutes) VALUES (?,?,?,?,?)');
  svc.run(shopId, 'Barba y perfilado', 'Perfilado, navaja y aceite para barba.', 12000, 30);
  svc.run(shopId, 'Fade / Degradado', 'Degradado preciso, ideal para un look moderno.', 20000, 40);
  svc.run(shopId, 'Corte + Barba', 'Corte completo más arreglo y perfilado de barba.', 25000, 45);
  svc.run(shopId, 'Corte clásico', 'Corte tradicional con tijera y máquina, acabado limpio.', 18000, 30);
  svc.run(shopId, 'Corte niño', 'Corte para niños, con paciencia y estilo.', 15000, 30);
  const brb = db.prepare('INSERT INTO barbers (shop_id,name,specialty) VALUES (?,?,?)');
  brb.run(shopId, 'Carlos', 'Fade y degradados');
  brb.run(shopId, 'Luis', 'Corte clásico');
  brb.run(shopId, 'Diego', 'Barba y perfilado');
  console.log('Seed: barbería de prueba creada (slug axel-prueba). Crea el dueño con POST /api/setup');
}
seed();

// ---------- Utilidades ----------
function shopBySlug(slug) {
  return db.prepare('SELECT * FROM shops WHERE slug=?').get(slug) || null;
}
function shopPublic(s) {
  return { ...s, open_days: JSON.parse(s.open_days) };
}
function audit(shopId, userId, action, detail = '') {
  db.prepare('INSERT INTO audit_log (shop_id,user_id,action,detail,created_at) VALUES (?,?,?,?,?)')
    .run(shopId, userId, action, detail, nowIso());
}
function toMin(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }
function overlaps(aStart, aEnd, bStart, bEnd) { return aStart < bEnd && bStart < aEnd; }
function blockApplies(b, date, barberId) {
  // Bloqueo por fecha específica, semanal (weekday) o diario (sin fecha ni weekday).
  if (b.barber_id && b.barber_id !== barberId) return false;
  if (b.date) return b.date === date;
  if (b.weekday !== null && b.weekday !== undefined) {
    return new Date(date + 'T12:00:00').getDay() === b.weekday;
  }
  return true; // diario
}
function blockCovers(b, date, barberId, startMin, endMin) {
  if (!blockApplies(b, date, barberId)) return false;
  if (!b.start_time && !b.end_time) return true; // día completo
  return overlaps(startMin, endMin, toMin(b.start_time), toMin(b.end_time));
}
function slotFree(shop, date, barberId, startMin, endMin) {
  const blocks = db.prepare('SELECT * FROM schedule_blocks WHERE shop_id=?').all(shop.id);
  for (const b of blocks) if (blockCovers(b, date, barberId, startMin, endMin)) return { ok: false, reason: `Horario bloqueado${b.reason ? ' (' + b.reason + ')' : ''}` };
  const busy = db.prepare(`SELECT * FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND status NOT IN ('cancelada','no_llego')`).all(shop.id, barberId, date);
  for (const bk of busy) {
    const s = toMin(bk.start_time), e = s + bk.duration_minutes;
    if (overlaps(startMin, endMin, s, e)) return { ok: false, reason: 'Esa hora ya está ocupada' };
  }
  return { ok: true };
}
function validateBookingDate(shop, date, startTime) {
  const today = new Date(); const yyyy = today.getFullYear(), mm = String(today.getMonth() + 1).padStart(2, '0'), dd = String(today.getDate()).padStart(2, '0');
  const todayStr = `${yyyy}-${mm}-${dd}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Fecha inválida';
  if (date < todayStr) return 'No se puede reservar en una fecha pasada';
  const max = new Date(today); max.setDate(max.getDate() + shop.booking_window_days);
  const maxStr = `${max.getFullYear()}-${String(max.getMonth() + 1).padStart(2, '0')}-${String(max.getDate()).padStart(2, '0')}`;
  if (date > maxStr) return `Solo se puede reservar hasta ${shop.booking_window_days} días adelante`;
  const weekday = new Date(date + 'T12:00:00').getDay();
  if (!JSON.parse(shop.open_days).includes(weekday)) return 'Ese día la barbería está cerrada';
  if (shop.min_lead_hours > 0 && date === todayStr) {
    const nowMin = today.getHours() * 60 + today.getMinutes();
    if (toMin(startTime) - nowMin < shop.min_lead_hours * 60) return `Reserva con al menos ${shop.min_lead_hours} h de anticipación`;
  }
  return null;
}
function availability(shop, date) {
  const services = db.prepare('SELECT * FROM services WHERE shop_id=? AND active=1').all(shop.id);
  const barbers = db.prepare('SELECT * FROM barbers WHERE shop_id=? AND active=1').all(shop.id);
  const slots = [];
  const start = toMin(shop.open_time), end = toMin(shop.close_time);
  for (let t = start; t + shop.slot_minutes <= end; t += shop.slot_minutes) {
    const hh = String(Math.floor(t / 60)).padStart(2, '0'), mm = String(t % 60).padStart(2, '0');
    slots.push(`${hh}:${mm}`);
  }
  // Por cada barbero y hora, marca si está libre (sin citas ni bloqueos).
  const free = {};
  for (const b of barbers) {
    free[b.id] = slots.filter((s) => {
      const f = slotFree(shop, date, b.id, toMin(s), toMin(s) + shop.slot_minutes);
      return f.ok;
    });
  }
  return { date, services, barbers, slots, free };
}

// ---------- App ----------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ ok: false, error: 'Falta sesión' });
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { return res.status(401).json({ ok: false, error: 'Sesión inválida' }); }
}
function requireRole(...roles) {
  return (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ ok: false, error: 'Sin permiso' }));
}
function shopOf(req) { return shopBySlug(req.params.slug) || shopBySlug(req.body.slug) || null; }

// ----- Setup: primera cuenta de dueño (solo si la barbería no tiene usuarios) -----
app.post('/api/setup', (req, res) => {
  const { slug, username, password, displayName } = req.body || {};
  const shop = shopBySlug(slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const count = db.prepare('SELECT COUNT(*) c FROM users WHERE shop_id=?').get(shop.id).c;
  if (count > 0) return res.status(400).json({ ok: false, error: 'Ya existe una cuenta de dueño' });
  if (!username || !password || password.length < 6) return res.status(400).json({ ok: false, error: 'Usuario y contraseña (mín. 6 caracteres)' });
  const hash = bcrypt.hashSync(password, 10);
  const r = db.prepare('INSERT INTO users (shop_id,username,display_name,role,password_hash,created_at) VALUES (?,?,?,?,?,?)')
    .run(shop.id, username, displayName || username, 'dueno', hash, nowIso());
  audit(shop.id, Number(r.lastInsertRowid), 'setup_dueno', username);
  res.json({ ok: true, message: 'Cuenta de dueño creada. Ya puedes entrar al panel.' });
});

// ----- Login con bloqueo 15 min tras 5 intentos fallidos -----
app.post('/api/:slug/login', (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE shop_id=? AND username=?').get(shop.id, username);
  if (!u || !u.active) return res.status(401).json({ ok: false, error: 'Usuario o contraseña incorrectos' });
  if (u.locked_until && new Date(u.locked_until) > new Date())
    return res.status(423).json({ ok: false, error: 'Cuenta bloqueada 15 minutos por intentos fallidos' });
  if (!bcrypt.compareSync(password || '', u.password_hash)) {
    const fails = u.failed_attempts + 1;
    const locked = fails >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    db.prepare('UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?').run(fails, locked, u.id);
    return res.status(401).json({ ok: false, error: 'Usuario o contraseña incorrectos' });
  }
  db.prepare('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?').run(u.id);
  const token = jwt.sign({ id: u.id, shopId: shop.id, slug: shop.slug, username: u.username, role: u.role, barberId: u.barber_id, displayName: u.display_name }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ ok: true, token, user: { id: u.id, username: u.username, displayName: u.display_name, role: u.role, barberId: u.barber_id } });
});

// ----- Registro de Cliente final -----
app.post('/api/:slug/register', (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { username, password, displayName, phone } = req.body || {};
  if (!username || !password || password.length < 6) return res.status(400).json({ ok: false, error: 'Usuario y contraseña (mín. 6 caracteres)' });
  const exists = db.prepare('SELECT id FROM users WHERE shop_id=? AND username=?').get(shop.id, username);
  if (exists) return res.status(400).json({ ok: false, error: 'Ese usuario ya existe' });
  const r = db.prepare('INSERT INTO users (shop_id,username,display_name,phone,role,password_hash,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(shop.id, username, displayName || username, phone || '', 'cliente', bcrypt.hashSync(password, 10), nowIso());
  const token = jwt.sign({ id: Number(r.lastInsertRowid), shopId: shop.id, slug: shop.slug, username, role: 'cliente', barberId: null, displayName: displayName || username }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ ok: true, token, user: { username, displayName: displayName || username, role: 'cliente' } });
});

// ----- Página pública: datos de la barbería + disponibilidad -----
app.get('/api/public/:slug', (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  res.json({ ok: true, shop: shopPublic(shop) });
});
app.get('/api/public/:slug/availability', (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const date = req.query.date;
  const err = date ? validateBookingDate(shop, date, shop.open_time) : 'Falta fecha';
  if (err) return res.status(400).json({ ok: false, error: err });
  res.json({ ok: true, ...availability(shop, date) });
});

// ----- Reserva pública (sin login) o como Cliente final -----
app.post('/api/public/:slug/book', (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { serviceId, barberId, clientName, clientPhone, date, startTime, notes } = req.body || {};
  if (!clientName || !serviceId || !barberId || !date || !startTime) return res.status(400).json({ ok: false, error: 'Faltan datos de la reserva' });
  const err = validateBookingDate(shop, date, startTime);
  if (err) return res.status(400).json({ ok: false, error: err });
  const svc = db.prepare('SELECT * FROM services WHERE id=? AND shop_id=?').get(serviceId, shop.id);
  if (!svc) return res.status(400).json({ ok: false, error: 'Servicio no encontrado' });
  const startMin = toMin(startTime), endMin = startMin + svc.duration_minutes;
  if (startMin < toMin(shop.open_time) || endMin > toMin(shop.close_time)) return res.status(400).json({ ok: false, error: 'Fuera del horario de la barbería' });
  const free = slotFree(shop, date, barberId, startMin, endMin);
  if (!free.ok) return res.status(409).json({ ok: false, error: free.reason });
  const r = db.prepare(`INSERT INTO bookings (shop_id,service_id,barber_id,client_name,client_phone,date,start_time,duration_minutes,price_cents,status,notes,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,'pendiente',?,?)`).run(shop.id, serviceId, barberId, clientName, clientPhone || '', date, startTime, svc.duration_minutes, svc.price_cents, notes || '', nowIso());
  audit(shop.id, null, 'reserva_publica', `${clientName} ${date} ${startTime}`);
  res.json({ ok: true, id: Number(r.lastInsertRowid), message: 'Reserva creada. Te esperamos.' });
});

// ----- Panel (autenticado) -----
app.get('/api/:slug/shop', auth, (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop || req.user.shopId !== shop.id) return res.status(403).json({ ok: false, error: 'Sin permiso' });
  const all = (sql, ...p) => db.prepare(sql).all(shop.id, ...p);
  let bookings = all('SELECT * FROM bookings WHERE shop_id=? ORDER BY date, start_time');
  if (req.user.role === 'barbero') bookings = bookings.filter((b) => b.barber_id === req.user.barberId);
  if (req.user.role === 'cliente') bookings = bookings.filter((b) => b.user_id === req.user.id);
  res.json({
    ok: true, shop: shopPublic(shop),
    services: all('SELECT * FROM services WHERE shop_id=?'),
    barbers: all('SELECT * FROM barbers WHERE shop_id=?'),
    bookings, blocks: all('SELECT * FROM schedule_blocks WHERE shop_id=?'),
    products: all('SELECT * FROM products WHERE shop_id=?'),
    packages: all('SELECT * FROM packages WHERE shop_id=?'),
    waitlist: all('SELECT * FROM waitlist WHERE shop_id=?'),
    payments: all('SELECT * FROM payments WHERE shop_id=?'),
    remindersSent: db.prepare('SELECT booking_id, kind FROM reminder_marks').all(),
    users: req.user.role === 'dueno' ? all('SELECT id,username,display_name,phone,role,barber_id,active,created_at FROM users WHERE shop_id=?') : [],
  });
});

// Horarios bloqueados (solo dueño)
app.post('/api/:slug/blocks', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { barberId, date, weekday, startTime, endTime, reason } = req.body || {};
  if (!date && weekday === undefined && weekday === null) return res.status(400).json({ ok: false, error: 'Indica fecha, día de semana o diario' });
  const r = db.prepare('INSERT INTO schedule_blocks (shop_id,barber_id,date,weekday,start_time,end_time,reason,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(shop.id, barberId || null, date || '', weekday ?? null, startTime || '', endTime || '', reason || '', nowIso());
  // Aviso: citas ya reservadas dentro del bloqueo (NO se cancelan solas).
  let conflicts = 0;
  const bookings = db.prepare('SELECT * FROM bookings WHERE shop_id=? AND status NOT IN (\'cancelada\',\'no_llego\')').all(shop.id);
  for (const b of bookings) {
    const blk = { barber_id: barberId || null, date: date || '', weekday: weekday ?? null, start_time: startTime || '', end_time: endTime || '' };
    if (blockCovers(blk, b.date, b.barber_id, toMin(b.start_time), toMin(b.start_time) + b.duration_minutes)) conflicts++;
  }
  audit(shop.id, req.user.id, 'crear_bloqueo', `${date || 'semanal/diario'} ${startTime || ''}-${endTime || ''} ${reason || ''} (${conflicts} citas afectadas)`);
  res.json({ ok: true, id: Number(r.lastInsertRowid), conflictCount: conflicts });
});
app.delete('/api/:slug/blocks/:id', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  db.prepare('DELETE FROM schedule_blocks WHERE id=? AND shop_id=?').run(req.params.id, shop.id);
  audit(shop.id, req.user.id, 'borrar_bloqueo', `bloqueo ${req.params.id}`);
  res.json({ ok: true });
});

// Reservas del panel (dueño/barbero/cliente según rol)
app.post('/api/:slug/bookings', auth, (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { serviceId, barberId, clientName, clientPhone, date, startTime, notes } = req.body || {};
  const err = validateBookingDate(shop, date, startTime);
  if (err) return res.status(400).json({ ok: false, error: err });
  const svc = db.prepare('SELECT * FROM services WHERE id=? AND shop_id=?').get(serviceId, shop.id);
  if (!svc) return res.status(400).json({ ok: false, error: 'Servicio no encontrado' });
  const free = slotFree(shop, date, barberId, toMin(startTime), toMin(startTime) + svc.duration_minutes);
  if (!free.ok) return res.status(409).json({ ok: false, error: free.reason });
  const r = db.prepare(`INSERT INTO bookings (shop_id,service_id,barber_id,client_name,client_phone,user_id,date,start_time,duration_minutes,price_cents,status,notes,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,'pendiente',?,?)`).run(shop.id, serviceId, barberId, clientName, clientPhone || '', req.user.role === 'cliente' ? req.user.id : null, date, startTime, svc.duration_minutes, svc.price_cents, notes || '', nowIso());
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});
app.patch('/api/:slug/bookings/:id', auth, (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const b = db.prepare('SELECT * FROM bookings WHERE id=? AND shop_id=?').get(req.params.id, shop.id);
  if (!b) return res.status(404).json({ ok: false, error: 'Reserva no encontrada' });
  if (req.user.role === 'barbero' && b.barber_id !== req.user.barberId) return res.status(403).json({ ok: false, error: 'No es tu agenda' });
  if (req.user.role === 'cliente' && b.user_id !== req.user.id) return res.status(403).json({ ok: false, error: 'No es tu reserva' });
  const { status } = req.body || {};
  if (!['pendiente', 'confirmada', 'atendida', 'cancelada', 'no_llego'].includes(status)) return res.status(400).json({ ok: false, error: 'Estado inválido' });
  db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status, b.id);
  audit(shop.id, req.user.id, 'cambiar_estado_reserva', `#${b.id} -> ${status}`);
  res.json({ ok: true });
});
app.delete('/api/:slug/bookings/:id', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  db.prepare('DELETE FROM bookings WHERE id=? AND shop_id=?').run(req.params.id, shop.id);
  res.json({ ok: true });
});

// Pagos manuales (efectivo/tarjeta/transferencia, anticipo, propina, reembolso)
app.post('/api/:slug/payments', auth, requireRole('dueno', 'barbero'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { bookingId, kind, method, amountCents, tipCents } = req.body || {};
  if (!['anticipo', 'pago', 'reembolso'].includes(kind)) return res.status(400).json({ ok: false, error: 'Tipo de pago inválido' });
  db.prepare('INSERT INTO payments (shop_id,booking_id,kind,method,amount_cents,tip_cents,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(shop.id, bookingId, kind, method || 'efectivo', amountCents || 0, tipCents || 0, nowIso());
  audit(shop.id, req.user.id, 'pago', `#${bookingId} ${kind} $${money(amountCents || 0)}`);
  res.json({ ok: true });
});

// Lista de espera: cambiar estado (avisado / reservado / cancelado)
app.patch('/api/:slug/waitlist/:id', auth, requireRole('dueno', 'barbero'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { status } = req.body || {};
  if (!['esperando', 'avisado', 'reservado', 'cancelado'].includes(status)) return res.status(400).json({ ok: false, error: 'Estado inválido' });
  db.prepare('UPDATE waitlist SET status=? WHERE id=? AND shop_id=?').run(status, req.params.id, shop.id);
  res.json({ ok: true });
});

// Recordatorios: marcar un recordatorio (24h / 1h) como enviado
app.post('/api/:slug/reminders', auth, requireRole('dueno', 'barbero'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { bookingId, kind } = req.body || {};
  if (!['24h', '1h'].includes(kind)) return res.status(400).json({ ok: false, error: 'Tipo inválido' });
  const b = db.prepare('SELECT * FROM bookings WHERE id=? AND shop_id=?').get(bookingId, shop.id);
  if (!b) return res.status(404).json({ ok: false, error: 'Reserva no encontrada' });
  db.prepare('INSERT OR IGNORE INTO reminder_marks (booking_id, kind, sent_at) VALUES (?,?,?)').run(bookingId, kind, nowIso());
  res.json({ ok: true });
});

// Lista de espera
app.post('/api/:slug/waitlist', (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { clientName, clientPhone, date, serviceId, barberId } = req.body || {};
  db.prepare('INSERT INTO waitlist (shop_id,client_name,client_phone,date,service_id,barber_id,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(shop.id, clientName, clientPhone || '', date, serviceId || null, barberId || null, nowIso());
  res.json({ ok: true });
});

// Ajustes del dueño (ventana de reserva y anticipación mínima)
app.patch('/api/:slug/settings', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { bookingWindowDays, minLeadHours, openTime, closeTime, depositPercent } = req.body || {};
  db.prepare('UPDATE shops SET booking_window_days=COALESCE(?,?,booking_window_days), min_lead_hours=COALESCE(?,?,min_lead_hours), open_time=COALESCE(?,?,open_time), close_time=COALESCE(?,?,close_time), deposit_percent=COALESCE(?,?,deposit_percent) WHERE id=?')
    .run(bookingWindowDays ?? null, bookingWindowDays ?? null, minLeadHours ?? null, minLeadHours ?? null, openTime ?? null, openTime ?? null, closeTime ?? null, closeTime ?? null, depositPercent ?? null, depositPercent ?? null, shop.id);
  res.json({ ok: true });
});

// Servicios / barberos / productos / paquetes (dueño)
app.post('/api/:slug/services', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { name, description, priceCents, durationMinutes } = req.body || {};
  const r = db.prepare('INSERT INTO services (shop_id,name,description,price_cents,duration_minutes) VALUES (?,?,?,?,?)').run(shop.id, name, description || '', priceCents, durationMinutes);
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});
app.patch('/api/:slug/services/:id', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { name, description, priceCents, durationMinutes } = req.body || {};
  db.prepare('UPDATE services SET name=COALESCE(?,?,name), description=COALESCE(?,?,description), price_cents=COALESCE(?,?,price_cents), duration_minutes=COALESCE(?,?,duration_minutes) WHERE id=? AND shop_id=?')
    .run(name ?? null, name ?? null, description ?? null, description ?? null, priceCents ?? null, priceCents ?? null, durationMinutes ?? null, durationMinutes ?? null, req.params.id, shop.id);
  res.json({ ok: true });
});
app.delete('/api/:slug/services/:id', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  db.prepare('UPDATE services SET active=0 WHERE id=? AND shop_id=?').run(req.params.id, shop.id);
  res.json({ ok: true });
});
app.post('/api/:slug/barbers', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { name, specialty } = req.body || {};
  const r = db.prepare('INSERT INTO barbers (shop_id,name,specialty) VALUES (?,?,?)').run(shop.id, name, specialty || '');
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});
app.patch('/api/:slug/barbers/:id', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { name, specialty } = req.body || {};
  db.prepare('UPDATE barbers SET name=COALESCE(?,?,name), specialty=COALESCE(?,?,specialty) WHERE id=? AND shop_id=?')
    .run(name ?? null, name ?? null, specialty ?? null, specialty ?? null, req.params.id, shop.id);
  res.json({ ok: true });
});
app.delete('/api/:slug/barbers/:id', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  db.prepare('UPDATE barbers SET active=0 WHERE id=? AND shop_id=?').run(req.params.id, shop.id);
  res.json({ ok: true });
});
app.post('/api/:slug/users', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { username, password, displayName, role, barberId } = req.body || {};
  if (!['barbero', 'cliente', 'dueno'].includes(role)) return res.status(400).json({ ok: false, error: 'Rol inválido' });
  const r = db.prepare('INSERT INTO users (shop_id,username,display_name,role,barber_id,password_hash,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(shop.id, username, displayName || username, role, barberId || null, bcrypt.hashSync(password, 10), nowIso());
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});

// Reportes simples
app.get('/api/:slug/reports', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  const { from, to } = req.query;
  const bookings = db.prepare('SELECT * FROM bookings WHERE shop_id=? AND date>=? AND date<=?').all(shop.id, from || '2000-01-01', to || '2999-12-31');
  const payments = db.prepare('SELECT * FROM payments WHERE shop_id=?').all(shop.id);
  const income = payments.filter((p) => p.kind !== 'reembolso').reduce((a, p) => a + p.amount_cents + p.tip_cents, 0);
  const byBarber = {};
  for (const b of bookings) byBarber[b.barber_id] = (byBarber[b.barber_id] || 0) + 1;
  res.json({ ok: true, totalBookings: bookings.length, attended: bookings.filter((b) => b.status === 'atendida').length, noShow: bookings.filter((b) => b.status === 'no_llego').length, cancelled: bookings.filter((b) => b.status === 'cancelada').length, incomeCents: income, byBarber });
});

app.get('/api/health', (req, res) => res.json({ ok: true, version: '1.0.0' }));

// Respaldo CSV (solo dueño): reservas + catálogo + bloqueos.
// Imprescindible en Render free, donde la base SQLite es efímera y se
// puede perder en cada redeploy: exportar antes de redesplegar.
app.get('/api/:slug/export', auth, requireRole('dueno'), (req, res) => {
  const shop = shopBySlug(req.params.slug);
  if (!shop || req.user.shopId !== shop.id) return res.status(403).json({ ok: false, error: 'Sin permiso' });
  const csv = (rows) => rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const bookings = db.prepare('SELECT id,client_name,client_phone,date,start_time,duration_minutes,price_cents,status,notes FROM bookings WHERE shop_id=? ORDER BY date,start_time').all(shop.id);
  const services = db.prepare('SELECT id,name,price_cents,duration_minutes FROM services WHERE shop_id=?').all(shop.id);
  const blocks = db.prepare('SELECT id,date,weekday,start_time,end_time,reason FROM schedule_blocks WHERE shop_id=?').all(shop.id);
  const out = [
    '# BARBERX respaldo — ' + shop.slug + ' — ' + nowIso(),
    '',
    '# Reservas',
    csv([['id', 'cliente', 'telefono', 'fecha', 'hora', 'duracion_min', 'precio_cents', 'estado', 'notas'],
      ...bookings.map((b) => [b.id, b.client_name, b.client_phone, b.date, b.start_time, b.duration_minutes, b.price_cents, b.status, b.notes])]),
    '',
    '# Servicios',
    csv([['id', 'nombre', 'precio_cents', 'duracion_min'],
      ...services.map((s) => [s.id, s.name, s.price_cents, s.duration_minutes])]),
    '',
    '# Horarios bloqueados',
    csv([['id', 'fecha', 'dia_semana', 'inicio', 'fin', 'motivo'],
      ...blocks.map((b) => [b.id, b.date, b.weekday, b.start_time, b.end_time, b.reason])]),
  ].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="barberx-respaldo-${shop.slug}.csv"`);
  res.send(out);
});
app.get('/', (req, res) => res.redirect('/b/axel-prueba'));
app.get('/b/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, '0.0.0.0', () => console.log(`BARBERX en http://localhost:${PORT} — reserva pública: /b/axel-prueba — panel: /panel.html`));
