// Pruebas de validaciones y accesos — BARBERX (se corre con el servidor en PORT).
// Cubre: acceso entre barberías, token de usuario desactivado, validaciones
// de reservas, pagos, bloques, ajustes, servicios, barberos, usuarios y
// lista de espera. Cada caso espera un estado y un mensaje en español.
const BASE = process.env.BASE_URL || 'http://localhost:3115';
const SLUG = 'axel-prueba';
let fails = 0, total = 0;
function check(name, cond, extra = '') { total++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!cond) fails++; }
async function j(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate()+n); return fmt(d); };
const openDay = (n) => { let d = n; while (new Date(addDays(d)+'T12:00:00').getDay()===0) d++; return addDays(d); };
(async () => {
  // Setup + logins
  let r = await j('POST', '/api/setup', { slug: SLUG, username: 'axelck', password: '123456', displayName: 'Carlos Kuri' });
  check('setup dueño', r.body.ok, `status=${r.status}`);
  const login = await j('POST', `/api/${SLUG}/login`, { username: 'axelck', password: '123456' });
  check('login dueño', login.body.ok && !!login.body.token);
  const T = login.body.token, me = login.body.user.id;
  const barber = await j('POST', `/api/${SLUG}/users`, { username: 'luisuser', displayName: 'Luis', password: '123456', role: 'barbero', barberId: 1 }, T);
  check('crear barbero', barber.body.ok, `status=${barber.status} ${barber.body.error||''}`);
  const barberLogin = await j('POST', `/api/${SLUG}/login`, { username: 'luisuser', password: '123456' });
  const TB = barberLogin.body.token;
  const client = await j('POST', `/api/${SLUG}/register`, { username: 'cliente1', password: '123456', displayName: 'Cliente Uno', phone: '8461137152' });
  check('registro cliente', client.body.ok, `status=${client.status} ${client.body.error||''}`);
  const TC = client.body.token;

  // --- Accesos ---
  r = await j('GET', `/api/${SLUG}/shop`);
  check('sin token -> 401', r.status === 401);
  r = await j('GET', `/api/${SLUG}/shop`, null, 'token-falso');
  check('token falso -> 401', r.status === 401);
  r = await j('GET', `/api/otra-barberia/shop`, null, T);
  check('token de otra barbería -> 403 o 404, no datos', r.status === 403 || r.status === 404, `status=${r.status}`);
  r = await j('GET', `/api/${SLUG}/reports`, null, TB);
  check('barbero no ve reportes -> 403', r.status === 403);
  r = await j('GET', `/api/${SLUG}/reports`, null, TC);
  check('cliente no ve reportes -> 403', r.status === 403);
  r = await j('GET', `/api/${SLUG}/shop`, null, TC);
  check('cliente no ve lista de usuarios', r.body.ok && Array.isArray(r.body.users) && r.body.users.length === 0);
  // Usuario desactivado: su token ya no sirve
  const tmp = await j('POST', `/api/${SLUG}/users`, { username: 'temporal', displayName: 'Temporal', password: '123456', role: 'cliente' }, T);
  const tmpLogin = await j('POST', `/api/${SLUG}/login`, { username: 'temporal', password: '123456' });
  await j('DELETE', `/api/${SLUG}/users/${tmp.body.id}`, null, T);
  r = await j('GET', `/api/${SLUG}/shop`, null, tmpLogin.body.token);
  check('token de usuario desactivado -> 401', r.status === 401, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/login`, { username: 'temporal', password: '123456' });
  check('login de usuario desactivado -> 401', r.status === 401);

  // --- Reservas: validaciones ---
  const d = openDay(2);
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 1, barberId: 1, clientName: 'Ana', clientPhone: '123', date: d, startTime: '10:00' });
  check('teléfono corto en reserva pública -> 400', r.status === 400 && /10 dígitos/.test(r.body.error || ''), `status=${r.status} ${r.body.error||''}`);
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 999, barberId: 1, clientName: 'Ana', clientPhone: '8461137152', date: d, startTime: '10:00' });
  check('servicio inexistente -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 1, barberId: 999, clientName: 'Ana', clientPhone: '8461137152', date: d, startTime: '10:00' });
  check('barbero inexistente -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 1, barberId: 1, clientName: 'Ana', clientPhone: '8461137152', date: d, startTime: '25:99' });
  check('hora inválida -> 400, no 500', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/bookings`, { serviceId: 1, barberId: 1, date: d, startTime: '10:00' }, T);
  check('reserva panel sin nombre -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/bookings`, { serviceId: 1, barberId: 2, clientName: 'X', date: d, startTime: '10:00' }, TB);
  check('barbero reservando para otro barbero -> 403', r.status === 403, `status=${r.status}`);
  const ok = await j('POST', `/api/${SLUG}/bookings`, { serviceId: 1, barberId: 1, clientName: 'Cliente Uno', clientPhone: '8461137152', date: d, startTime: '10:00' }, TC);
  check('cliente reserva OK', ok.body.ok, `status=${ok.status} ${ok.body.error||''}`);
  r = await j('PATCH', `/api/${SLUG}/bookings/${ok.body.id}`, { status: 'atendida' }, TC);
  check('cliente no puede marcar atendida -> 403', r.status === 403, `status=${r.status}`);
  r = await j('PATCH', `/api/${SLUG}/bookings/${ok.body.id}`, { status: 'cancelada' }, TC);
  check('cliente sí puede cancelar su cita', r.body.ok, `status=${r.status} ${r.body.error||''}`);

  // --- Pagos / recordatorios / lista de espera ---
  const ok2 = await j('POST', `/api/${SLUG}/bookings`, { serviceId: 1, barberId: 1, clientName: 'Pago Test', clientPhone: '8461137152', date: d, startTime: '11:00' }, T);
  r = await j('POST', `/api/${SLUG}/payments`, { bookingId: ok2.body.id, kind: 'pago', method: 'efectivo', amountCents: 0 }, T);
  check('pago $0 -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/payments`, { bookingId: 99999, kind: 'pago', method: 'efectivo', amountCents: 20000 }, T);
  check('pago a reserva inexistente -> 404', r.status === 404, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/payments`, { bookingId: ok2.body.id, kind: 'pago', method: 'efectivo', amountCents: 20000 }, TB);
  check('barbero cobra su propia cita', r.body.ok, `status=${r.status} ${r.body.error||''}`);
  r = await j('POST', `/api/${SLUG}/reminders`, { bookingId: ok2.body.id, kind: '24h' }, TC);
  check('cliente no marca recordatorios -> 403', r.status === 403, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/waitlist`, { clientName: '', date: d });
  check('lista de espera sin nombre -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/waitlist`, { clientName: 'Espera', date: '2020-01-01' });
  check('lista de espera fecha pasada -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/waitlist`, { clientName: 'Espera', clientPhone: '8461137152', date: d, serviceId: 1, barberId: 1 });
  check('lista de espera OK', r.body.ok, `status=${r.status} ${r.body.error||''}`);

  // --- Bloques / ajustes / catálogo ---
  r = await j('POST', `/api/${SLUG}/blocks`, { date: d, startTime: '15:00', endTime: '14:00' }, T);
  check('bloqueo fin antes de inicio -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/blocks`, { date: '2020-01-01', startTime: '10:00', endTime: '11:00' }, T);
  check('bloqueo fecha pasada -> 400', r.status === 400, `status=${r.status}`);
  r = await j('PATCH', `/api/${SLUG}/settings`, { bookingWindowDays: 0 }, T);
  check('ventana 0 días -> 400', r.status === 400, `status=${r.status}`);
  r = await j('PATCH', `/api/${SLUG}/settings`, { openTime: '20:00', closeTime: '09:00' }, T);
  check('cierre antes de apertura -> 400', r.status === 400, `status=${r.status}`);
  r = await j('PATCH', `/api/${SLUG}/settings`, { depositPercent: 150 }, T);
  check('anticipo 150% -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/services`, { name: '', priceCents: 10000, durationMinutes: 30 }, T);
  check('servicio sin nombre -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/services`, { name: 'Test', priceCents: -5, durationMinutes: 30 }, T);
  check('servicio precio negativo -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/services`, { name: 'Test', priceCents: 10000, durationMinutes: 0 }, T);
  check('servicio duración 0 -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/barbers`, { name: '' }, T);
  check('barbero sin nombre -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/register`, { username: 'ab', password: '123456', displayName: 'Corto' });
  check('registro usuario de 2 caracteres -> 400', r.status === 400, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/register`, { username: 'cliente1', password: '123456', displayName: 'Duplicado' });
  check('registro duplicado -> 400, no 500', r.status === 400, `status=${r.status}`);

  // --- Imagen del acceso ---
  const img = await fetch(BASE + '/hero.jpg');
  check('hero.jpg existe (200)', img.status === 200, `status=${img.status}`);
  const panel = await fetch(BASE + '/panel.html');
  const panelTxt = await panel.text();
  check('panel.html incluye hero.jpg', panelTxt.includes('hero.jpg'));

  console.log(`\n${fails === 0 ? 'TODAS LAS PRUEBAS PASARON' : 'FALLARON ' + fails + ' DE ' + total} (${total - fails}/${total})`);
  process.exit(fails ? 1 : 0);
})();
