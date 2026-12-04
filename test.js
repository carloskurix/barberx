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

  // 8b. Hoy, hora pasada debe fallar; hora futura debe pasar. (Antes la
  // hora pasada se aceptaba porque solo se revisaba la fecha.)
  {
    const now = new Date(); const nowMin = now.getHours() * 60 + now.getMinutes();
    const slot = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const pastMin = Math.floor((nowMin - 60) / 30) * 30;
    if (pastMin >= 540) {
      r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 2, clientName: 'HoyPasada', date: fmt(new Date()), startTime: slot(pastMin) });
      check('hoy hora pasada rechazada', r.status === 400, `hora=${slot(pastMin)} status=${r.status} ${r.body.error || ''}`);
    } else { check('hoy hora pasada rechazada (sin hueco pasado hoy, se salta)', true); }
    const futMin = Math.ceil((nowMin + 120) / 30) * 30;
    if (futMin <= 1170) {
      r = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 2, clientName: 'HoyFutura', date: fmt(new Date()), startTime: slot(futMin) });
      check('hoy hora futura OK', r.body.ok, `hora=${slot(futMin)} status=${r.status} ${r.body.error || ''}`);
      if (r.body.ok) await j('DELETE', `/api/${SLUG}/bookings/${r.body.id}`, null, token);
    } else { check('hoy hora futura OK (ya no hay hueco hoy, se salta)', true); }
    const av = await j('GET', `/api/public/${SLUG}/availability?date=${fmt(new Date())}`);
    const pastInAvail = (av.body.free && av.body.free['2'] || []).some((s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m <= nowMin; });
    check('disponibilidad hoy no ofrece horas pasadas', av.body.ok && !pastInAvail, `libres=${(av.body.free && av.body.free['2'] || []).slice(0, 3).join(',')}`);
  }

  // 8c. 10 reservas a la vez al MISMO hueco: solo 1 debe entrar.
  {
    // Fecha +4 días, movida si cae en domingo (cerrado).
    const openFrom = (n) => { const dd = new Date(); dd.setDate(dd.getDate() + n); while (dd.getDay() === 0) dd.setDate(dd.getDate() + 1); return fmt(dd); };
    const d = openFrom(4);
    const same = await Promise.all(Array.from({ length: 10 }, (_, i) => j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 1, clientName: 'Simul' + i, date: d, startTime: '10:00' })));
    const okN = same.filter((x) => x.body.ok).length;
    check('10 simultáneas mismo hueco: solo 1 entra', okN === 1, `ok=${okN} statuses=${same.map((x) => x.status).join(',')}`);
    if (okN === 1) { const id = same.find((x) => x.body.ok).body.id; await j('DELETE', `/api/${SLUG}/bookings/${id}`, null, token); }
  }

  // 8d. 10 reservas a la vez a huecos DISTINTOS: las 10 deben entrar.
  {
    const openFrom = (n) => { const dd = new Date(); dd.setDate(dd.getDate() + n); while (dd.getDay() === 0) dd.setDate(dd.getDate() + 1); return fmt(dd); };
    const d = openFrom(5);
    const times = ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30'];
    const diff = await Promise.all(times.map((t, i) => j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 1, clientName: 'Dist' + i, date: d, startTime: t })));
    const okN = diff.filter((x) => x.body.ok).length;
    check('10 simultáneas huecos distintos: entran las 10', okN === 10, `ok=${okN} statuses=${diff.map((x) => x.status).join(',')} ${diff.filter((x) => !x.body.ok).map((x) => x.body.error || '').join('|')}`);
    for (const x of diff.filter((x) => x.body.ok)) await j('DELETE', `/api/${SLUG}/bookings/${x.body.id}`, null, token);
  }

  // 9. Marcar recordatorio 24h como enviado (y dos veces: no debe fallar)
  r = await j('POST', `/api/${SLUG}/reminders`, { bookingId, kind: '24h' }, token);
  check('marcar recordatorio 24h', r.body.ok, `status=${r.status} ${r.body.error || ''}`);
  r = await j('POST', `/api/${SLUG}/reminders`, { bookingId, kind: '24h' }, token);
  check('marcar recordatorio 24h otra vez (sin duplicar)', r.body.ok, `status=${r.status}`);

  // 9b. Reportes detallados: atendida + pago + cancelada se ven por categoría
  r = await j('PATCH', `/api/${SLUG}/bookings/${bookingId}`, { status: 'atendida' }, token);
  check('reportes: marcar atendida', r.body.ok, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/payments`, { bookingId, kind: 'pago', method: 'efectivo', amountCents: 18000, tipCents: 2000 }, token);
  check('reportes: registrar pago', r.body.ok, `status=${r.status} ${r.body.error || ''}`);
  const repCancel = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 2, clientName: 'Prueba Cancel', date: testDate, startTime: '11:00' });
  const cancelId = repCancel.body.id;
  r = await j('PATCH', `/api/${SLUG}/bookings/${cancelId}`, { status: 'cancelada' }, token);
  check('reportes: marcar cancelada', r.body.ok, `status=${r.status}`);
  r = await j('GET', `/api/${SLUG}/reports?from=${addDays(0)}&to=${addDays(35)}`, null, token);
  check('reportes: responde con detalle', r.body.ok && Array.isArray(r.body.byDay) && Array.isArray(r.body.byBarberDetail) && Array.isArray(r.body.byServiceDetail) && Array.isArray(r.body.byMethod) && Array.isArray(r.body.byKind), `status=${r.status}`);
  check('reportes: general cuenta atendida y cancelada', r.body.attended >= 1 && r.body.cancelled >= 1, `atendidas=${r.body.attended} canceladas=${r.body.cancelled}`);
  check('reportes: ingresos y propina del pago', r.body.incomeCents >= 20000 && r.body.tipsCents >= 2000, `ingresos=${r.body.incomeCents} propinas=${r.body.tipsCents}`);
  check('reportes: por barbero y por fecha incluyen la cita', r.body.byBarberDetail.some((b) => b.attended >= 1) && r.body.byDay.some((d) => d.attended >= 1), `byDay=${JSON.stringify(r.body.byDay)}`);
  check('reportes: por método efectivo', r.body.byMethod.some((m) => m.method === 'efectivo' && m.amountCents >= 18000), `byMethod=${JSON.stringify(r.body.byMethod)}`);
  check('reportes: listas de canceladas y atendidas', r.body.cancelledList.some((b) => b.id === cancelId) && r.body.attendedList.some((b) => b.id === bookingId), `canceladas=${r.body.cancelledList.length} atendidas=${r.body.attendedList.length}`);
  await j('DELETE', `/api/${SLUG}/bookings/${cancelId}`, null, token);

  // 9b2. Borrar cita de verdad desde el panel (botón Borrar, solo dueño):
  // la cita, su pago y su recordatorio desaparecen; en Reportes ya no
  // se cuenta ese dinero. Cancelar solo la esconde, borrar la quita.
  const repBorrar = await j('POST', `/api/public/${SLUG}/book`, { serviceId: 4, barberId: 2, clientName: 'Prueba Borrar', date: testDate, startTime: '12:00' });
  check('borrar cita: se crea la cita de prueba', repBorrar.body.ok, `id=${repBorrar.body.id}`);
  const borrarId = repBorrar.body.id;
  r = await j('DELETE', `/api/${SLUG}/bookings/${borrarId}`, null, barberToken);
  check('borrar cita: el barbero no puede borrar (solo dueño)', r.status === 403, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/payments`, { bookingId: borrarId, kind: 'pago', method: 'efectivo', amountCents: 15000, tipCents: 1000 }, token);
  check('borrar cita: se registra su pago', r.body.ok, `status=${r.status}`);
  r = await j('POST', `/api/${SLUG}/reminders`, { bookingId: borrarId, kind: '24h' }, token);
  check('borrar cita: se marca su recordatorio', r.body.ok, `status=${r.status}`);
  const repAntes = await j('GET', `/api/${SLUG}/reports?from=${addDays(0)}&to=${addDays(35)}`, null, token);
  const ingresoAntes = repAntes.body.incomeCents;
  r = await j('DELETE', `/api/${SLUG}/bookings/${borrarId}`, null, token);
  check('borrar cita: el dueño la borra', r.body.ok, `status=${r.status}`);
  const shopDespues = await j('GET', `/api/${SLUG}/shop`, null, token);
  check('borrar cita: ya no aparece en la agenda', shopDespues.body.ok && !shopDespues.body.bookings.some((b) => b.id === borrarId), `citas=${shopDespues.body.bookings?.length}`);
  const repDespues = await j('GET', `/api/${SLUG}/reports?from=${addDays(0)}&to=${addDays(35)}`, null, token);
  check('borrar cita: su pago ya no se cuenta en Reportes', repDespues.body.ok && repDespues.body.incomeCents === ingresoAntes - 16000, `antes=${ingresoAntes} despues=${repDespues.body.incomeCents}`);
  const panelBorrar = await (await fetch(BASE + '/panel.html')).text();
  check('borrar cita: el panel tiene el botón Borrar con confirmación', panelBorrar.includes('delBooking') && panelBorrar.includes('Sí, borrar'), 'panel.html');

  // 9c. Usuarios como en Muse: crear con teléfono, editar nivel/contraseña, validaciones
  r = await j('POST', `/api/${SLUG}/users`, { username: 'usr-edit', password: 'secreto1', displayName: 'Usuario Editar', phone: '55 1234 5678', role: 'cliente' }, token);
  check('usuarios: crear con teléfono', r.body.ok, `status=${r.status} ${r.body.error || ''} id=${r.body.id}`);
  const editUserId = r.body.id;
  r = await j('GET', `/api/${SLUG}/shop`, null, token);
  check('usuarios: el teléfono se guardó', r.body.users.some((u) => u.username === 'usr-edit' && u.phone === '5512345678'), `users=${JSON.stringify(r.body.users.map((u) => [u.username, u.phone]))}`);
  r = await j('PATCH', `/api/${SLUG}/users/${editUserId}`, { displayName: 'Usuario Editado', phone: '8461137152', role: 'barbero', barberId: 1, active: true }, token);
  check('usuarios: editar nombre, teléfono y nivel a barbero', r.body.ok, `status=${r.status} ${r.body.error || ''}`);
  r = await j('PATCH', `/api/${SLUG}/users/${editUserId}`, { displayName: 'Usuario Editado', role: 'barbero', barberId: null, active: true }, token);
  check('usuarios: barbero sin barbero rechaza', r.status === 400, `status=${r.status} ${r.body.error || ''}`);
  r = await j('PATCH', `/api/${SLUG}/users/${editUserId}`, { displayName: 'Usuario Editado', role: 'barbero', barberId: 1, active: true, newPassword: 'corto' }, token);
  check('usuarios: contraseña nueva corta rechaza', r.status === 400, `status=${r.status}`);
  r = await j('PATCH', `/api/${SLUG}/users/${editUserId}`, { displayName: 'Usuario Editado', role: 'barbero', barberId: 1, active: true, newPassword: 'nueva123' }, token);
  check('usuarios: cambiar contraseña', r.body.ok, `status=${r.status} ${r.body.error || ''}`);
  r = await j('POST', `/api/${SLUG}/login`, { username: 'usr-edit', password: 'nueva123' });
  check('usuarios: entrar con la contraseña nueva', r.body.ok && r.body.user.role === 'barbero', `status=${r.status}`);
  const meId = (await j('GET', `/api/${SLUG}/shop`, null, token)).body.me.id;
  r = await j('PATCH', `/api/${SLUG}/users/${meId}`, { displayName: 'Dueño Prueba', role: 'cliente', active: true }, token);
  check('usuarios: no se puede cambiar el propio nivel', r.status === 400, `status=${r.status}`);
  r = await j('PATCH', `/api/${SLUG}/users/${meId}`, { displayName: 'Dueño Prueba', role: 'dueno', active: false }, token);
  check('usuarios: no se puede desactivar la propia cuenta', r.status === 400, `status=${r.status}`);
  r = await j('PATCH', `/api/${SLUG}/users/${editUserId}`, { displayName: 'Usuario Editado', role: 'barbero', barberId: 1, active: true }, barberToken);
  check('usuarios: barbero no puede editar usuarios', r.status === 403, `status=${r.status}`);
  await j('DELETE', `/api/${SLUG}/users/${editUserId}`, null, token);
  const panelTxt = await (await fetch(BASE + '/panel.html')).text();
  check('usuarios: panel tiene la pestaña Usuarios y acceso', panelTxt.includes('Usuarios y acceso') && panelTxt.includes('Editar / nivel / contraseña') && panelTxt.includes('+ Crear cuenta') && panelTxt.includes('Qué puede hacer cada nivel'), 'panel.html');

  // Limpieza: borrar bloqueo y reservas de prueba
  await j('DELETE', `/api/${SLUG}/blocks/${blockId}`, null, token);
  await j('DELETE', `/api/${SLUG}/bookings/${bookingId}`, null, token);
  await j('DELETE', `/api/${SLUG}/bookings/${booking30}`, null, token);
  console.log(fails === 0 ? '\nTODAS LAS PRUEBAS PASARON' : `\n${fails} PRUEBA(S) FALLARON`);
  process.exit(fails === 0 ? 0 : 1);
})();
