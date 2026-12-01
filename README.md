# BARBERX — App para Barbería en la nube (independiente de Muse)

Reconstrucción de la **App para Barbería v4** de Axel como **BARBERX**, app web independiente,
lista para desplegar en la nube. Un barbero cliente la usa solo en su negocio y
sus clientes finales reservan solos por enlace público.

> **Datos de prueba:** la copia nace con la barbería de prueba
> **Barbería Axel (Prueba)**, Lun–Sáb 09:00–20:00, slot 30 min, ventana de
> reserva 90 días, 5 servicios y 3 barberos de prueba. No hay datos reales
> nuevos ni contraseñas guardadas. Cada barbería real se crea con sus propios datos.

## Qué incluye (equivalente a la v4)

- **Reserva pública** (`/b/<slug>`): sin login, nombre + teléfono. Calendario
  mensual, reserva hasta 90 días adelante (configurable por el dueño),
  anticipación mínima en horas configurable, sin fechas pasadas ni días
  cerrados. Las horas ocupadas y bloqueadas no aparecen.
- **Horarios bloqueados**: día completo, rango de horas, semanal o diario,
  toda la barbería o un barbero, con motivo. El servidor rechaza cualquier
  reserva dentro de un bloqueo y avisa si afecta citas ya reservadas
  (no las cancela solas).
- **Panel de dueño** (`/panel.html`): Hoy, Reservas, Horarios bloqueados,
  Ajustes. Login con usuario/contraseña, sesión 30 días, bloqueo de cuenta
  15 min tras 5 intentos fallidos. Roles: **Dueño** (todo), **Barbero**
  (solo su agenda), **Cliente final** (solo Mis citas).
- **Pagos manuales**: efectivo / tarjeta / transferencia, anticipo, propina,
  reembolso (registro manual; **no hay pasarela en línea todavía**).
- **Lista de espera, paquetes/membresías, tienda con inventario, reportes
  básicos y auditoría.**
- **Multi-tenant simple**: un solo código, datos separados por barbería
  (`shop_id`). Una actualización del código llega a todas las barberías a la vez.

## Qué NO incluye todavía

- Dominio propio ni hosting (ver despliegue abajo).
- Pasarela de pago en línea (Mercado Pago / Stripe / Conekta).
- Recordatorios automáticos por WhatsApp (hoy el recordatorio es manual).
- 2FA (TOTP) — la v4 lo tenía opcional; aquí queda como pendiente.
- App nativa en Play Store / App Store: es web, se abre en el navegador.

## Stack

Node 22+ / Express / **Postgres en Supabase (gratis) en producción**,
con **SQLite (`node:sqlite`) como respaldo local** cuando no hay
`DATABASE_URL`. Dependencias npm: `express`, `bcryptjs`,
`jsonwebtoken`, `pg`. Sin cuentas de Muse ni servicios propietarios.

**Lo importante:** la base de datos ya NO vive en Render. Vive en
Supabase, así que **ya no se pierde al redeployar ni al dormirse el
servicio**: usuarios, contraseñas, reservas y bloqueos se quedan.
Render free solo se duerme a los 15 min sin uso y tarda ~1 min en
despertar; los datos siguen ahí.

## Uso local

```bash
cd barberia-app
npm install
cp .env.example .env   # cambia JWT_SECRET por uno largo y aleatorio
npm start              # http://localhost:3000
```

Sin `DATABASE_URL`, el servidor usa SQLite local (`./data/barberia.db`)
y lo avisa en el log: solo para pruebas en tu computadora. Para probar
el camino de Supabase en local, pon en `.env` la misma `DATABASE_URL`
de Supabase (ver "Base de datos gratis en Supabase" abajo).

- Reserva pública: http://localhost:3000/b/axel-prueba
- Panel: http://localhost:3000/panel.html
- Salud: http://localhost:3000/api/health

### Crear la primera cuenta de dueño

Solo funciona si la barbería aún no tiene usuarios:

```bash
curl -X POST http://localhost:3000/api/setup \
  -H 'Content-Type: application/json' \
  -d '{"slug":"axel-prueba","username":"TU_USUARIO","password":"TU_CONTRASEÑA_SEGURA","displayName":"Tu nombre"}'
```

Luego entra al panel con ese usuario y contraseña. Crea cuentas de
barberos desde el panel (endpoint `POST /api/<slug>/users`, solo dueño).

### Crear una barbería nueva (otro barbero cliente)

Hoy se crea insertando una fila en `shops` (slug único) — ver
`server.js`, función `seed()`. En producción conviene un endpoint de
alta de barberías solo para Axel (pendiente, ver "Decisiones").

## Pruebas locales

```bash
npm start          # en una terminal
node test.js       # en otra; crea dueño/bloqueo/reservas de prueba y las borra
```

Pruebas que cubre (24 en total): salud + qué base usa, páginas
`/b/axel-prueba`, `/panel.html` y `/setup.html` (200 y con BARBERX),
catálogo público, login de dueño, crear usuario barbero y entrar como
barbero (solo ve su agenda), crear bloqueo, reserva dentro del bloqueo
(debe fallar 409), reserva fuera del bloqueo (debe funcionar), reserva
a 30 días (debe funcionar), fecha pasada (debe fallar 400), fecha a
más de 90 días (debe fallar 400), doble reserva a la misma hora
(debe fallar 409) y marcar recordatorio 24h dos veces (sin duplicar).

## Base de datos gratis en Supabase (antes de subir a Render)

La app en Render ya no guarda los datos: los guarda Supabase. Por eso
primero se crea la base gratis en Supabase y luego se conecta a Render.
Sin este paso, el servidor no arranca en producción.

**Paso a paso (lo hace Axel; yo no creo cuentas ni subo código):**

1. **Crea cuenta en Supabase** (https://supabase.com, gratis, con tu
   correo). No pide tarjeta.
2. **Crea un proyecto**: haz tap en "New project", ponle nombre
   (ej. `barberx`), elige una contraseña para la base de datos
   (anótala: es la contraseña de la base, distinta a tu contraseña
   de Supabase) y región cercana (ej. US East). Espera a que se cree
   (unos 2 minutos).
3. **Copia la cadena de conexión**: en el proyecto, ve a
   Settings (el engrane) → Database → Connection string → URI.
   Elige la de **Session pooler** (es la recomendada: empieza con
   `postgresql://postgres.<algo>@aws-...pooler.supabase.com:6543/postgres`).
   Esa cadena lleva tu contraseña de la base: cópiala completa y
   **no la pegues en ningún chat ni en GitHub**, solo en Render.
4. **Pégala en Render como `DATABASE_URL`**: en tu servicio `barberx`
   en Render → Environment → Add Environment Variable, clave
   `DATABASE_URL`, valor la cadena que copiaste. Guarda.
5. **Redeploya** en Render (Manual Deploy → Deploy latest commit, o
   sube el zip nuevo a GitHub y Render lo redeploya solo). Al arrancar,
   el servidor crea las tablas solo y siembra la barbería de prueba.
   En el log de Render debe decir: "Base de datos: Postgres
   (Supabase, DATABASE_URL)".
6. **Crea la cuenta de dueño** en `https://barberx.onrender.com/setup.html`
   (slug `axel-prueba`, usuario y contraseña nuevos). Esa cuenta ya
   no se pierde al redeployar.

**Límites honestos del gratis de Supabase:** 500 MB de base (una
barbería usa texto, cabe de sobra), 50.000 usuarios de login al mes
(aquí el login es propio, no usa ese límite). Si el proyecto pasa
7 días sin usarse, Supabase lo **pausa** (no borra nada): se reactiva
con un botón en el panel de Supabase. En Render free el servicio
sigue durmiéndose a los 15 min sin uso y tardando ~1 min en despertar,
pero los datos ya no se pierden.

## Despliegue gratis en Render (pruebas finales) — elegido

**Elegido: Render Free Web Service.** Es el mejor gratis para esta app en
2026 porque: es Node nativo (sin adaptar el código), no pide tarjeta, da
750 horas gratis al mes por workspace (un mes tiene ~730 h, así que alcanza
para un solo servicio corriendo todo el mes), da URL temporal
`https://barberx.onrender.com` con HTTPS automático y dominios propios
gratis, y el paso a pago es solo cambiar el plan, sin cambiar código.

**Límites honestos del free (verificados en la documentación de Render
y en comparativas de precios de noviembre de 2026):**
- **Se duerme a los 15 minutos sin tráfico** y tarda ~1 minuto en despertar.
  La primera visita tras un rato sin uso ve una página de carga. Para
  pruebas finales está bien; para clientes reales, no.
- **750 horas gratis al mes por workspace.** Si se agotan, los servicios
  free se suspenden hasta el mes siguiente. Un solo servicio cabe en la cuota.
- **La base YA NO se pierde:** vive en Supabase, no en el disco efímero
  de Render. Redeployar, reiniciar o dormirse ya no borra usuarios,
  contraseñas ni reservas. El respaldo CSV sigue siendo útil antes de
  un cambio grande, pero ya no es obligatorio antes de cada redeploy.
- **Postgres gratis de Render expira a los 30 días** (+14 días de gracia
  para pasar a pago, luego se borra). Por eso NO se usa: la base es
  Supabase, no Render.
- Render dice explícitamente no usar las instancias free en producción.

### Paso a paso (lo hace Axel; yo no creo cuentas ni subo código)

1. **Primero crea la base en Supabase** (ver "Base de datos gratis en
   Supabase" arriba) y ten lista la cadena de conexión.
2. **Sube el código a GitHub:** crea un repositorio (ej. `barberx`),
   sube todo el contenido de `barberia-app/` **excepto** `node_modules/`,
   `data/*.db`, `backups/` y `.env` (ya están en `.gitignore`).
2. **Crea cuenta en Render** (https://render.com, gratis, sin tarjeta)
   y conéctala con GitHub.
3. **New > Blueprint** y elige el repositorio. Render lee
   `render.yaml` y crea el Web Service **barberx** (plan free, Node,
   Build `npm install`, Start `npm start`, health check `/api/health`).
   `JWT_SECRET` se genera solo en Render; no lo escribas en el repo.
   `DATABASE_URL` queda vacía en el Blueprint: **pégala a mano** en
   Environment con la cadena de Supabase (ver paso 4 de Supabase
   arriba). Sin `DATABASE_URL` el servicio no arranca en producción.
   O, sin Blueprint: New > Web Service, elige el repo, Runtime Node,
   Build `npm install`, Start `npm start`, plan **Free**, y añade las
   variables `JWT_SECRET` (Generate), `DATABASE_URL` (la de Supabase)
   y `NODE_ENV=production`.
4. **Espera el primer deploy** (unos minutos). Tu URL temporal será algo
   como `https://barberx.onrender.com` (el nombre exacto lo confirma Render).
5. **Crea la cuenta de dueño** (solo la primera vez, contra esa URL):
   abre `https://barberx.onrender.com/setup.html` en el navegador y llena
   el formulario (slug `axel-prueba`, usuario y contraseña nuevos y fuertes,
   distintos a los de la v4). Sin terminal. Alternativa con terminal:
   ```bash
   curl -X POST https://barberx.onrender.com/api/setup \
     -H 'Content-Type: application/json' \
     -d '{"slug":"axel-prueba","username":"TU_USUARIO","password":"TU_CONTRASEÑA_SEGURA","displayName":"Tu nombre"}'
   ```
   Luego entra al panel en `https://barberx.onrender.com/panel.html`
   y prueba la reserva pública en `https://barberx.onrender.com/b/axel-prueba`.
6. **Para despertar el servicio** tras 15 min sin uso: abre la URL y
   espera ~1 minuto; la primera carga es lenta, las siguientes ya van normal.
7. **Respaldo antes de un cambio grande:** en el panel, descarga
   el CSV de respaldo (`GET /api/<slug>/export`, solo dueño). Con
   Supabase ya no es obligatorio antes de cada redeploy, porque los
   datos no se pierden. En local, también sirve `sh scripts/backup.sh`
   (copia `data/barberia.db` a `backups/`, solo para el modo SQLite).

### Pasar a pago (sin cambiar código)

Cuando las pruebas pasen y haya clientes reales:
1. En Render, cambia el Web Service de **Free a Starter ($7/mes)**:
   siempre prendido, sin dormir, 512 MB RAM, 0.5 CPU.
2. La base **sigue siendo Supabase gratis** (500 MB): no hay que pagar
   Postgres de Render ni cambiar código. El cambio a Postgres ya está
   hecho (driver `pg` + `DATABASE_URL`). Si un día Supabase gratis se
   queda corto, su plan Pro es $25/mes; antes de eso, una barbería
   cabe de sobra en 500 MB.
3. Apunta el dominio propio (ej. `barberx.app`) en Render > Settings >
   Custom Domain; el certificado HTTPS es automático.
4. Cambia `JWT_SECRET` por uno nuevo si el de pruebas se filtró.

Total pago estimado: **$7/mes** (web Starter $7; base Supabase $0).
El workspace Hobby de Render es $0.

### Pasar a Postgres (ya hecho, 2026-12-01)

El cambio a Postgres ya está hecho: `server.js` usa el driver `pg`
con `DATABASE_URL` (SSL) cuando existe, y SQLite local solo como
respaldo cuando no existe. Las tablas y la API son las mismas
(`?` → `$1`, `lastInsertRowid` → `RETURNING id`, `AUTOINCREMENT` →
`SERIAL`). No es un cambio de diseño.

### Alternativas (por qué no se eligieron para pruebas)

- **Railway**: ya no tiene free real (crédito de $1/mes); Hobby $5/mes.
  Buena segunda opción en pago, pero no gratis para pruebas.
- **Vercel**: no recomendado para esta app tal cual, porque Vercel es
  serverless y la base SQLite en disco no persiste entre ejecuciones;
  requeriría Postgres + adaptar el servidor.
- **VPS (Hetzner/DigitalOcean, ~$5/mes)**: Node + PM2 + Nginx + SQLite
  en disco, con respaldo diario del archivo `barberia.db`. Más barato
  en pago, pero hay que administrar el servidor.

### Dominio

Candidatos de marca (sin comprar nada todavía): **barberx.app**,
**barberx.mx** y **getbarberx.com**. Compra el elegido en un registrador
(ej. Namecheap, Cloudflare) y apúntalo al hosting (registro A/CNAME que
indique el proveedor). Con Render/Railway el certificado HTTPS (SSL) es
automático. La reserva pública quedaría en
`https://barberx.app/b/<slug-de-la-barberia>` (o el dominio elegido).

## Respaldo

- **En producción (Supabase):** los datos ya no se pierden al
  redeployar. Descarga el CSV de respaldo desde el panel
  (`GET /api/<slug>/export`, solo dueño: reservas, servicios y
  horarios bloqueados) antes de un cambio grande. En Supabase
  también puedes hacer respaldo desde su panel (Database → Backups).
- **En local (SQLite):** `sh scripts/backup.sh` copia `data/barberia.db` a
  `backups/barberia-YYYYMMDD-HHMMSS.db` (o exporta con
  `sqlite3 data/barberia.db .dump`). No subas `backups/` ni `.env` a Git.
- En producción, programa un respaldo automático del disco/volumen
  (o de Postgres, si se migra).

## Decisiones que necesita Axel

1. **Dominio**: marca elegida **BARBERX**. ¿Cuál candidato? `barberx.app`, `barberx.mx` o `getbarberx.com` (sin comprar todavía).
2. **Hosting**: elegido **Render Free** para pruebas finales (ver
   "Despliegue gratis en Render") + **Supabase gratis** para la base
   (ver "Base de datos gratis en Supabase"). Para producción: Starter
   $7/mes, base Supabase gratis ($0) ≈ $7/mes en total.
3. **Precio**: ¿se mantiene lo sugerido ($999 instalación + $349/mes)?
4. **Primer piloto**: ¿qué barbero? Se necesitan sus datos reales
   (nombre, teléfono, horarios, servicios con precio y duración, barberos).
5. **Pagos en línea y WhatsApp automático**: ¿se agregan ahora o después
   del piloto? Requieren pasarela y WhatsApp Business (con RFC y cuenta
   bancaria del barbero, según el proveedor).
