// BARBERX — App para Barbería, reconstrucción independiente lista para la nube.
// Stack: Node 22+ / Express / Postgres (Supabase, gratis) en producción,
// con SQLite (node:sqlite) como respaldo local cuando no hay DATABASE_URL.
// Un solo código, datos separados por barbería (multi-tenant por shop_id):
// una actualización del código llega a todas las barberías a la vez.
// NO depende de Muse. Sin pagos en línea ni WhatsApp automático (ver README).
//
// Base de datos:
// - Si existe DATABASE_URL -> Postgres (Supabase). La base vive en Supabase,
//   así que YA NO se pierde al redeployar ni al dormirse el servicio en
//   Render free. Supabase exige SSL; el driver `pg` se conecta con SSL.
// - Si NO existe DATABASE_URL -> SQLite local en ./data/barberia.db,
//   como antes, solo para pruebas locales. El servidor lo avisa en el log.
'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-change-me';
const USE_PG = !!process.env.DATABASE_URL;

// ---------- Capa de datos (misma API para Postgres y SQLite) ----------
// get(sql, ...params) -> una fila o undefined
// all(sql, ...params) -> array de filas
// run(sql, ...params) -> { id, changes } (id = id insertado, si lo hay)
// exec(sql)           -> ejecuta DDL (varias sentencias)
let db;
if (USE_PG) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // Supabase exige SSL. rejectUnauthorized:false acepta su certificado.
    ssl: { rejectUnauthorized: false },
    max: 5,
  });
  pool.on('error', (e) => console.error('Error de conexión Postgres:', e.message));
  // ? -> $1, $2... (pg no acepta ?). INSERT OR IGNORE -> ON CONFLICT DO NOTHING.
  const toPg = (sql) => {
    let i = 0;
    let out = sql.replace(/\?/g, () => '$' + (++i));
    out = out.replace(/INSERT OR IGNORE INTO/i, 'INSERT INTO');
    return out;
  };
  db = {
    kind: 'postgres',
    // El DDL se ejecuta sentencia por sentencia: así funciona igual con
    // Supabase (que acepta varias) y con motores compatibles más simples.
    async exec(sql) {
      for (const stmt of sql.split(';')) {
        const s = stmt.trim();
        if (s) await pool.query(s);
      }
    },
    async get(sql, ...p) { const r = await pool.query(toPg(sql), p); return r.rows[0]; },
    async all(sql, ...p) { const r = await pool.query(toPg(sql), p); return r.rows; },
    async run(sql, ...p) {
      let q = toPg(sql);
      const isInsert = /^\s*INSERT\s+INTO/i.test(q);
      const isReminder = /reminder_marks/i.test(q);
      if (isInsert && isReminder) q += ' ON CONFLICT DO NOTHING';
      else if (isInsert && !/RETURNING/i.test(q)) q += ' RETURNING id';
      const r = await pool.query(q, p);
      return { id: r.rows && r.rows[0] ? Number(r.rows[0].id) : undefined, changes: r.rowCount };
    },
    async ping() { await pool.query('SELECT 1'); },
  };
} else {
  const { DatabaseSync } = require('node:sqlite');
  const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'barberia.db');
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const sdb = new DatabaseSync(DB_PATH);
  db = {
    kind: 'sqlite',
    async exec(sql) { sdb.exec(sql); },
    async get(sql, ...p) { return sdb.prepare(sql).get(...p); },
    async all(sql, ...p) { return sdb.prepare(sql).all(...p); },
    async run(sql, ...p) {
      const r = sdb.prepare(sql).run(...p);
      return { id: r.lastInsertRowid !== undefined ? Number(r.lastInsertRowid) : undefined, changes: r.changes };
    },
    async ping() { sdb.prepare('SELECT 1').get(); },
  };
}

// ---------- Esquema ----------
// Mismas tablas en los dos motores. La única diferencia es el id:
// SQLite: INTEGER PRIMARY KEY AUTOINCREMENT — Postgres: SERIAL PRIMARY KEY.
// CAST(COUNT(*) AS INTEGER) se usa en los conteos para que Postgres no
// devuelva el total como texto (bigint).
const SCHEMA_COMMON = `
CREATE TABLE IF NOT EXISTS shops (
  slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, phone TEXT DEFAULT '',
  address TEXT DEFAULT '', open_days TEXT NOT NULL DEFAULT '[1,2,3,4,5,6]',
  open_time TEXT NOT NULL DEFAULT '09:00', close_time TEXT NOT NULL DEFAULT '20:00',
  slot_minutes INTEGER NOT NULL DEFAULT 30, booking_window_days INTEGER NOT NULL DEFAULT 90,
  min_lead_hours INTEGER NOT NULL DEFAULT 0, deposit_percent INTEGER NOT NULL DEFAULT 0,
  cancellation_hours INTEGER NOT NULL DEFAULT 24, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  username TEXT NOT NULL, display_name TEXT NOT NULL, phone TEXT DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('dueno','barbero','cliente')),
  barber_id INTEGER, password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
  created_at TEXT NOT NULL, UNIQUE (shop_id, username)
);
CREATE TABLE IF NOT EXISTS services (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, description TEXT DEFAULT '', price_cents INTEGER NOT NULL,
  duration_minutes INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS barbers (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, specialty TEXT DEFAULT '', active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS bookings (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  service_id INTEGER NOT NULL, barber_id INTEGER NOT NULL,
  client_name TEXT NOT NULL, client_phone TEXT DEFAULT '', user_id INTEGER,
  date TEXT NOT NULL, start_time TEXT NOT NULL, duration_minutes INTEGER NOT NULL,
  price_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pendiente',
  notes TEXT DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_blocks (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  barber_id INTEGER, date TEXT DEFAULT '', weekday INTEGER,
  start_time TEXT DEFAULT '', end_time TEXT DEFAULT '', reason TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  booking_id INTEGER NOT NULL, kind TEXT NOT NULL, method TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, tip_cents INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, price_cents INTEGER NOT NULL, stock INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS product_sales (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  product_id INTEGER NOT NULL, qty INTEGER NOT NULL, total_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS packages (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL, price_cents INTEGER NOT NULL, sessions INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS client_packages (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  client_name TEXT NOT NULL, package_id INTEGER NOT NULL, sessions_left INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS waitlist (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  client_name TEXT NOT NULL, client_phone TEXT DEFAULT '', date TEXT NOT NULL,
  service_id INTEGER, barber_id INTEGER, status TEXT NOT NULL DEFAULT 'esperando',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reminder_marks (
  booking_id INTEGER NOT NULL, kind TEXT NOT NULL, sent_at TEXT NOT NULL,
  UNIQUE (booking_id, kind)
);
CREATE TABLE IF NOT EXISTS audit_log (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  user_id INTEGER, action TEXT NOT NULL, detail TEXT DEFAULT '', created_at TEXT NOT NULL
);
`;
async function initSchema() {
  // Cada tabla necesita su id como primera columna; se construye el DDL
  // anteponiendo la definición de id a cada CREATE TABLE del esquema común.
  const idDef = USE_PG ? 'id SERIAL PRIMARY KEY, ' : 'id INTEGER PRIMARY KEY AUTOINCREMENT, ';
  const ddl = SCHEMA_COMMON.replace(
    /CREATE TABLE IF NOT EXISTS (\w+) \(\n/g,
    (m, t) => `CREATE TABLE IF NOT EXISTS ${t} (\n  ${idDef}`
  );
  await db.exec(USE_PG ? ddl : 'PRAGMA foreign_keys = ON;\n' + ddl);
  // Red de seguridad anti-duplicados: mismo barbero, misma fecha y misma
  // hora de inicio no puede repetirse mientras la cita siga activa. Las
  // canceladas y las de no llegó quedan fuera, así que ese hueco se libera.
  // Si la base ya trae duplicados viejos, el índice no se crea y se avisa
  // en el log, pero el servidor sigue arrancando (el candado de arriba ya
  // evita que se creen más).
  try {
    await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_no_dup ON bookings (shop_id, barber_id, date, start_time) WHERE status NOT IN ('cancelada', 'no_llego')`);
  } catch (e) { console.error('No se pudo crear el índice anti-duplicados:', e.message); }
}

const nowIso = () => new Date().toISOString();
const money = (cents) => (cents / 100).toFixed(2);

// ---------- Datos semilla (DE PRUEBA, verificados en la v4 de Muse) ----------
// Barbería Axel (Prueba), Lun-Sáb 09:00-20:00, slot 30 min, ventana 90 días.
// 5 servicios y 3 barberos de prueba. Sin reservas reales: la copia nace vacía
// de citas, como debe ser para un barbero cliente nuevo.
async function seed() {
  const row = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS c FROM shops');
  if (row && row.c > 0) return;
  const r = await db.run(`INSERT INTO shops (slug,name,phone,address,open_days,open_time,close_time,
    slot_minutes,booking_window_days,min_lead_hours,deposit_percent,cancellation_hours,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'axel-prueba', 'Barbería Axel (Prueba)', '+52 55 1234 5678',
    'Av. Prueba 123, Ciudad de México', '[1,2,3,4,5,6]', '09:00', '20:00', 30, 90, 0, 0, 24, nowIso());
  const shopId = Number(r.id);
  const svc = async (name, desc, price, dur) =>
    db.run('INSERT INTO services (shop_id,name,description,price_cents,duration_minutes) VALUES (?,?,?,?,?)', shopId, name, desc, price, dur);
  await svc('Barba y perfilado', 'Perfilado, navaja y aceite para barba.', 12000, 30);
  await svc('Fade / Degradado', 'Degradado preciso, ideal para un look moderno.', 20000, 40);
  await svc('Corte + Barba', 'Corte completo más arreglo y perfilado de barba.', 25000, 45);
  await svc('Corte clásico', 'Corte tradicional con tijera y máquina, acabado limpio.', 18000, 30);
  await svc('Corte niño', 'Corte para niños, con paciencia y estilo.', 15000, 30);
  const brb = async (name, spec) =>
    db.run('INSERT INTO barbers (shop_id,name,specialty) VALUES (?,?,?)', shopId, name, spec);
  await brb('Carlos', 'Fade y degradados');
  await brb('Luis', 'Corte clásico');
  await brb('Diego', 'Barba y perfilado');
  console.log('Seed: barbería de prueba creada (slug axel-prueba). Crea el dueño con POST /api/setup');
}

// ---------- Barbería vacía solo para pruebas duras (slug prueba-1) ----------
// OJO: seed() solo corre cuando NO hay ninguna barbería, así que en la nube
// (donde axel-prueba ya existe en Supabase) un segundo slug puesto en seed()
// nunca aparecería. Por eso esto corre en cada arranque y solo agrega
// prueba-1 si todavía no existe, sin tocar axel-prueba ni sus datos.
// Nace totalmente vacía: sin servicios, sin barberos y sin citas, para que
// Axel pruebe fuerte ahí sin revolver su barbería real.
async function ensureTestShop() {
  if (await shopBySlug('prueba-1')) return;
  await db.run(`INSERT INTO shops (slug,name,phone,address,open_days,open_time,close_time,
    slot_minutes,booking_window_days,min_lead_hours,deposit_percent,cancellation_hours,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'prueba-1', 'Barbería Prueba 1 — solo pruebas', '',
    '', '[1,2,3,4,5,6]', '09:00', '20:00', 30, 90, 0, 0, 24, nowIso());
  console.log('Barbería de pruebas creada (slug prueba-1, vacía). Crea su dueño en /setup.html con slug prueba-1');
}

// ---------- Utilidades ----------
async function shopBySlug(slug) {
  return (await db.get('SELECT * FROM shops WHERE slug=?', slug)) || null;
}
function shopPublic(s) {
  return { ...s, open_days: JSON.parse(s.open_days) };
}
async function audit(shopId, userId, action, detail = '') {
  await db.run('INSERT INTO audit_log (shop_id,user_id,action,detail,created_at) VALUES (?,?,?,?,?)',
    shopId, userId, action, detail, nowIso());
}
function toMin(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }
function overlaps(aStart, aEnd, bStart, bEnd) { return aStart < bEnd && bStart < aEnd; }
// Hora de la barbería (Monterrey). El servidor en Render corre en UTC, así
// que usar su hora local mentía 6 horas: una cita de hoy a las 10:00 se veía
// como pasada (o futura) según la hora del servidor, no la del cliente.
const SHOP_TZ = 'America/Monterrey';
function shopNow() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return { todayStr: `${get('year')}-${get('month')}-${get('day')}`, nowMin: Number(get('hour')) * 60 + Number(get('minute')) };
}
// Candado en memoria por barbería: las reservas de una misma barbería se
// revisan e insertan de una en una. Sin esto, 10 peticiones a la vez leían
// el hueco como libre antes de que ninguna insertara, y se duplicaban (o
// se perdían al chocar). Render corre una sola instancia, así que basta;
// el índice único de abajo es la red de seguridad entre procesos.
const bookingLocks = new Map();
function withBookingLock(key, fn) {
  const prev = bookingLocks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  bookingLocks.set(key, run.catch(() => {}));
  return run;
}
function isDupError(e) {
  const msg = String((e && e.message) || e || '');
  return (e && e.code === '23505') || /duplicate key|UNIQUE constraint|UNIQUE constraint failed/i.test(msg);
}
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
async function slotFree(shop, date, barberId, startMin, endMin) {
  const blocks = await db.all('SELECT * FROM schedule_blocks WHERE shop_id=?', shop.id);
  for (const b of blocks) if (blockCovers(b, date, barberId, startMin, endMin)) return { ok: false, reason: `Horario bloqueado${b.reason ? ' (' + b.reason + ')' : ''}` };
  const busy = await db.all(`SELECT * FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND status NOT IN ('cancelada','no_llego')`, shop.id, barberId, date);
  for (const bk of busy) {
    const s = toMin(bk.start_time), e = s + bk.duration_minutes;
    if (overlaps(startMin, endMin, s, e)) return { ok: false, reason: 'Esa hora ya está ocupada' };
  }
  return { ok: true };
}
function validateBookingDate(shop, date, startTime, opts = {}) {
  const { todayStr, nowMin } = shopNow();
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Fecha inválida';
  if (startTime && !isTime(startTime)) return 'Hora inválida';
  if (date < todayStr) return 'No se puede reservar en una fecha pasada';
  const base = new Date(todayStr + 'T12:00:00'); base.setDate(base.getDate() + shop.booking_window_days);
  const maxStr = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
  if (date > maxStr) return `Solo se puede reservar hasta ${shop.booking_window_days} días adelante`;
  const weekday = new Date(date + 'T12:00:00').getDay();
  if (!JSON.parse(shop.open_days).includes(weekday)) return 'Ese día la barbería está cerrada';
  if (date === todayStr && opts.checkPastTime !== false) {
    // Antes solo se revisaba la fecha, no la hora: hoy a las 09:00 se podía
    // reservar a las 12:00 porque min_lead_hours es 0. Ahora la hora pasada
    // siempre se rechaza, y la anticipación mínima se respeta cuando existe.
    if (toMin(startTime) <= nowMin) return 'Esa hora ya pasó, elige una hora futura';
    if (shop.min_lead_hours > 0 && toMin(startTime) - nowMin < shop.min_lead_hours * 60) return `Reserva con al menos ${shop.min_lead_hours} h de anticipación`;
  }
  return null;
}
// Crea una reserva de forma atómica: revisar el hueco e insertar van dentro
// del candado de la barbería, así que dos peticiones a la vez no pueden ver
// el mismo hueco libre. Si aun así la base choca (índice único), se devuelve
// 409 en vez de 500: la cita no se pierde, solo se avisa que ya está ocupada.
async function createBooking(shop, { serviceId, barberId, clientName, clientPhone, date, startTime, notes, userId, auditAction, auditUserId }) {
  return withBookingLock(`shop:${shop.id}`, async () => {
    const svc = await db.get('SELECT * FROM services WHERE id=? AND shop_id=?', serviceId, shop.id);
    if (!svc || svc.active === 0) return { ok: false, status: 400, error: 'Servicio no encontrado' };
    const brb = await db.get('SELECT * FROM barbers WHERE id=? AND shop_id=?', barberId, shop.id);
    if (!brb || brb.active === 0) return { ok: false, status: 400, error: 'Barbero no encontrado' };
    const startMin = toMin(startTime), endMin = startMin + svc.duration_minutes;
    if (startMin < toMin(shop.open_time) || endMin > toMin(shop.close_time)) return { ok: false, status: 400, error: 'Fuera del horario de la barbería' };
    // Reintento idempotente: si esta misma persona ya tiene una cita activa
    // en ese mismo hueco (mismo barbero, fecha, hora, nombre y teléfono),
    // no se crea otra ni se devuelve error: se devuelve la cita que ya
    // existe. Así, si la primera respuesta se perdió en la red y el cliente
    // reintenta, no duplica ni ve un 409 confuso.
    if ((clientPhone || '').trim()) {
      const existing = await db.get(`SELECT * FROM bookings WHERE shop_id=? AND barber_id=? AND date=? AND start_time=? AND client_name=? AND client_phone=? AND status NOT IN ('cancelada','no_llego')`, shop.id, barberId, date, startTime, clientName, clientPhone);
      if (existing) return { ok: true, id: Number(existing.id), already: true };
    }
    const free = await slotFree(shop, date, barberId, startMin, endMin);
    if (!free.ok) return { ok: false, status: 409, error: free.reason };
    try {
      const r = await db.run(`INSERT INTO bookings (shop_id,service_id,barber_id,client_name,client_phone,user_id,date,start_time,duration_minutes,price_cents,status,notes,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,'pendiente',?,?)`, shop.id, serviceId, barberId, clientName, clientPhone || '', userId || null, date, startTime, svc.duration_minutes, svc.price_cents, notes || '', nowIso());
      // El registro de auditoría no debe tumbar la reserva: si falla, se
      // avisa en el log y la cita queda creada igual.
      if (auditAction) { try { await audit(shop.id, auditUserId || null, auditAction, `${clientName} ${date} ${startTime}`); } catch (e) { console.error('Audit falló, reserva creada igual:', e.message); } }
      return { ok: true, id: Number(r.id) };
    } catch (e) {
      if (isDupError(e)) return { ok: false, status: 409, error: 'Esa hora ya está ocupada' };
      throw e;
    }
  });
}
async function availability(shop, date) {
  const services = await db.all('SELECT * FROM services WHERE shop_id=? AND active=1', shop.id);
  const barbers = await db.all('SELECT * FROM barbers WHERE shop_id=? AND active=1', shop.id);
  // Hoy, las horas ya pasadas (y las que no cumplen la anticipación mínima)
  // ni siquiera se ofrecen: antes salían como libres y al confirmar daban
  // error, o peor, dejaban reservar en el pasado.
  const { todayStr, nowMin } = shopNow();
  const leadMin = shop.min_lead_hours > 0 ? shop.min_lead_hours * 60 : 0;
  const slots = [];
  const start = toMin(shop.open_time), end = toMin(shop.close_time);
  for (let t = start; t + shop.slot_minutes <= end; t += shop.slot_minutes) {
    if (date === todayStr && (t <= nowMin || t - nowMin < leadMin)) continue;
    const hh = String(Math.floor(t / 60)).padStart(2, '0'), mm = String(t % 60).padStart(2, '0');
    slots.push(`${hh}:${mm}`);
  }
  // Por cada barbero y hora, marca si está libre (sin citas ni bloqueos).
  const free = {};
  for (const b of barbers) {
    free[b.id] = [];
    for (const s of slots) {
      const f = await slotFree(shop, date, b.id, toMin(s), toMin(s) + shop.slot_minutes);
      if (f.ok) free[b.id].push(s);
    }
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
  let payload;
  try { payload = jwt.verify(token, JWT_SECRET); }
  catch { return res.status(401).json({ ok: false, error: 'Sesión inválida' }); }
  // La sesión solo vale para su propia barbería y mientras el usuario
  // siga activo: una cuenta desactivada por el dueño no puede seguir
  // entrando con un token viejo, y un token de otra barbería no abre esta.
  db.get('SELECT * FROM users WHERE id=?', payload.id).then((u) => {
    if (!u || !u.active) return res.status(401).json({ ok: false, error: 'Sesión inválida' });
    if (req.params.slug && payload.slug !== req.params.slug) return res.status(403).json({ ok: false, error: 'Sin permiso' });
    req.user = payload; next();
  }).catch(next);
}
// Validadores comunes (el servidor es la fuente de verdad; el panel solo
// muestra estos mensajes en español, nunca un genérico).
function isTime(t) { return typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t); }
function isPhone(p) { return typeof p === 'string' && /^\d{10}$/.test(p.replace(/[\s-]/g, '')); }
function isInt(v, min, max) { return Number.isInteger(v) && v >= min && v <= max; }
function requireRole(...roles) {
  return (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ ok: false, error: 'Sin permiso' }));
}
// Envoltorio para rutas async: un error de base de datos responde 500 en
// español en vez de dejar la petición colgada.
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ----- Setup: primera cuenta de dueño (solo si la barbería no tiene usuarios) -----
app.post('/api/setup', ah(async (req, res) => {
  const { slug, username, password, displayName } = req.body || {};
  const shop = await shopBySlug(slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const count = await db.get('SELECT CAST(COUNT(*) AS INTEGER) AS c FROM users WHERE shop_id=?', shop.id);
  if (count.c > 0) return res.status(400).json({ ok: false, error: 'Ya existe una cuenta de dueño' });
  if (!username || !(username || '').trim() || !password || password.length < 6) return res.status(400).json({ ok: false, error: 'Usuario y contraseña (mín. 6 caracteres)' });
  const hash = bcrypt.hashSync(password, 10);
  const r = await db.run('INSERT INTO users (shop_id,username,display_name,role,password_hash,created_at) VALUES (?,?,?,?,?,?)',
    shop.id, (username || '').trim(), (displayName || '').trim() || (username || '').trim(), 'dueno', hash, nowIso());
  await audit(shop.id, Number(r.id), 'setup_dueno', username);
  res.json({ ok: true, message: 'Cuenta de dueño creada. Ya puedes entrar al panel.' });
}));

// ----- Login con bloqueo 15 min tras 5 intentos fallidos -----
app.post('/api/:slug/login', ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { username, password } = req.body || {};
  const u = await db.get('SELECT * FROM users WHERE shop_id=? AND username=?', shop.id, username);
  if (!u || !u.active) return res.status(401).json({ ok: false, error: 'Usuario o contraseña incorrectos' });
  if (u.locked_until && new Date(u.locked_until) > new Date())
    return res.status(423).json({ ok: false, error: 'Cuenta bloqueada 15 minutos por intentos fallidos' });
  if (!bcrypt.compareSync(password || '', u.password_hash)) {
    const fails = u.failed_attempts + 1;
    const locked = fails >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    await db.run('UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?', fails, locked, u.id);
    return res.status(401).json({ ok: false, error: 'Usuario o contraseña incorrectos' });
  }
  await db.run('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?', u.id);
  const token = jwt.sign({ id: u.id, shopId: shop.id, slug: shop.slug, username: u.username, role: u.role, barberId: u.barber_id, displayName: u.display_name, phone: u.phone || '' }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ ok: true, token, user: { id: u.id, username: u.username, displayName: u.display_name, role: u.role, barberId: u.barber_id, phone: u.phone || '' } });
}));

// ----- Registro de Cliente final -----
app.post('/api/:slug/register', ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { username, password, displayName, phone } = req.body || {};
  if (!username || !(username || '').trim() || (username || '').trim().length < 3) return res.status(400).json({ ok: false, error: 'El usuario debe tener al menos 3 caracteres' });
  if (!password || password.length < 6) return res.status(400).json({ ok: false, error: 'La contraseña debe tener al menos 6 caracteres' });
  if (phone && !isPhone(phone)) return res.status(400).json({ ok: false, error: 'El WhatsApp debe tener 10 dígitos' });
  const uname = (username || '').trim();
  const exists = await db.get('SELECT id FROM users WHERE shop_id=? AND username=?', shop.id, uname);
  if (exists) return res.status(400).json({ ok: false, error: 'Ese usuario ya existe' });
  let r;
  try {
    r = await db.run('INSERT INTO users (shop_id,username,display_name,phone,role,password_hash,created_at) VALUES (?,?,?,?,?,?,?)',
      shop.id, uname, (displayName || '').trim() || uname, (phone || '').replace(/[\s-]/g, ''), 'cliente', bcrypt.hashSync(password, 10), nowIso());
  } catch (e) {
    if (isDupError(e)) return res.status(400).json({ ok: false, error: 'Ese usuario ya existe' });
    throw e;
  }
  const dname = (displayName || '').trim() || uname;
  const token = jwt.sign({ id: Number(r.id), shopId: shop.id, slug: shop.slug, username: uname, role: 'cliente', barberId: null, displayName: dname, phone: (phone || '').replace(/[\s-]/g, '') }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ ok: true, token, user: { id: Number(r.id), username: uname, displayName: dname, role: 'cliente', phone: (phone || '').replace(/[\s-]/g, '') } });
}));

// ----- Página pública: datos de la barbería + disponibilidad -----
app.get('/api/public/:slug', ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  res.json({ ok: true, shop: shopPublic(shop) });
}));
app.get('/api/public/:slug/availability', ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const date = req.query.date;
  // Aquí solo se valida la fecha (pasada, cerrada, fuera de ventana): la
  // hora se filtra dentro de availability(), si no hoy entero daría error
  // en cuanto pasara la hora de apertura.
  const err = date ? validateBookingDate(shop, date, shop.open_time, { checkPastTime: false }) : 'Falta fecha';
  if (err) return res.status(400).json({ ok: false, error: err });
  res.json({ ok: true, ...(await availability(shop, date)) });
}));

// ----- Reserva pública (sin login) o como Cliente final -----
app.post('/api/public/:slug/book', ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { serviceId, barberId, clientName, clientPhone, date, startTime, notes } = req.body || {};
  if (!clientName || !(clientName || '').trim() || !serviceId || !barberId || !date || !startTime) return res.status(400).json({ ok: false, error: 'Faltan datos de la reserva' });
  if (!isTime(startTime)) return res.status(400).json({ ok: false, error: 'Hora inválida' });
  if (clientPhone && !isPhone(clientPhone)) return res.status(400).json({ ok: false, error: 'El WhatsApp debe tener 10 dígitos' });
  const err = validateBookingDate(shop, date, startTime);
  if (err) return res.status(400).json({ ok: false, error: err });
  const r = await createBooking(shop, { serviceId, barberId, clientName, clientPhone, date, startTime, notes, auditAction: 'reserva_publica' });
  if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error });
  res.json({ ok: true, id: r.id, message: 'Reserva creada. Te esperamos.' });
}));

// ----- Panel (autenticado) -----
app.get('/api/:slug/shop', auth, ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop || req.user.shopId !== shop.id) return res.status(403).json({ ok: false, error: 'Sin permiso' });
  const all = (sql, ...p) => db.all(sql, shop.id, ...p);
  // Datos del usuario actual desde la base (la sesión guardada puede ser
  // anterior al campo phone): así Reservar puede prellenar nombre/teléfono.
  const meRow = await db.get('SELECT id,username,display_name,phone,role,barber_id FROM users WHERE id=? AND shop_id=?', req.user.id, shop.id);
  const me = meRow ? { id: meRow.id, username: meRow.username, displayName: meRow.display_name, phone: meRow.phone || '', role: meRow.role, barberId: meRow.barber_id } : null;
  const isMine = (b) => {
    if (b.user_id === req.user.id) return true;
    // Reserva anterior sin user_id (p. ej. hecha desde la página pública):
    // solo es suya si coinciden nombre Y teléfono guardado.
    return !b.user_id && me && b.client_name === me.displayName && me.phone && b.client_phone === me.phone;
  };
  let bookings = await all('SELECT * FROM bookings WHERE shop_id=? ORDER BY date, start_time');
  if (req.user.role === 'barbero') bookings = bookings.filter((b) => b.barber_id === req.user.barberId);
  if (req.user.role === 'cliente') bookings = bookings.filter(isMine);
  res.json({
    ok: true, shop: shopPublic(shop), me,
    services: await all('SELECT * FROM services WHERE shop_id=?'),
    barbers: await all('SELECT * FROM barbers WHERE shop_id=?'),
    bookings, blocks: await all('SELECT * FROM schedule_blocks WHERE shop_id=?'),
    products: await all('SELECT * FROM products WHERE shop_id=?'),
    packages: await all('SELECT * FROM packages WHERE shop_id=?'),
    waitlist: await all('SELECT * FROM waitlist WHERE shop_id=?'),
    payments: await all('SELECT * FROM payments WHERE shop_id=?'),
    remindersSent: await db.all('SELECT rm.booking_id, rm.kind FROM reminder_marks rm JOIN bookings b ON b.id=rm.booking_id WHERE b.shop_id=?', shop.id),
    users: req.user.role === 'dueno' ? await all('SELECT id,username,display_name,phone,role,barber_id,active,created_at FROM users WHERE shop_id=?') : [],
  });
}));

// Horarios bloqueados (solo dueño)
app.post('/api/:slug/blocks', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { barberId, date, weekday, startTime, endTime, reason } = req.body || {};
  if (!date && weekday === undefined && weekday === null) return res.status(400).json({ ok: false, error: 'Indica fecha, día de semana o diario' });
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < shopNow().todayStr)) return res.status(400).json({ ok: false, error: 'Fecha de bloqueo inválida o pasada' });
  if (weekday !== undefined && weekday !== null && !isInt(weekday, 0, 6)) return res.status(400).json({ ok: false, error: 'Día de semana inválido' });
  if ((startTime && !isTime(startTime)) || (endTime && !isTime(endTime))) return res.status(400).json({ ok: false, error: 'Hora de bloqueo inválida' });
  if (startTime && endTime && toMin(endTime) <= toMin(startTime)) return res.status(400).json({ ok: false, error: 'La hora de fin debe ser después de la de inicio' });
  if (barberId) { const b = await db.get('SELECT * FROM barbers WHERE id=? AND shop_id=? AND active=1', barberId, shop.id); if (!b) return res.status(400).json({ ok: false, error: 'Barbero no encontrado' }); }
  const r = await db.run('INSERT INTO schedule_blocks (shop_id,barber_id,date,weekday,start_time,end_time,reason,created_at) VALUES (?,?,?,?,?,?,?,?)',
    shop.id, barberId || null, date || '', weekday ?? null, startTime || '', endTime || '', reason || '', nowIso());
  // Aviso: citas ya reservadas dentro del bloqueo (NO se cancelan solas).
  let conflicts = 0;
  const bookings = await db.all('SELECT * FROM bookings WHERE shop_id=? AND status NOT IN (\'cancelada\',\'no_llego\')', shop.id);
  for (const b of bookings) {
    const blk = { barber_id: barberId || null, date: date || '', weekday: weekday ?? null, start_time: startTime || '', end_time: endTime || '' };
    if (blockCovers(blk, b.date, b.barber_id, toMin(b.start_time), toMin(b.start_time) + b.duration_minutes)) conflicts++;
  }
  await audit(shop.id, req.user.id, 'crear_bloqueo', `${date || 'semanal/diario'} ${startTime || ''}-${endTime || ''} ${reason || ''} (${conflicts} citas afectadas)`);
  res.json({ ok: true, id: Number(r.id), conflictCount: conflicts });
}));
app.delete('/api/:slug/blocks/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  await db.run('DELETE FROM schedule_blocks WHERE id=? AND shop_id=?', req.params.id, shop.id);
  await audit(shop.id, req.user.id, 'borrar_bloqueo', `bloqueo ${req.params.id}`);
  res.json({ ok: true });
}));

// Reservas del panel (dueño/barbero/cliente según rol)
app.post('/api/:slug/bookings', auth, ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  let { serviceId, barberId, clientName, clientPhone, date, startTime, notes } = req.body || {};
  // Cliente final: si el formulario viene vacío, usa sus datos guardados.
  if (req.user.role === 'cliente') {
    if (!clientName) clientName = req.user.displayName || '';
    if (!clientPhone) clientPhone = req.user.phone || '';
  }
  // El barbero solo reserva en su propia agenda.
  if (req.user.role === 'barbero' && Number(barberId) !== Number(req.user.barberId)) return res.status(403).json({ ok: false, error: 'Solo puedes reservar en tu agenda' });
  if (!clientName || !(clientName || '').trim() || !serviceId || !barberId || !date || !startTime) return res.status(400).json({ ok: false, error: 'Faltan datos de la reserva' });
  if (!isTime(startTime)) return res.status(400).json({ ok: false, error: 'Hora inválida' });
  if (clientPhone && !isPhone(clientPhone)) return res.status(400).json({ ok: false, error: 'El WhatsApp debe tener 10 dígitos' });
  const err = validateBookingDate(shop, date, startTime);
  if (err) return res.status(400).json({ ok: false, error: err });
  const r = await createBooking(shop, { serviceId, barberId, clientName, clientPhone, date, startTime, notes, userId: req.user.role === 'cliente' ? req.user.id : null });
  if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error });
  res.json({ ok: true, id: r.id });
}));
app.patch('/api/:slug/bookings/:id', auth, ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const b = await db.get('SELECT * FROM bookings WHERE id=? AND shop_id=?', req.params.id, shop.id);
  if (!b) return res.status(404).json({ ok: false, error: 'Reserva no encontrada' });
  if (req.user.role === 'barbero' && b.barber_id !== req.user.barberId) return res.status(403).json({ ok: false, error: 'No es tu agenda' });
  if (req.user.role === 'cliente') {
    const meRow = await db.get('SELECT display_name,phone FROM users WHERE id=? AND shop_id=?', req.user.id, shop.id);
    const mine = b.user_id === req.user.id || (!b.user_id && meRow && b.client_name === meRow.display_name && meRow.phone && b.client_phone === meRow.phone);
    if (!mine) return res.status(403).json({ ok: false, error: 'No es tu reserva' });
  }
  const { status } = req.body || {};
  if (!['pendiente', 'confirmada', 'atendida', 'cancelada', 'no_llego'].includes(status)) return res.status(400).json({ ok: false, error: 'Estado inválido' });
  // El cliente final solo puede cancelar su propia cita; marcarla como
  // atendida o confirmada es trabajo del dueño o del barbero.
  if (req.user.role === 'cliente' && status !== 'cancelada') return res.status(403).json({ ok: false, error: 'Solo puedes cancelar tu cita' });
  await db.run('UPDATE bookings SET status=? WHERE id=?', status, b.id);
  await audit(shop.id, req.user.id, 'cambiar_estado_reserva', `#${b.id} -> ${status}`);
  res.json({ ok: true });
}));
app.delete('/api/:slug/bookings/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  // Borrar de verdad: la cita, sus pagos y sus recordatorios, para que
  // no queden sueltos en Reportes. Solo el dueño puede hacerlo.
  await db.run('DELETE FROM payments WHERE booking_id=? AND shop_id=?', req.params.id, shop.id);
  await db.run('DELETE FROM reminder_marks WHERE booking_id=?', req.params.id);
  await db.run('DELETE FROM bookings WHERE id=? AND shop_id=?', req.params.id, shop.id);
  res.json({ ok: true });
}));

// Pagos manuales (efectivo/tarjeta/transferencia, anticipo, propina, reembolso)
app.post('/api/:slug/payments', auth, requireRole('dueno', 'barbero'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { bookingId, kind, method, amountCents, tipCents } = req.body || {};
  if (!['anticipo', 'pago', 'reembolso'].includes(kind)) return res.status(400).json({ ok: false, error: 'Tipo de pago inválido' });
  if (!['efectivo', 'tarjeta', 'transferencia'].includes(method || 'efectivo')) return res.status(400).json({ ok: false, error: 'Método de pago inválido' });
  if (!isInt(amountCents, 1, 100000000)) return res.status(400).json({ ok: false, error: 'El monto debe ser mayor a $0' });
  if (tipCents !== undefined && !isInt(tipCents, 0, 100000000)) return res.status(400).json({ ok: false, error: 'La propina no es válida' });
  const bk = await db.get('SELECT * FROM bookings WHERE id=? AND shop_id=?', bookingId, shop.id);
  if (!bk) return res.status(404).json({ ok: false, error: 'Reserva no encontrada' });
  if (req.user.role === 'barbero' && bk.barber_id !== req.user.barberId) return res.status(403).json({ ok: false, error: 'No es tu cita' });
  await db.run('INSERT INTO payments (shop_id,booking_id,kind,method,amount_cents,tip_cents,created_at) VALUES (?,?,?,?,?,?,?)',
    shop.id, bookingId, kind, method || 'efectivo', amountCents || 0, tipCents || 0, nowIso());
  await audit(shop.id, req.user.id, 'pago', `#${bookingId} ${kind} $${money(amountCents || 0)}`);
  res.json({ ok: true });
}));

// Lista de espera: cambiar estado (avisado / reservado / cancelado)
app.patch('/api/:slug/waitlist/:id', auth, requireRole('dueno', 'barbero'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { status } = req.body || {};
  if (!['esperando', 'avisado', 'reservado', 'cancelado'].includes(status)) return res.status(400).json({ ok: false, error: 'Estado inválido' });
  const item = await db.get('SELECT * FROM waitlist WHERE id=? AND shop_id=?', req.params.id, shop.id);
  if (!item) return res.status(404).json({ ok: false, error: 'No encontrado en lista de espera' });
  if (req.user.role === 'barbero' && item.barber_id && item.barber_id !== req.user.barberId) return res.status(403).json({ ok: false, error: 'No es tu lista de espera' });
  await db.run('UPDATE waitlist SET status=? WHERE id=? AND shop_id=?', status, req.params.id, shop.id);
  res.json({ ok: true });
}));

// Recordatorios: marcar un recordatorio (24h / 1h) como enviado
app.post('/api/:slug/reminders', auth, requireRole('dueno', 'barbero'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { bookingId, kind } = req.body || {};
  if (!['24h', '1h'].includes(kind)) return res.status(400).json({ ok: false, error: 'Tipo inválido' });
  const b = await db.get('SELECT * FROM bookings WHERE id=? AND shop_id=?', bookingId, shop.id);
  if (!b) return res.status(404).json({ ok: false, error: 'Reserva no encontrada' });
  if (req.user.role === 'barbero' && b.barber_id !== req.user.barberId) return res.status(403).json({ ok: false, error: 'No es tu cita' });
  await db.run('INSERT OR IGNORE INTO reminder_marks (booking_id, kind, sent_at) VALUES (?,?,?)', bookingId, kind, nowIso());
  res.json({ ok: true });
}));

// Lista de espera
app.post('/api/:slug/waitlist', ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop) return res.status(404).json({ ok: false, error: 'Barbería no encontrada' });
  const { clientName, clientPhone, date, serviceId, barberId } = req.body || {};
  if (!clientName || !(clientName || '').trim()) return res.status(400).json({ ok: false, error: 'Pon el nombre del cliente' });
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ ok: false, error: 'Fecha inválida' });
  const dateErr = validateBookingDate(shop, date, shop.open_time, { checkPastTime: false });
  if (dateErr) return res.status(400).json({ ok: false, error: dateErr });
  if (clientPhone && !isPhone(clientPhone)) return res.status(400).json({ ok: false, error: 'El WhatsApp debe tener 10 dígitos' });
  if (serviceId) { const s = await db.get('SELECT * FROM services WHERE id=? AND shop_id=? AND active=1', serviceId, shop.id); if (!s) return res.status(400).json({ ok: false, error: 'Servicio no encontrado' }); }
  if (barberId) { const b = await db.get('SELECT * FROM barbers WHERE id=? AND shop_id=? AND active=1', barberId, shop.id); if (!b) return res.status(400).json({ ok: false, error: 'Barbero no encontrado' }); }
  await db.run('INSERT INTO waitlist (shop_id,client_name,client_phone,date,service_id,barber_id,created_at) VALUES (?,?,?,?,?,?,?)',
    shop.id, (clientName || '').trim(), (clientPhone || '').replace(/[\s-]/g, ''), date, serviceId || null, barberId || null, nowIso());
  res.json({ ok: true });
}));

// Ajustes del dueño (ventana de reserva y anticipación mínima)
app.patch('/api/:slug/settings', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { bookingWindowDays, minLeadHours, openTime, closeTime, depositPercent } = req.body || {};
  if (bookingWindowDays !== undefined && !isInt(bookingWindowDays, 1, 365)) return res.status(400).json({ ok: false, error: 'La ventana de reserva debe ser de 1 a 365 días' });
  if (minLeadHours !== undefined && !isInt(minLeadHours, 0, 72)) return res.status(400).json({ ok: false, error: 'La anticipación mínima debe ser de 0 a 72 horas' });
  if (openTime !== undefined && !isTime(openTime)) return res.status(400).json({ ok: false, error: 'Hora de apertura inválida' });
  if (closeTime !== undefined && !isTime(closeTime)) return res.status(400).json({ ok: false, error: 'Hora de cierre inválida' });
  const open = openTime || shop.open_time, close = closeTime || shop.close_time;
  if (toMin(close) <= toMin(open)) return res.status(400).json({ ok: false, error: 'La hora de cierre debe ser después de la de apertura' });
  if (depositPercent !== undefined && !isInt(depositPercent, 0, 100)) return res.status(400).json({ ok: false, error: 'El anticipo debe ser de 0 a 100%' });
  await db.run('UPDATE shops SET booking_window_days=COALESCE(?,?,booking_window_days), min_lead_hours=COALESCE(?,?,min_lead_hours), open_time=COALESCE(?,?,open_time), close_time=COALESCE(?,?,close_time), deposit_percent=COALESCE(?,?,deposit_percent) WHERE id=?',
    bookingWindowDays ?? null, bookingWindowDays ?? null, minLeadHours ?? null, minLeadHours ?? null, openTime ?? null, openTime ?? null, closeTime ?? null, closeTime ?? null, depositPercent ?? null, depositPercent ?? null, shop.id);
  res.json({ ok: true });
}));

// Servicios / barberos / productos / paquetes (dueño)
app.post('/api/:slug/services', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { name, description, priceCents, durationMinutes } = req.body || {};
  if (!name || !(name || '').trim()) return res.status(400).json({ ok: false, error: 'Pon el nombre del servicio' });
  if (!isInt(priceCents, 0, 100000000)) return res.status(400).json({ ok: false, error: 'El precio no es válido' });
  if (!isInt(durationMinutes, 1, 240)) return res.status(400).json({ ok: false, error: 'La duración debe ser de 1 a 240 minutos' });
  const r = await db.run('INSERT INTO services (shop_id,name,description,price_cents,duration_minutes) VALUES (?,?,?,?,?)', shop.id, (name || '').trim(), description || '', priceCents, durationMinutes);
  res.json({ ok: true, id: Number(r.id) });
}));
app.patch('/api/:slug/services/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { name, description, priceCents, durationMinutes } = req.body || {};
  if (name !== undefined && !(name || '').trim()) return res.status(400).json({ ok: false, error: 'Pon el nombre del servicio' });
  if (priceCents !== undefined && !isInt(priceCents, 0, 100000000)) return res.status(400).json({ ok: false, error: 'El precio no es válido' });
  if (durationMinutes !== undefined && !isInt(durationMinutes, 1, 240)) return res.status(400).json({ ok: false, error: 'La duración debe ser de 1 a 240 minutos' });
  await db.run('UPDATE services SET name=COALESCE(?,?,name), description=COALESCE(?,?,description), price_cents=COALESCE(?,?,price_cents), duration_minutes=COALESCE(?,?,duration_minutes) WHERE id=? AND shop_id=?',
    name ?? null, name ?? null, description ?? null, description ?? null, priceCents ?? null, priceCents ?? null, durationMinutes ?? null, durationMinutes ?? null, req.params.id, shop.id);
  res.json({ ok: true });
}));
app.delete('/api/:slug/services/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  await db.run('UPDATE services SET active=0 WHERE id=? AND shop_id=?', req.params.id, shop.id);
  res.json({ ok: true });
}));
app.post('/api/:slug/barbers', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { name, specialty } = req.body || {};
  if (!name || !(name || '').trim()) return res.status(400).json({ ok: false, error: 'Pon el nombre del barbero' });
  const r = await db.run('INSERT INTO barbers (shop_id,name,specialty) VALUES (?,?,?)', shop.id, (name || '').trim(), specialty || '');
  res.json({ ok: true, id: Number(r.id) });
}));
app.patch('/api/:slug/barbers/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { name, specialty } = req.body || {};
  if (name !== undefined && !(name || '').trim()) return res.status(400).json({ ok: false, error: 'Pon el nombre del barbero' });
  await db.run('UPDATE barbers SET name=COALESCE(?,?,name), specialty=COALESCE(?,?,specialty) WHERE id=? AND shop_id=?',
    name ?? null, name ?? null, specialty ?? null, specialty ?? null, req.params.id, shop.id);
  res.json({ ok: true });
}));
app.delete('/api/:slug/barbers/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  await db.run('UPDATE barbers SET active=0 WHERE id=? AND shop_id=?', req.params.id, shop.id);
  res.json({ ok: true });
}));
app.post('/api/:slug/users', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const { username, password, displayName, role, barberId, phone } = req.body || {};
  if (!['barbero', 'cliente', 'dueno'].includes(role)) return res.status(400).json({ ok: false, error: 'Rol inválido' });
  const user = (username || '').trim();
  if (!user) return res.status(400).json({ ok: false, error: 'Pon un nombre de usuario' });
  if (!password || password.length < 6) return res.status(400).json({ ok: false, error: 'La contraseña debe tener al menos 6 caracteres' });
  if (role === 'barbero' && !barberId) return res.status(400).json({ ok: false, error: 'Elige a qué barbero corresponde este usuario' });
  if (phone && !isPhone(phone)) return res.status(400).json({ ok: false, error: 'El WhatsApp debe tener 10 dígitos' });
  const exists = await db.get('SELECT id FROM users WHERE shop_id=? AND username=?', shop.id, user);
  if (exists) return res.status(400).json({ ok: false, error: `El usuario "${user}" ya existe, elige otro nombre de usuario` });
  try {
    const r = await db.run('INSERT INTO users (shop_id,username,display_name,phone,role,barber_id,password_hash,created_at) VALUES (?,?,?,?,?,?,?,?)',
      shop.id, user, (displayName || '').trim() || user, (phone || '').replace(/[\s-]/g, ''), role, barberId || null, bcrypt.hashSync(password, 10), nowIso());
    res.json({ ok: true, id: Number(r.id) });
  } catch (e) {
    if (isDupError(e)) return res.status(400).json({ ok: false, error: `El usuario "${user}" ya existe, elige otro nombre de usuario` });
    throw e;
  }
}));

// Editar usuario (solo dueño): nombre, teléfono, nivel, a qué barbero
// corresponde, activo/inactivo y nueva contraseña. El usuario (para entrar)
// no se puede cambiar, igual que en la app de Muse.
app.patch('/api/:slug/users/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const target = await db.get('SELECT * FROM users WHERE id=? AND shop_id=?', req.params.id, shop.id);
  if (!target) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
  const { displayName, phone, role, barberId, active, newPassword } = req.body || {};
  const isSelf = Number(target.id) === Number(req.user.id);
  if (!displayName || !(displayName || '').trim()) return res.status(400).json({ ok: false, error: 'Escribe el nombre' });
  if (!['barbero', 'cliente', 'dueno'].includes(role)) return res.status(400).json({ ok: false, error: 'Rol inválido' });
  if (role === 'barbero' && !barberId) return res.status(400).json({ ok: false, error: 'Elige a qué barbero corresponde este usuario' });
  if (role === 'barbero') {
    const brb = await db.get('SELECT id FROM barbers WHERE id=? AND shop_id=? AND active=1', barberId, shop.id);
    if (!brb) return res.status(400).json({ ok: false, error: 'Ese barbero no existe' });
  }
  if (phone && !isPhone(phone)) return res.status(400).json({ ok: false, error: 'El WhatsApp debe tener 10 dígitos' });
  if (newPassword && newPassword.length < 6) return res.status(400).json({ ok: false, error: 'La nueva contraseña debe tener al menos 6 caracteres' });
  if (isSelf && role !== target.role) return res.status(400).json({ ok: false, error: 'No puedes cambiar tu propio nivel de acceso' });
  if (isSelf && active === false) return res.status(400).json({ ok: false, error: 'No puedes desactivar tu propia cuenta' });
  if (target.role === 'dueno' && role !== 'dueno') {
    const owners = await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS c FROM users WHERE shop_id=? AND role='dueno' AND active=1 AND id<>?`, shop.id, target.id);
    if (owners.c <= 0) return res.status(400).json({ ok: false, error: 'No puedes quitar el nivel de dueño al único dueño' });
  }
  await db.run('UPDATE users SET display_name=?, phone=?, role=?, barber_id=?, active=? WHERE id=? AND shop_id=?',
    (displayName || '').trim(), (phone || '').replace(/[\s-]/g, ''), role, role === 'barbero' ? barberId : null, active === false ? 0 : 1, target.id, shop.id);
  if (newPassword) await db.run('UPDATE users SET password_hash=? WHERE id=? AND shop_id=?', bcrypt.hashSync(newPassword, 10), target.id, shop.id);
  res.json({ ok: true });
}));

// Borrar usuario (solo dueño): se desactiva, no se borra de la base, y sus
// citas quedan como están. No se puede borrar la propia cuenta ni al único dueño.
app.delete('/api/:slug/users/:id', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const target = await db.get('SELECT * FROM users WHERE id=? AND shop_id=?', req.params.id, shop.id);
  if (!target) return res.status(404).json({ ok: false, error: 'Usuario no encontrado' });
  if (Number(target.id) === Number(req.user.id)) return res.status(400).json({ ok: false, error: 'No puedes borrar tu propia cuenta' });
  if (target.role === 'dueno') {
    const owners = await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS c FROM users WHERE shop_id=? AND role='dueno' AND active=1`, shop.id);
    if (owners.c <= 1) return res.status(400).json({ ok: false, error: 'No puedes borrar al único dueño' });
  }
  await db.run('UPDATE users SET active=0 WHERE id=? AND shop_id=?', req.params.id, shop.id);
  res.json({ ok: true });
}));

// Reportes detallados (solo dueño): general, por fecha, por barbero,
// por servicio, ingresos por concepto/método y listas de canceladas/atendidas.
// Los ingresos se atribuyen a la fecha en que se registró el pago.
app.get('/api/:slug/reports', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const from = req.query.from || '2000-01-01';
  const to = req.query.to || '2999-12-31';
  const bookings = await db.all('SELECT * FROM bookings WHERE shop_id=? AND date>=? AND date<=? ORDER BY date, start_time', shop.id, from, to);
  const payments = await db.all('SELECT * FROM payments WHERE shop_id=? AND substr(created_at,1,10)>=? AND substr(created_at,1,10)<=?', shop.id, from, to);
  const sales = await db.all('SELECT ps.*, p.name AS product_name FROM product_sales ps LEFT JOIN products p ON p.id=ps.product_id WHERE ps.shop_id=? AND substr(ps.created_at,1,10)>=? AND substr(ps.created_at,1,10)<=?', shop.id, from, to);
  const services = await db.all('SELECT * FROM services WHERE shop_id=?', shop.id);
  const barbers = await db.all('SELECT * FROM barbers WHERE shop_id=?', shop.id);
  const svcName = (id) => (services.find((s) => s.id === id) || {}).name || '—';
  const brbName = (id) => (barbers.find((b) => b.id === id) || {}).name || '—';
  const bookingById = Object.fromEntries(bookings.map((b) => [b.id, b]));
  const inRange = (d) => d >= from && d <= to;
  const attended = bookings.filter((b) => b.status === 'atendida');
  const cancelled = bookings.filter((b) => b.status === 'cancelada');
  const noShow = bookings.filter((b) => b.status === 'no_llego');
  const pending = bookings.filter((b) => b.status === 'pendiente' || b.status === 'confirmada');
  const paid = payments.filter((p) => p.kind !== 'reembolso');
  const incomeCents = paid.reduce((a, p) => a + p.amount_cents + p.tip_cents, 0);
  const tipsCents = paid.reduce((a, p) => a + (p.tip_cents || 0), 0);
  const refundsCents = payments.filter((p) => p.kind === 'reembolso').reduce((a, p) => a + p.amount_cents, 0);
  const productSalesCents = sales.reduce((a, s) => a + s.total_cents, 0);
  const byBarber = {};
  for (const b of bookings) byBarber[b.barber_id] = (byBarber[b.barber_id] || 0) + 1;
  const payFor = (pred) => payments.filter((p) => p.kind !== 'reembolso' && bookingById[p.booking_id] && pred(bookingById[p.booking_id]));
  const byBarberDetail = barbers.map((br) => {
    const bs = bookings.filter((b) => b.barber_id === br.id);
    const inc = payFor((b) => b.barber_id === br.id).reduce((a, p) => a + p.amount_cents + p.tip_cents, 0);
    return { barberId: br.id, name: br.name, bookings: bs.length, attended: bs.filter((b) => b.status === 'atendida').length, cancelled: bs.filter((b) => b.status === 'cancelada').length, noShow: bs.filter((b) => b.status === 'no_llego').length, incomeCents: inc };
  });
  const byServiceDetail = services.map((sv) => {
    const bs = bookings.filter((b) => b.service_id === sv.id);
    const inc = payFor((b) => b.service_id === sv.id).reduce((a, p) => a + p.amount_cents + p.tip_cents, 0);
    return { serviceId: sv.id, name: sv.name, bookings: bs.length, attended: bs.filter((b) => b.status === 'atendida').length, cancelled: bs.filter((b) => b.status === 'cancelada').length, incomeCents: inc };
  });
  const byDayMap = {};
  for (const b of bookings) {
    byDayMap[b.date] = byDayMap[b.date] || { date: b.date, bookings: 0, attended: 0, cancelled: 0, noShow: 0, incomeCents: 0 };
    byDayMap[b.date].bookings++;
    if (b.status === 'atendida') byDayMap[b.date].attended++;
    if (b.status === 'cancelada') byDayMap[b.date].cancelled++;
    if (b.status === 'no_llego') byDayMap[b.date].noShow++;
  }
  for (const p of paid) {
    const d = String(p.created_at || '').slice(0, 10);
    if (inRange(d)) { byDayMap[d] = byDayMap[d] || { date: d, bookings: 0, attended: 0, cancelled: 0, noShow: 0, incomeCents: 0 }; byDayMap[d].incomeCents += p.amount_cents + p.tip_cents; }
  }
  const byDay = Object.values(byDayMap).sort((a, b) => a.date.localeCompare(b.date));
  const byMethod = {};
  for (const p of paid) { byMethod[p.method] = byMethod[p.method] || { method: p.method, count: 0, amountCents: 0, tipsCents: 0 }; byMethod[p.method].count++; byMethod[p.method].amountCents += p.amount_cents; byMethod[p.method].tipsCents += p.tip_cents || 0; }
  const byKind = {};
  for (const p of payments) { byKind[p.kind] = byKind[p.kind] || { kind: p.kind, count: 0, amountCents: 0 }; byKind[p.kind].count++; byKind[p.kind].amountCents += p.amount_cents; }
  const byProduct = {};
  for (const s of sales) { const n = s.product_name || 'Producto'; byProduct[n] = byProduct[n] || { name: n, qty: 0, totalCents: 0 }; byProduct[n].qty += s.qty; byProduct[n].totalCents += s.total_cents; }
  const detail = (b) => ({ id: b.id, date: b.date, startTime: b.start_time, clientName: b.client_name, clientPhone: b.client_phone, barber: brbName(b.barber_id), service: svcName(b.service_id), priceCents: b.price_cents, status: b.status });
  res.json({ ok: true, from, to, totalBookings: bookings.length, attended: attended.length, noShow: noShow.length, cancelled: cancelled.length, pending: pending.length, incomeCents, tipsCents, refundsCents, productSalesCents, totalWithProductsCents: incomeCents + productSalesCents, paymentsCount: payments.length, avgTicketCents: attended.length ? Math.round(incomeCents / attended.length) : 0, byBarber, byBarberDetail, byServiceDetail, byDay, byMethod: Object.values(byMethod), byKind: Object.values(byKind), byProduct: Object.values(byProduct), cancelledList: cancelled.map(detail), attendedList: attended.map(detail) });
}));

app.get('/api/health', (req, res) => res.json({ ok: true, version: '1.0.0', db: db.kind }));

// Respaldo CSV (solo dueño): reservas + catálogo + bloqueos.
// Con Supabase la base ya no se pierde al redeployar, pero el respaldo
// sigue siendo útil antes de un cambio grande.
app.get('/api/:slug/export', auth, requireRole('dueno'), ah(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  if (!shop || req.user.shopId !== shop.id) return res.status(403).json({ ok: false, error: 'Sin permiso' });
  const csv = (rows) => rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const bookings = await db.all('SELECT id,client_name,client_phone,date,start_time,duration_minutes,price_cents,status,notes FROM bookings WHERE shop_id=? ORDER BY date,start_time', shop.id);
  const services = await db.all('SELECT id,name,price_cents,duration_minutes FROM services WHERE shop_id=?', shop.id);
  const blocks = await db.all('SELECT id,date,weekday,start_time,end_time,reason FROM schedule_blocks WHERE shop_id=?', shop.id);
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
}));
app.get('/', (req, res) => res.redirect('/b/axel-prueba'));
app.get('/b/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Manejador de errores (después de las rutas): un error de base de datos
// responde 500 en español en vez de dejar la petición colgada.
app.use((err, req, res, next) => {
  console.error('Error:', err && err.message);
  if (res.headersSent) return next(err);
  // Un duplicado que se coló por carrera entre dos peticiones no es un
  // error del servidor: es un dato repetido y se dice así.
  if (isDupError(err)) return res.status(400).json({ ok: false, error: 'Ese dato ya existe, revisa que no esté repetido' });
  res.status(500).json({ ok: false, error: 'Error del servidor, inténtalo de nuevo' });
});

// ---------- Arranque ----------
// La base se crea (o se conecta) ANTES de escuchar: si Supabase no responde,
// el servidor no arranca a medias y el error se ve en el log de Render.
(async () => {
  try {
    await db.ping();
    await initSchema();
    await seed();
    await ensureTestShop();
    if (USE_PG) console.log('Base de datos: Postgres (Supabase, DATABASE_URL). Los datos YA NO se pierden al redeployar.');
    else console.log('Base de datos: SQLite local (./data/barberia.db). Sin DATABASE_URL: solo para pruebas locales; en Render free se pierde al redeployar.');
    app.listen(PORT, '0.0.0.0', () => console.log(`BARBERX en http://localhost:${PORT} — reserva pública: /b/axel-prueba — panel: /panel.html`));
  } catch (e) {
    console.error('No se pudo conectar a la base de datos:', e.message);
    if (USE_PG) console.error('Revisa DATABASE_URL en Render (cadena de Supabase) y que el proyecto de Supabase esté activo.');
    process.exit(1);
  }
})();
