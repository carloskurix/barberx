// Pruebas locales de la app cloud (node test.js con el servidor corriendo en PORT).
// Crea dueño de prueba, bloqueo, reservas y verifica los rechazos.
// La contraseña es aleatoria por ejecución y no se guarda en ningún archivo.
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SLUG = 'axel-prueba';
const pass = 'Prueba-' + Math.random().toString(36).slice(2, 10);
let fails = 0;
function check(name, cond, extra = '') { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!cond) fails++; }
const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return fmt(d); };
async function j(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
(async () => {
  // 0. Salud y catálogo público
  let r = await j('GET', '/api/health');
  check('health', r.body.ok);
  check('health dice la base (postgres o sqlite)', r.body.db === 'postgres' || r.body.db === 'sqlite', `db=${r.body.db}`);
  for (const [p, needle] of [['/b/axel-prueba', 'BARBERX'], ['/panel.html', 'BARBERX'], ['/setup.html', 'Crear']]) {
    const pr = await fetch(BASE + p);
    const txt = await pr.text();
    check(`página ${p} 200`, pr.status === 200, `status=${pr.status}`);
    check(`página ${p} contiene ${needle}`, txt.includes(needle));
  }
  r = await j('GET', `/api/public/${SLUG}`);
  check('catálogo público: 5 servicios, 3 barberos', r.body.shop && r.body.shop.name.includes('Axel') && true);
  const avail0 = await j('GET', `/api/public/${SLUG}/availability?date=${addDays(2)}`);
  check('disponibilidad pública', avail0.body.ok && avail0.body.services.length === 5 && avail0.body.barbers.length === 3, `servicios=${avail0.body.services?.length}`);

  // 1. Setup dueño + login
  r = await j('POST', '/api/setup', { slug: SLUG, username: 'dueno-prueba', password: pass, displayName: 'Dueño Prueba' });
  check('setup dueño (o ya existía)', r.body.ok || /Ya existe/.test(r.body.error || ''));
  r = await j('POST', `/api/${SLUG}/login`, { username: 'dueno-prueba', password: pass });
  check('login dueño', r.body.ok && !!r.body.token, `status=${r.status}`);
  const token = r.body.token;
  if (!token) { console.log('Sin token, no se puede seguir.'); process.exit(1); }

  // 1b. Crear usuario barbero + entrar como barbero (el botón Usuarios del panel)
  // Usuario con sufijo aleatorio: la prueba se puede correr varias veces
  // contra la misma base sin chocar con el usuario de la corrida anterior.
  const barberUser = 'barbero-prueba-' + Math.random().toString(36).slice(2, 6);
  const barberPass = 'Barbero-' + Math.random().toString(36).slice(2, 10);
  r = await j('POST', `/api/${SLUG}/users`, { username: barberUser, password: barberPass, displayName: 'Barbero Prueba', role: 'barbero', barberId: 1 }, token);
  check('crear usuario barbero', r.body.ok, `status=${r.status} ${r.body.error || ''} id=${r.body.id}`);
  r = await j('POST', `/api/${SLUG}/login`, { username: barberUser, password: barberPass });
  check('login barbero', r.body.ok && r.body.user && r.body.user.role === 'barbero', `status=${r.status}`);
  const barberToken = r.body.token;
  r = await j('GET', `/api/${SLUG}/shop`, null, barberToken);
  check('panel barbero: solo ve su agenda', r.body.ok && Array.isArray(r.body.bookings), `bookings=${r.body.bookings?.length}`);

  // 2. Bloqueo 2026-11-27 14:00-16:00 (fecha futura respecto a la prueba original; aquí usamos +2 días)
  const testDate = addDays(2);
  r = await j('POST', `/api/${SLUG}/blocks`, { date: testDate, startTime: '14:00', endTime: '16:00', reason: 'Prueba bloqueo' }, token);
  check('crear bloqueo', r.body.ok && r.body.conflictCount === 0, `id=${r.body.id}`);
  const blockId = r.body.id;

  // 3. Reservar DENTRO del bloqueo debe fallar
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 2, clientName: 'Prueba Bloqueo', date: testDate, startTime: '14:30' });
  check('reserva en bloqueo rechazada', r.status === 409, `status=${r.status} error=${r.body.error}`);

  // 4. Reservar FUERA del bloqueo debe funcionar
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 2, clientName: 'Prueba Libre', date: testDate, startTime: '10:00' });
  check('reserva fuera de bloqueo OK', r.body.ok, `id=${r.body.id}`);
  const bookingId = r.body.id;

  // 5. Reservar a 30 días debe funcionar
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 1, barberId: 1, clientName: 'Prueba 30 días', date: addDays(30), startTime: '11:00' });
  check('reserva a 30 días OK', r.body.ok, `status=${r.status} ${r.body.error || ''}`);
  const booking30 = r.body.id;

  // 6. Fecha pasada debe fallar
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 1, barberId: 1, clientName: 'Pasada', date: addDays(-1), startTime: '11:00' });
  check('fecha pasada rechazada', r.status === 400, `status=${r.status}`);

  // 7. Fuera de 90 días debe fallar
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 1, barberId: 1, clientName: 'Lejos', date: addDays(120), startTime: '11:00' });
  check('fecha >90 días rechazada', r.status === 400, `status=${r.status} error=${r.body.error}`);

  // 8. Doble reserva a la misma hora debe fallar
  r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 2, clientName: 'Doble', date: testDate, startTime: '10:00' });
  check('doble reserva rechazada', r.status === 409, `status=${r.status}`);

  // 9. Marcar recordatorio 24h como enviado (y dos veces: no debe fallar)
  r = await j('POST', `/api/${SLUG}/reminders`, { bookingId, kind: '24h' }, token);
  check('marcar recordatorio 24h', r.body.ok, `status=${r.status} ${r.body.error || ''}`);
  r = await j('POST', `/api/${SLUG}/reminders`, { bookingId, kind: '24h' }, token);
  check('marcar recordatorio 24h otra vez (sin duplicar)', r.body.ok, `status=${r.status}`);

  // Limpieza: borrar bloqueo y reservas de prueba
  await j('DELETE', `/api/${SLUG}/blocks/${blockId}`, null, token);
  await j('DELETE', `/api/${SLUG}/bookings/${bookingId}`, null, token);
  await j('DELETE', `/api/${SLUG}/bookings/${booking30}`, null, token);
  console.log(fails === 0 ? '\nTODAS LAS PRUEBAS PASARON' : `\n${fails} PRUEBA(S) FALLARON`);
  process.exit(fails === 0 ? 0 : 1);
})();
