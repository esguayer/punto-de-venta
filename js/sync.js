// Sincronización con Supabase: sube la "outbox" y descarga los cambios de otros
// dispositivos. Si no hay internet, no pasa nada: se reintenta sola.
import * as db from './db.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const status = { online: navigator.onLine, syncing: false, lastSync: null, error: '', pending: 0, configured: false, loggedIn: false, email: '', userId: '', bound: false, pulledOnce: false, rejected: 0, badData: 0, stuckSince: null, failSince: null };

const statusListeners = new Set();
const dataListeners = new Set();
let cfg = null;
let session = null;
let timer = null;
let running = null;
let runningAt = 0;
let again = false;
const RETRY_MS = 30000; // se intenta siempre, cada 30 segundos, aunque el equipo crea que no hay internet
// Ninguna petición puede quedarse esperando para siempre: antes, una conexión "colgada" dejaba la sincronización parada
// hasta recargar la app (p. ej. el 12 dic 2026, 3 h 40 min sin subir ventas).
const NET_TIMEOUT = 60000;
const FN_TIMEOUT = 150000; // las funciones (IA, terminal) tardan más
// Falla de comunicación (sin internet, sin respuesta): se marca con net y un mensaje claro
function netError(e) {
  if (e?.status || !['TypeError', 'TimeoutError', 'AbortError', 'NetworkError'].includes(e?.name)) return e;
  const x = new Error(e.name === 'TypeError' || e.name === 'NetworkError' ? 'No hay comunicación con la nube' : 'La nube tardó demasiado en responder');
  x.name = e.name; x.net = true;
  return x;
}

export const onStatus = (fn) => statusListeners.add(fn);
export const onData = (fn) => dataListeners.add(fn);
const emit = () => statusListeners.forEach((f) => f(status));

export async function init() {
  cfg = (await db.getMeta('supabase')) || (SUPABASE_URL && SUPABASE_KEY ? { url: SUPABASE_URL, anonKey: SUPABASE_KEY } : null);
  session = await db.getMeta('session');
  status.configured = !!(cfg?.url && cfg?.anonKey);
  status.loggedIn = !!session;
  status.email = session?.email || '';
  status.userId = session ? (session.user_id || jwtSub(session.access_token)) : '';
  // Con conexión predeterminada (app publicada para el negocio) siempre se pide iniciar sesión
  status.bound = !!(await db.getMeta('bound')) || !!(SUPABASE_URL && SUPABASE_KEY);
  countRejected((await db.getMeta('rejected')) || []);
  status.lastSync = await db.getMeta('lastSync');
  status.pending = await pendingCount();
  addEventListener('online', () => { status.online = true; emit(); syncNow(); });
  addEventListener('offline', () => { status.online = false; emit(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  setInterval(tick, RETRY_MS);
  emit();
  syncNow();
}

// Intento periódico. Si una sincronización lleva más de 10 minutos sin terminar, se deja de esperar y se empieza otra
// (volver a subir lo mismo no duplica nada: cada registro se guarda por su id).
function tick() {
  if (running && Date.now() - runningAt > 10 * 60 * 1000) { running = null; again = false; }
  return syncNow();
}
// Sin internet de verdad: el navegador lo dice y tampoco se ha logrado conectar (en algunas PC navigator.onLine se equivoca)
const offline = () => !navigator.onLine && !status.online;

export const config = () => cfg;
export const IMAGE_BUCKET = 'product-images';
export const imageUrl = (path) => (cfg?.url && path ? `${cfg.url}/storage/v1/object/public/${IMAGE_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}` : '');
const countRejected = (list) => { status.rejected = list.length; status.badData = list.filter((r) => r.why === 'data').length; };
// Desde cuándo espera el cambio más antiguo de la cola (null si no hay). Si pasa mucho tiempo con internet y sesión, se avisa.
const oldestPending = async () => (await db.listOutbox()).reduce((a, i) => (!a || String(i.record.updated_at) < a ? String(i.record.updated_at) : a), null);
const pendingCount = async () => (await db.outboxCount()) + (await db.imageQueueCount());
export const userEmail = () => session?.email || '';
// Descarga un archivo de un bucket privado (p. ej. la foto de un ticket) con la sesión del usuario
export async function privateFile(bucket, path) {
  if (offline()) throw new Error('Sin conexión a internet');
  const t = await accessToken();
  const r = await fetch(`${cfg.url}/storage/v1/object/authenticated/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`, { headers: { apikey: cfg.anonKey, Authorization: `Bearer ${t}` } });
  if (!r.ok) throw new Error(r.status === 404 || r.status === 400 ? 'La foto ya no existe (se borró por antigüedad)' : `No se pudo descargar la foto (${r.status})`);
  return r.blob();
}
// Sube un archivo a un bucket privado (p. ej. la foto de un ticket tomada en la app). No reemplaza uno existente.
export async function uploadPrivateFile(bucket, path, blob, timeoutMs = 20000) {
  if (offline()) throw new Error('Sin conexión a internet');
  return api(`/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'image/jpeg', 'x-upsert': 'false' },
    body: blob,
    signal: AbortSignal.timeout(timeoutMs),
  });
}
export const userId = () => status.userId;

function jwtSub(token) {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || ''; } catch { return ''; }
}

export async function setConfig(url, anonKey) {
  cfg = { url: url.trim().replace(/\/+$/, ''), anonKey: anonKey.trim() };
  await db.setMeta('supabase', cfg);
  status.configured = !!(cfg.url && cfg.anonKey);
  emit();
}

async function authRequest(path, body) {
  const r = await fetch(`${cfg.url}/auth/v1/${path}`, {
    method: 'POST',
    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(NET_TIMEOUT),
  }).catch((e) => { throw netError(e); });
  const j = await r.json().catch((e) => { if (r.ok) throw netError(e); return {}; });
  if (!r.ok) {
    const raw = j.error_description || j.msg || j.message || `Error ${r.status}`;
    const es = [
      [/invalid login credentials/i, 'Correo o contraseña incorrectos'],
      [/email not confirmed/i, 'El correo aún no está confirmado'],
      [/user is banned|banned/i, 'Este usuario está desactivado. Habla con el administrador.'],
      [/rate limit|too many/i, 'Demasiados intentos. Espera un momento y vuelve a intentar.'],
      [/signups not allowed|signup.*disabled/i, 'El registro está cerrado. Pide al administrador que te dé de alta.'],
      [/password should be at least/i, 'La contraseña debe tener al menos 6 caracteres'],
      [/already registered/i, 'Ya existe una cuenta con ese correo'],
    ].find(([re]) => re.test(raw));
    const err = new Error(es ? es[1] : raw);
    err.status = r.status;
    // Solo cuenta como "sesión rechazada" si lo dice el servidor de sesiones (no una falla pasajera ni la página de un wifi)
    err.denied = [400, 401, 403, 422].includes(r.status) && !!(j.error || j.error_code || j.code || j.msg);
    throw err;
  }
  return j;
}

async function storeSession(j, fallbackEmail) {
  session = {
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: Date.now() + (j.expires_in || 3600) * 1000,
    email: j.user?.email || fallbackEmail || '',
    user_id: j.user?.id || jwtSub(j.access_token),
  };
  await db.setMeta('session', session);
  status.loggedIn = true;
  status.email = session.email;
  status.userId = session.user_id;
  emit();
}

export async function login(email, password) {
  if (!status.configured) throw new Error('Primero guarda la URL y la clave de Supabase');
  const j = await authRequest('token?grant_type=password', { email, password });
  await storeSession(j, email);
  await afterLogin();
}

// El primer usuario que entra a un proyecto nuevo queda como administrador.
async function afterLogin() {
  // Este dispositivo queda ligado a la nube: a partir de ahora siempre pide iniciar sesión
  await db.setMeta('bound', true);
  status.bound = true;
  status.pulledOnce = false;
  try { await api('/rest/v1/rpc/pos_claim_admin', { method: 'POST', body: '{}' }); } catch { /* el esquema aún no tiene la función */ }
  await syncNow();
}

export async function signUp(email, password) {
  if (!status.configured) throw new Error('Primero guarda la URL y la clave de Supabase');
  const j = await authRequest('signup', { email, password });
  if (j.access_token) { await storeSession(j, email); await afterLogin(); return { confirmed: true }; }
  return { confirmed: false }; // Supabase pide confirmar el correo
}

// Cambia la contraseña de quien tiene la sesión. Primero se comprueba la contraseña actual.
export async function changePassword(current, next) {
  if (offline()) throw new Error('Se necesita internet para cambiar la contraseña');
  if (!session) throw new Error('Inicia sesión primero');
  try {
    const j = await authRequest('token?grant_type=password', { email: session.email, password: current });
    await storeSession(j, session.email);
  } catch (e) {
    throw new Error(/incorrect/i.test(e.message) ? 'La contraseña actual no es correcta' : e.message);
  }
  const r = await fetch(`${cfg.url}/auth/v1/user`, {
    method: 'PUT',
    headers: { apikey: cfg.anonKey, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: next }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const raw = j.msg || j.message || j.error_description || `Error ${r.status}`;
    const es = [
      [/different from the old/i, 'La contraseña nueva debe ser distinta a la actual'],
      [/at least (\d+)/i, 'La contraseña nueva es demasiado corta'],
      [/weak|pwned|leaked/i, 'Esa contraseña es muy débil o aparece en filtraciones conocidas; elige otra'],
      [/reauthenticat/i, 'Supabase pide confirmar tu identidad por correo; cámbiala desde el panel de Supabase'],
    ].find(([re]) => re.test(raw));
    throw new Error(es ? es[1] : raw);
  }
}

export async function logout({ force = false } = {}) {
  // Los cambios se suben con los permisos de quien tiene la sesión: hay que subirlos antes de cambiar de usuario
  if (!force && session) {
    await syncNow();
    const n = await pendingCount();
    if (n > 0) throw new Error(`Hay ${n} cambios sin subir. Conéctate a internet y espera a que se sincronicen antes de cerrar sesión.`);
  }
  session = null;
  await db.setMeta('session', null);
  status.loggedIn = false;
  status.email = '';
  status.userId = '';
  status.pulledOnce = false;
  emit();
}

let refreshing = null;
async function accessToken() {
  if (!session) throw new Error('Inicia sesión en Ajustes');
  if (Date.now() > session.expires_at - 60000) {
    // Las tablas se piden en paralelo: una sola renovación de sesión para todas
    if (!refreshing) refreshing = refreshSession().finally(() => { refreshing = null; });
    await refreshing;
  }
  return session.access_token;
}

async function refreshSession() {
  const renew = async () => {
    // Con dos ventanas abiertas, la otra pudo haberla renovado ya: se usa esa (repetir la clave vieja cerraba la sesión)
    const saved = await db.getMeta('session');
    if (session && saved && saved.user_id === session.user_id && saved.access_token !== session.access_token && saved.expires_at >= session.expires_at) {
      session = saved;
      if (Date.now() < session.expires_at - 60000) return;
    }
    if (!session) throw new Error('Inicia sesión en Ajustes');
    try {
      const j = await authRequest('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
      await storeSession(j, session.email);
    } catch (e) {
      // Solo se cierra la sesión si el servidor la rechazó; con cualquier otra falla se conserva y se vuelve a intentar
      if (e.denied) { await logout({ force: true }); throw new Error('La sesión expiró, vuelve a iniciar sesión'); }
      throw e;
    }
  };
  return navigator.locks?.request ? navigator.locks.request('pos-session', renew) : renew();
}

async function api(path, opts = {}) {
  try { return await request(path, opts); } catch (e) { throw netError(e); }
}
async function request(path, { timeout = NET_TIMEOUT, renewed = false, ...opts } = {}) {
  const t = await accessToken();
  const r = await fetch(cfg.url + path, {
    signal: AbortSignal.timeout(timeout),
    ...opts,
    headers: { apikey: cfg.anonKey, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  // La nube ya no acepta la sesión aunque aquí parezca vigente (p. ej. la hora del equipo está mal): se renueva una vez
  if (r.status === 401 && !renewed && session) {
    if (session.access_token === t) session.expires_at = 0;
    return request(path, { timeout, renewed: true, ...opts });
  }
  if (!r.ok) {
    const txt = await r.text();
    let msg = txt;
    try { const j = JSON.parse(txt); msg = j.error || j.message || j.msg || txt; } catch { /* texto plano */ }
    const e = new Error(msg || `HTTP ${r.status}`);
    e.status = r.status;
    try { e.code = JSON.parse(txt).code; } catch { /* texto plano */ }
    throw e;
  }
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r.text();
}

// Llama a una función SQL (RPC) del servidor
export async function rpc(name, args = {}) {
  if (offline()) throw new Error('Sin conexión a internet');
  return api(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(args) });
}

// Llama a una Edge Function de Supabase (Mercado Pago, IA)
export async function callFunction(name, body) {
  if (offline()) throw new Error('Sin conexión a internet');
  if (!status.configured) throw new Error('Configura Supabase en Ajustes');
  return api(`/functions/v1/${name}`, { method: 'POST', body: JSON.stringify(body), timeout: FN_TIMEOUT });
}

export function schedule() {
  clearTimeout(timer);
  timer = setTimeout(syncNow, 1500);
  pendingCount().then((n) => { status.pending = n; emit(); });
}

export function syncNow() {
  if (running) { again = true; return running; }
  runningAt = Date.now();
  const mine = (async () => {
    try {
      status.pending = await pendingCount();
      if (navigator.onLine) status.online = true;
      if (!status.configured || !session) { status.failSince = null; return; }
      status.syncing = true;
      emit();
      // Una parte que falla no detiene a las demás: si una foto o una tabla no suben, las ventas sí, y también se descarga.
      // Solo si no hay comunicación se deja todo para el siguiente intento.
      const errors = [];
      const step = async (fn) => { try { return await fn(); } catch (e) { if (e.net || !session) throw e; errors.push(e); return 0; } };
      let imgError = null;
      await pushImages().catch((e) => { imgError = e; });
      await step(push);
      const changed = await step(async () => { const n = await pull(); status.pulledOnce = true; return n; });
      if (changed) dataListeners.forEach((f) => f());
      if (imgError) errors.push(imgError);
      status.online = true;
      if (errors.length) throw errors[0];
      status.lastSync = new Date().toISOString();
      status.failSince = null;
      await db.setMeta('lastSync', status.lastSync);
      status.error = missing.length ? 'Falta actualizar la base de datos: vuelve a ejecutar supabase/schema.sql en Supabase'
        : status.rejected ? `${status.rejected} cambio(s) que la nube no aceptó` : '';
    } catch (e) {
      status.error = e.message || String(e);
      if (e.net) status.online = navigator.onLine;
      status.failSince = session ? status.failSince || new Date().toISOString() : null;
    } finally {
      status.syncing = false;
      try { status.pending = await pendingCount(); status.stuckSince = await oldestPending(); } catch { /* se vuelve a leer en el siguiente intento */ }
      emit();
    }
  })().finally(() => {
    if (running !== mine) return; // se dejó de esperar a esta y ya hay otra
    running = null;
    if (again) { again = false; syncNow(); }
  });
  running = mine;
  return running;
}

// Sube (o borra) en Supabase Storage las fotos guardadas en la cola
async function pushImages() {
  const items = await db.listImageQueue();
  for (const it of items) {
    try {
      if (it.op === 'upload') {
        const blob = await db.getImage(it.path);
        if (blob) {
          await api(`/storage/v1/object/${IMAGE_BUCKET}/${it.path}`, {
            method: 'POST',
            headers: { 'Content-Type': blob.type || 'image/webp', 'x-upsert': 'true', 'cache-control': '31536000' },
            body: blob,
          });
        }
      } else if (it.op === 'delete') {
        await api(`/storage/v1/object/${IMAGE_BUCKET}`, { method: 'DELETE', body: JSON.stringify({ prefixes: [it.path] }) });
      }
      await db.deleteImageQueue(it.seq);
    } catch (e) {
      // Sin permiso, archivo inválido o ya borrado: se aparta para no trabar la cola
      if ([400, 403, 404, 413, 415].includes(e.status)) {
        await db.deleteImageQueue(it.seq);
        if (it.op === 'upload' && e.status !== 404) {
          const prev = (await db.getMeta('rejected')) || [];
          await db.setMeta('rejected', [...prev, { table: 'fotos', row: { name: it.name || it.path }, at: new Date().toISOString(), user: session?.email }].slice(-500));
          countRejected((await db.getMeta('rejected')) || []);
        }
      } else throw e;
    }
  }
}

// Un registro que nunca va a entrar no debe detener a los demás: sin permiso (403) o con un dato que la base no acepta
// (códigos 22xxx y 23xxx de Postgres, p. ej. una cantidad demasiado grande). Las demás fallas (internet, columna que falta) sí esperan.
const rejectKind = (e) => (e.status === 403 ? 'perm' : /^2[23]/.test(String(e.code || '')) ? 'data' : '');

async function push() {
  const items = await db.listOutbox();
  if (!items.length) return;
  const byTable = new Map();
  for (const it of items) {
    if (!byTable.has(it.table)) byTable.set(it.table, new Map());
    byTable.get(it.table).set(it.record.id, it.record); // se queda la última versión
  }
  const upsert = (table, rows) => api(`/rest/v1/${table}?on_conflict=id`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows),
  });
  const rejected = [];
  let failed = null;
  // Cada tabla se sube y sale de la cola por separado: si una falla, las demás (p. ej. las ventas) sí se suben
  for (const [table, map] of byTable) {
    const bad = [];
    try {
      const rows = [...map.values()].map((r) => db.normalize(table, r));
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        try {
          await upsert(table, chunk);
        } catch (e) {
          if (e.status === 404) throw new Error('Falta actualizar la base de datos: vuelve a ejecutar supabase/schema.sql en Supabase');
          if (!rejectKind(e)) throw e;
          // Se sube uno por uno y se apartan los rechazados para no trabar la cola
          for (const row of chunk) {
            try { await upsert(table, [row]); } catch (e2) { const why = rejectKind(e2); if (!why) throw e2; bad.push({ table, row, why, error: e2.message, at: new Date().toISOString(), user: session?.email }); }
          }
        }
      }
      await db.deleteOutbox(items.filter((i) => i.table === table).map((i) => i.seq));
      rejected.push(...bad);
    } catch (e) {
      failed = failed || e;
      if (e.net || !session) break; // sin comunicación no tiene caso seguir con las demás
    }
  }
  if (rejected.length) {
    // De cada registro queda solo el último intento; si ya se eliminó y tenía un dato inválido, no hay nada que conservar
    const ids = new Set(rejected.map((r) => r.row.id));
    const prev = ((await db.getMeta('rejected')) || []).filter((r) => !r.row?.id || !ids.has(r.row.id));
    // (ni sus movimientos de existencia: el de alta y el de baja se cancelan y ninguno llegó a la nube)
    const gone = new Set(rejected.filter((r) => r.why === 'data' && r.row.deleted).map((r) => r.row.id));
    const list = [...prev, ...rejected].filter((r) => !gone.has(r.row?.id) && !(r.why === 'data' && gone.has(r.row?.ref_id))).slice(-500);
    await db.setMeta('rejected', list);
    countRejected(list);
  }
  if (failed) throw failed;
}

export const rejectedChanges = async () => (await db.getMeta('rejected')) || [];
export async function clearRejected() { await db.setMeta('rejected', []); countRejected([]); emit(); }
// Vuelve a poner en la cola lo rechazado (p. ej. tras dar el permiso que faltaba). Si hay un cambio más nuevo esperando, ese manda.
export async function retryRejected() {
  const waiting = new Set((await db.listOutbox()).map((i) => i.record.id));
  await db.requeue((await rejectedChanges()).filter((r) => db.TABLES.includes(r.table) && r.row?.id && !waiting.has(r.row.id)));
  await clearRejected();
  return syncNow();
}

let missing = [];
async function pull() {
  missing = [];
  let changed = 0;
  const pending = new Set((await db.listOutbox()).map((i) => i.record.id));
  await accessToken(); // renueva la sesión antes de pedir en paralelo
  // Varias tablas a la vez (en el celular cada viaje a la nube tarda; una por una se sumaba)
  const queue = [...db.PULL_TABLES];
  const worker = async () => { for (let t; (t = queue.shift());) { const n = await pullTable(t, pending); changed += n; } };
  const results = await Promise.allSettled(Array.from({ length: 6 }, worker));
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
  return changed;
}

async function pullTable(table, pending) {
  let changed = 0;
  const cursor = (await db.getMeta(`cursor:${table}`)) || '1970-01-01T00:00:00Z';
  // 2 minutos de traslape para no perder registros; volver a recibirlos no hace daño
  const since = new Date(new Date(cursor).getTime() - 120000).toISOString();
  let max = cursor;
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    let rows;
    try {
      rows = await api(`/rest/v1/${table}?select=*&server_updated_at=gt.${encodeURIComponent(since)}&order=server_updated_at.asc,id.asc&limit=${PAGE}&offset=${offset}`);
    } catch (e) {
      if (e.status === 404) {
        if (db.PULL_ONLY.includes(table)) throw new Error('Falta actualizar la base de datos: vuelve a ejecutar supabase/schema.sql en Supabase');
        missing.push(table); // tabla nueva que aún no existe en la nube: se sigue con las demás
        break;
      }
      throw e;
    }
    for (const r of rows) if (r.server_updated_at > max) max = r.server_updated_at;
    if (rows.length) changed += await db.mergeRemote(table, rows, pending);
    if (rows.length < PAGE) break;
  }
  if (!missing.includes(table)) await db.setMeta(`cursor:${table}`, max);
  return changed;
}
