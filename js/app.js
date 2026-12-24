import * as db from './db.js';
import * as sync from './sync.js';
import * as imp from './importer.js';
import { VAPID_PUBLIC_KEY } from './config.js';
import { THEMES, THEME_VAR_NAMES, MASCOTS, seasonTheme, themeVars, mascotSVG, registerSVG, countSVG, boxSVG } from './themes.js';
import qrcode from './qrcode.js';
import { analyze, clock } from './analysis.js';
import { visitPattern, forecast, dailySales, packSize, suggestQty, rankSuppliers, addDays, daysBetween } from './visits.js';

// ---------- utilidades ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const fmt = (n) => money.format(Number(n) || 0);
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const dateTime = (iso) => new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' });
const byName = (a, b) => a.name.localeCompare(b.name, 'es');
// Etiqueta pequeña con el atajo de teclado (solo se ve en computadora)
const sc = (k) => `<kbd class="sc">${k}</kbd>`;
const isDesktop = () => matchMedia('(pointer: fine) and (min-width: 701px)').matches;
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const DEFAULT_NAME = 'Abarrotes Aracely';
const PAY = { cash: 'Efectivo', mp_point: 'Tarjeta (Mercado Pago Point)', card_other: 'Tarjeta (otra terminal)', transfer: 'Transferencia', credit: 'A cuenta (fiado)', split: 'Pago dividido' };
// Cobro dividido (payment_method = 'split'): payments = [{ method, amount }]. Los demás cobros son de un solo método por el total.
// El fiado no se combina: se carga completo a la cuenta del cliente.
const SPLIT_METHODS = ['cash', 'mp_point', 'card_other', 'transfer'];
const PAY_SHORT = { cash: 'Efectivo', mp_point: 'Tarjeta Point', card_other: 'Tarjeta', transfer: 'Transferencia', credit: 'A cuenta' };
const PAY_CLS = { cash: 'm-cash', mp_point: 'm-card', card_other: 'm-card', transfer: 'm-transfer', credit: 'm-credit' };
const salePays = (s) => (s.payment_method === 'split' && Array.isArray(s.payments) && s.payments.length
  ? s.payments.map((p) => ({ method: p.method, amount: Number(p.amount) || 0 }))
  : [{ method: s.payment_method, amount: Number(s.total) || 0 }]);
// Cuánto de la venta se pagó con un método
const paidWith = (s, m) => r2(salePays(s).filter((p) => p.method === m).reduce((t, p) => t + p.amount, 0));
const usesMethod = (s, m) => salePays(s).some((p) => p.method === m && p.amount > 0);
const payLabel = (s) => (s.payment_method === 'split' ? `Dividido: ${salePays(s).map((p) => `${PAY_SHORT[p.method] || p.method} ${fmt(p.amount)}`).join(' + ')}` : PAY[s.payment_method] || s.payment_method || '');
// Etiquetas de color del método de pago (en el registro de ventas)
const payChips = (s) => `<span class="paychips">${s.payment_method === 'split' ? '<span class="paysplit" title="Pago dividido">÷</span>' : ''}${salePays(s).map((p) => `<span class="paychip ${PAY_CLS[p.method] || ''}">${esc(PAY_SHORT[p.method] || p.method || '—')}${s.payment_method === 'split' ? ` <b>${fmt(p.amount)}</b>` : ''}</span>`).join('')}</span>`;
const PO_STATUS = { draft: 'Borrador', sent: 'Enviada', received: 'Recibida', cancelled: 'Cancelada' };

// ---------- permisos ----------
// El administrador tiene todos. A cada cajero se le activan/desactivan individualmente.
// Vender siempre está permitido para cualquier usuario activo.
const PERMS = [
  ['free_amount', 'Cobrar monto libre (sin producto)'],
  ['cancel_sales', 'Cancelar ventas'],
  ['returns', 'Hacer devoluciones (totales o parciales)'],
  ['cash_cut', 'Hacer corte y cerrar la caja'],
  ['cash_moves', 'Registrar ingresos y egresos de efectivo'],
  ['reports', 'Ver reportes de todas las ventas'],
  ['see_costs', 'Ver costos y utilidad'],
  ['products_edit', 'Crear y editar productos y precios'],
  ['stock_adjust', 'Ajustar existencias (conteos, mermas) y fabricar'],
  ['import_products', 'Importar productos desde Excel'],
  ['purchases', 'Compras y gastos: órdenes de compra, recibir mercancía y registrar gastos'],
  ['ai_tickets', 'Analizar tickets de compra con IA'],
  ['settings', 'Configurar negocio, terminal y respaldos'],
];
const DEFAULT_CASHIER_PERMS = { free_amount: true, cash_cut: true, returns: true };
const realMe = () => (sync.status.loggedIn ? S.staff.find((x) => x.id === sync.userId()) || null : null);
// Vista previa: el administrador ve la app con los permisos de un cajero. No se guarda nada mientras dura.
const previewStaff = () => (S.previewAs && realMe()?.role === 'admin' ? S.staff.find((x) => x.id === S.previewAs && !x.deleted) || null : null);
const me = () => previewStaff() || realMe();
class PreviewBlocked extends Error {}
function blockInPreview() {
  if (!previewStaff()) return;
  toast(`Vista previa como ${previewStaff().name || previewStaff().email}: esta acción sí está permitida, pero no se guarda nada`, 'ok');
  throw new PreviewBlocked('vista previa');
}
addEventListener('unhandledrejection', (e) => { if (e.reason instanceof PreviewBlocked) e.preventDefault(); });
// local: sin nube (administrador, todo permitido) · locked: dispositivo ligado a la nube sin sesión
// pending: esperando descargar permisos · noaccess: usuario sin alta o desactivado · ok
function accessMode() {
  if (!sync.status.loggedIn) return sync.status.bound ? 'locked' : 'local';
  const m = me();
  if (!m) return sync.status.pulledOnce ? 'noaccess' : 'pending';
  return m.active && !m.deleted ? 'ok' : 'noaccess';
}
function can(perm) {
  const mode = accessMode();
  if (mode === 'local') return true;
  if (mode !== 'ok') return false;
  const m = me();
  return m.role === 'admin' || !!m.permissions?.[perm];
}
const isAdmin = () => accessMode() === 'local' || (accessMode() === 'ok' && me().role === 'admin');
const guard = (perm, fn) => (...a) => (can(perm) ? fn(...a) : toast('No tienes permiso para esta acción', 'err'));
const VIEW_ALLOWED = {
  sell: () => true, cash: () => true, products: () => true, settings: () => true, customers: () => true,
  sales: () => can('returns') || can('cancel_sales') || can('reports'),
  purchases: () => can('purchases') || can('ai_tickets'),
  reports: () => can('reports'),
  day: () => isAdmin(),
  make: () => can('stock_adjust'),
  schedule: () => true, // todos ven los horarios; solo el administrador los cambia
};

// ---------- estado ----------
const S = {
  view: 'sell', products: [], suppliers: [], sales: [], pos: [], staff: [], movements: [], changes: [], stock: new Map(), localImgs: new Map(),
  cart: [], search: '', prodSearch: '', range: 'today', settings: {}, device: null,
  returns: [], returnsBySale: new Map(), appSettings: new Map(), salesSearch: '', salesRange: 'today', salesLimit: 100,
  customers: [], debtMoves: [], tortilla: [], counts: [], dayDate: '', balances: new Map(), debtSearch: '', debtFilter: 'pending', custSearch: '', custFilter: 'frequent', acctFrom: 'debts', resIdx: -1, cartSel: -1, shifts: [], schedWeek: '', visits: [],
  repTab: 'sales', repFrom: '', repTo: '', repOpen: new Set(), mg: { q: '', cat: null, sort: 'profit', scope: 'sold', limit: 100 },
  expenses: [], purchFilter: { q: '', sup: '', type: 'all' }, purchLimit: 100,
};

async function loadAll() {
  const [p, su, sa, po, mv, pc, cs, cm, sr, aps, cu, dm, tr, sco, ibx, wsh, exs, svs] = await Promise.all(db.TABLES.map((t) => db.getAll(t)));
  S.products = p.filter((x) => !x.deleted).sort(byName);
  S.suppliers = su.filter((x) => !x.deleted).sort(byName);
  S.sales = sa.filter((x) => !x.deleted).sort((a, b) => b.created_at.localeCompare(a.created_at));
  S.pos = po.filter((x) => !x.deleted).sort((a, b) => b.created_at.localeCompare(a.created_at));
  S.staff = (await db.getAll('staff')).filter((x) => !x.deleted);
  for (const path of await db.imagePaths()) {
    if (S.localImgs.has(path)) continue;
    const blob = await db.getImage(path);
    if (blob) S.localImgs.set(path, URL.createObjectURL(blob));
  }
  S.stock = new Map();
  S.movements = mv.filter((m) => !m.deleted);
  S.changes = pc.filter((c) => !c.deleted);
  S.cashSessions = cs.filter((x) => !x.deleted);
  S.cashMoves = cm.filter((x) => !x.deleted);
  S.returns = sr.filter((x) => !x.deleted).sort((a, b) => b.created_at.localeCompare(a.created_at));
  S.appSettings = new Map(aps.filter((x) => !x.deleted).map((x) => [x.id, x]));
  S.customers = cu.filter((x) => !x.deleted).sort(byName);
  S.debtMoves = dm.filter((x) => !x.deleted).sort((a, b) => b.created_at.localeCompare(a.created_at));
  S.tortilla = tr.filter((x) => !x.deleted).sort((a, b) => a.created_at.localeCompare(b.created_at));
  S.counts = sco.filter((x) => !x.deleted).sort((a, b) => b.created_at.localeCompare(a.created_at));
  S.inbox = (ibx || []).filter((x) => !x.deleted).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  S.shifts = (wsh || []).filter((x) => !x.deleted);
  S.expenses = (exs || []).filter((x) => !x.deleted);
  S.visits = (svs || []).filter((x) => !x.deleted);
  S.balances = new Map();
  for (const m of S.debtMoves) {
    const b = balanceOf(m.customer_id);
    const sign = m.type === 'charge' ? 1 : -1;
    if (m.kind === 'bottles') {
      const k = norm(m.item || 'Envase');
      const e = b.bottles.get(k) || { label: m.item || 'Envase', qty: 0 };
      e.qty = r2(e.qty + sign * Number(m.amount));
      b.bottles.set(k, e);
    } else b.money = r2(b.money + sign * Number(m.amount));
    S.balances.set(m.customer_id, b);
  }
  S.returnsBySale = new Map();
  for (const r of S.returns) { if (!S.returnsBySale.has(r.sale_id)) S.returnsBySale.set(r.sale_id, []); S.returnsBySale.get(r.sale_id).push(r); }
  // La caja es del negocio, no del dispositivo: si se abrió en el celular, la web usa esa misma.
  // Si por estar sin internet quedaron dos abiertas, todos usan la más reciente y las otras se avisan en Caja.
  const open = S.cashSessions.filter((x) => x.status === 'open').sort((a, b) => String(b.opened_at).localeCompare(String(a.opened_at)));
  S.session = open[0] || null;
  S.otherOpen = open.slice(1);
  for (const m of S.movements) S.stock.set(m.product_id, r2((S.stock.get(m.product_id) || 0) + Number(m.qty)));
  // Llevan existencia todos menos los perecederos y los marcados "No maneja inventario"; los que nunca tuvieron movimientos empiezan en 0
  S.tracked = new Set(S.products.filter((p) => !isPerishable(p) && !noStock(p)).map((p) => p.id));
}
const stockOf = (id) => S.stock.get(id) || 0;
// "No maneja inventario" (solo lo cambia el administrador; el servidor también lo exige). Sus ventas y compras siguen
// dejando movimientos en el historial, pero la existencia no se muestra, no avisa y no se cuenta ni se ajusta.
const noStock = (p) => p?.no_stock === true;
const noStockToast = (p) => toast(`${p.name} no maneja inventario`, 'err');
// Existencia baja: solo productos con control de existencia (algún movimiento) que estén en su mínimo o por debajo.
// Los que nunca tuvieron movimientos (p. ej. "stock indefinido" en Mercado Pago) no cuentan.
const isLow = (p) => p.active !== false && S.tracked.has(p.id) && stockOf(p.id) <= (Number(p.min_stock) || 0);
// En negativo: se vendió más de lo que el sistema sabía que había (los que no llevan existencia no cuentan).
const isNegative = (p) => p.active !== false && S.tracked.has(p.id) && stockOf(p.id) < 0;
const product = (id) => S.products.find((x) => x.id === id);

// ---------- fotos de productos ----------
// La foto tomada en este dispositivo se muestra desde aquí mismo; las demás, desde Supabase Storage
// (el service worker las guarda para verlas sin internet).
const imgSrc = (p) => (p?.image_path ? S.localImgs.get(p.image_path) || sync.imageUrl(p.image_path) : '');
const imgTag = (p, cls) => { const src = imgSrc(p); return src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async" data-onerr="self">` : ''; };

// Reduce la foto a máx. 480 px y la convierte a WebP (o JPEG si el navegador no sabe WebP),
// bajando la calidad hasta que pese menos de ~60 KB.
async function compressImage(file, max = 480, limit = 60 * 1024) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { bmp = await createImageBitmap(file); }
  const encode = (size, q) => new Promise((resolve) => {
    const scale = Math.min(1, size / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    c.toBlob((b) => {
      if (b && b.type === 'image/webp') return resolve({ blob: b, w: c.width, h: c.height });
      c.toBlob((j) => resolve({ blob: j, w: c.width, h: c.height }), 'image/jpeg', q);
    }, 'image/webp', q);
  });
  let last;
  for (const [size, q] of [[max, 0.78], [max, 0.62], [400, 0.55], [320, 0.5]]) {
    last = await encode(size, q);
    if (last.blob.size <= limit) break;
  }
  bmp.close?.();
  return last;
}
const kb = (n) => `${Math.max(1, Math.round(n / 1024))} KB`;

// Pone una foto ya optimizada a un producto (se sube a la nube al sincronizar) y borra la anterior
async function attachImage(rec, img) {
  const oldPath = rec.image_path || '';
  rec.image_path = `${rec.id}/${Date.now()}.${img.blob.type === 'image/webp' ? 'webp' : 'jpg'}`;
  await db.putImage(rec.image_path, img.blob);
  await db.queueImage({ op: 'upload', path: rec.image_path, name: rec.name });
  S.localImgs.set(rec.image_path, URL.createObjectURL(img.blob));
  if (oldPath && oldPath !== rec.image_path) await db.queueImage({ op: 'delete', path: oldPath });
}

// ---------- fotos desde internet ----------
// Fuentes gratuitas que se consultan directo desde el navegador: Open Food Facts (catálogo abierto
// de productos de súper; busca por código de barras y por nombre) y Wikimedia Commons (fotos genéricas).
// Para cualquier otra página se pega el enlace de la imagen.
async function fetchJson(url, ms = 9000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { signal: c.signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.json(); } finally { clearTimeout(t); }
}
const cleanBrand = (b) => String(b).replace(/^[a-z]{2}:/, '');
// "Galletas Marías Gamesa 170g" → "galletas OR marias OR gamesa OR 170g": el buscador exige todas las
// palabras si no se unen con OR; así trae primero los que más coinciden.
const STOP = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'sin', 'y', 'en', 'para', 'a', 'pz', 'pza', 'pzas', 'x']);
const offQuery = (name) => [...new Set(norm(name).replace(/[^a-z0-9ñ.]+/g, ' ').split(' ').filter((w) => w && !STOP.has(w)))].slice(0, 8).join(' OR ');
async function searchImages({ name = '', barcode = '' }, { commons = false } = {}) {
  const out = [];
  const seen = new Set();
  const add = (x) => { if (x.url && !seen.has(x.url)) { seen.add(x.url); out.push(x); } };
  const bc = String(barcode || '').replace(/\D/g, '');
  const term = String(name || '').trim();
  const tasks = [];
  if (bc.length >= 8) {
    tasks.push(fetchJson(`https://world.openfoodfacts.org/api/v2/product/${bc}.json?fields=product_name,brands,image_front_url,image_url`).then((j) => {
      if (j.status === 1) add({ url: j.product.image_front_url || j.product.image_url, title: j.product.product_name || '', exact: true, source: 'Mismo código de barras' });
    }).catch(() => {}));
  }
  if (offQuery(term)) {
    tasks.push(fetchJson(`https://search.openfoodfacts.org/search?q=${encodeURIComponent(offQuery(term))}&page_size=24&fields=code,product_name,brands,image_front_url`).then((j) => {
      for (const h of j.hits || []) add({ url: h.image_front_url, title: [h.product_name, (h.brands || []).map(cleanBrand).join(', ')].filter(Boolean).join(' · '), exact: !!bc && h.code === bc, source: 'Open Food Facts' });
    }).catch(() => {}));
  }
  if (term && commons) {
    tasks.push(fetchJson(`https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(`filetype:bitmap ${term}`)}&gsrnamespace=6&gsrlimit=10&prop=imageinfo&iiprop=url&iiurlwidth=400&format=json&origin=*`).then((j) => {
      for (const pg of Object.values(j.query?.pages || {}).sort((a, b) => a.index - b.index)) add({ url: pg.imageinfo?.[0]?.thumburl, title: pg.title.replace(/^File:/, '').replace(/\.\w+$/, ''), source: 'Wikimedia Commons' });
    }).catch(() => {}));
  }
  await Promise.all(tasks);
  return out.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0));
}
// Descarga la imagen y la optimiza igual que una foto tomada con la cámara.
// Si el sitio no deja descargarla desde el navegador, se pide a la función image-fetch de Supabase.
async function downloadImage(url) {
  let blob = null;
  try {
    const r = await fetch(url, { mode: 'cors', referrerPolicy: 'no-referrer' });
    if (r.ok) blob = await r.blob();
  } catch { /* el sitio no permite descargarla directo */ }
  if (!blob || !/^image\//.test(blob.type)) {
    let j;
    try { j = await sync.callFunction('image-fetch', { url }); } catch (e) {
      throw new Error(/not found|404|failed to fetch/i.test(e.message) ? 'Ese sitio no deja descargar la imagen. Prueba con otra, o guárdala y súbela con "Agregar foto".' : e.message);
    }
    const bin = atob(j.data);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    blob = new Blob([u8], { type: j.type });
  }
  return compressImage(blob);
}
const googleImagesUrl = (q) => `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(q)}`;
const webThumbs = (list, selected) => list.map((x, i) => `<button type="button" class="wi-opt ${selected === i ? 'on' : ''}" data-i="${i}" title="${esc(`${x.title}${x.title ? ' · ' : ''}${x.source}`)}">
  <img src="${esc(x.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-onerr="parent">${x.exact ? '<span class="wi-tag">Código</span>' : ''}</button>`).join('');

// Panel de búsqueda de imágenes dentro de un contenedor. onPick(url) recibe la imagen elegida.
function webImagePanel(box, { name, barcode, onPick }) {
  box.innerHTML = `<div class="web-img">
    <div class="row gap"><input type="search" class="wiQ" value="${esc(name)}" placeholder="Nombre del producto"><button type="button" class="btn wiGo">Buscar</button></div>
    <div class="wi-grid wiRes"></div>
    <p class="muted wiMsg"></p>
    <div class="row gap wrap"><button type="button" class="btn sm ghost wiMore">Más fotos (Wikimedia)</button>
      <a class="btn sm ghost wiGoogle" target="_blank" rel="noopener">Buscar en Google Imágenes ↗</a></div>
    <div class="row gap"><input class="wiUrl" inputmode="url" placeholder="…o pega aquí el enlace de una imagen"><button type="button" class="btn wiUse">Usar</button></div>
    <small class="muted">En Google Imágenes abre la foto, mantén presionado (o clic derecho) → <i>Copiar dirección de la imagen</i> y pégala aquí.</small>
  </div>`;
  let list = [];
  const q = $('.wiQ', box);
  $('.wiGoogle', box).href = googleImagesUrl(name);
  const go = async (commons = false) => {
    const term = q.value.trim();
    $('.wiGoogle', box).href = googleImagesUrl(term || name);
    if (!term && !barcode) return;
    if (!navigator.onLine) { $('.wiMsg', box).textContent = 'Sin conexión a internet.'; return; }
    $('.wiMsg', box).innerHTML = '<span class="spinner"></span> Buscando…';
    const more = await searchImages({ name: term, barcode: term === name ? barcode : '' }, { commons });
    list = commons ? [...list, ...more.filter((m) => !list.some((x) => x.url === m.url))] : more;
    $('.wiRes', box).innerHTML = webThumbs(list, -1);
    $('.wiMsg', box).textContent = list.length ? 'Toca la imagen que corresponde al producto.' : 'No se encontraron fotos. Prueba con menos palabras, con "Más fotos" o con Google Imágenes.';
  };
  $('.wiGo', box).addEventListener('click', () => go());
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  $('.wiMore', box).addEventListener('click', () => go(true));
  $('.wiRes', box).addEventListener('click', (e) => { const b = e.target.closest('.wi-opt'); if (b) onPick(list[Number(b.dataset.i)].url); });
  $('.wiUse', box).addEventListener('click', () => { const u = $('.wiUrl', box).value.trim(); if (!/^https?:\/\//i.test(u)) return toast('Pega un enlace que empiece con http', 'err'); onPick(u); });
  go();
}

// Asistente: busca foto para todos los productos activos que no tienen, de 20 en 20.
function bulkImagesModal() {
  const pending = S.products.filter((p) => !p.image_path && p.active !== false);
  if (!pending.length) return toast('Todos los productos activos ya tienen foto', 'ok');
  if (!navigator.onLine) return toast('Se necesita internet para buscar fotos', 'err');
  const PAGE = 20;
  let page = 0;
  const rows = new Map(); // id del producto → { list, sel }
  const chosenCount = () => [...rows.values()].filter((r) => r.sel >= 0).length;
  const draw = () => {
    const slice = pending.slice(page * PAGE, (page + 1) * PAGE);
    const left = pending.length - (page + 1) * PAGE;
    openModal(`<h2><i class="ic ic-camera"></i> Fotos desde internet</h2>
      <p class="muted">${pending.length} producto(s) sin foto. Se buscan por código de barras y por nombre en <b>Open Food Facts</b> (catálogo abierto de productos). Las que coinciden por código de barras ya vienen marcadas; en las demás toca la correcta, o usa <b>Otra…</b> para buscar distinto o pegar un enlace.</p>
      <div class="row gap wrap"><button class="btn sm" id="biFirst">Marcar la primera opción en todos</button><button class="btn sm ghost" id="biNone">Desmarcar todos</button></div>
      <div class="bi-list">${slice.map((p) => `<div class="bi-row" data-id="${p.id}">
        <div class="bi-name"><b>${esc(p.name)}</b><br><small class="muted">${esc(p.barcode || p.sku || '')}</small></div>
        <button class="btn sm ghost bi-more">Otra…</button>
        <div class="wi-grid bi-opts"><small class="muted"><span class="spinner"></span> Buscando…</small></div>
        <div class="bi-panel"></div></div>`).join('')}</div>
      <div class="row gap end wrap">
        ${page > 0 ? '<button class="btn ghost" id="biPrev">← Anteriores</button>' : ''}
        ${left > 0 ? `<button class="btn ghost" id="biNext">Siguientes ${Math.min(PAGE, left)} →</button>` : ''}
        <span class="grow"></span><button class="btn ghost" data-action="close">Cerrar</button>
        <button class="btn primary" id="biSave">Guardar <span id="biCount">${chosenCount()}</span> foto(s)</button></div>`, { wide: true });
    const count = () => { const el = $('#biCount'); if (el) el.textContent = chosenCount(); };
    const paint = (p) => {
      const r = rows.get(p.id);
      const el = $(`.bi-row[data-id="${p.id}"] .bi-opts`);
      if (!el || !r) return;
      el.innerHTML = r.list.length ? webThumbs(r.list.slice(0, 6), r.sel) : '<small class="muted">Sin resultados: usa "Otra…"</small>';
    };
    for (const p of slice) {
      const row = $(`.bi-row[data-id="${p.id}"]`);
      row.querySelector('.bi-opts').addEventListener('click', (e) => {
        const b = e.target.closest('.wi-opt');
        const r = rows.get(p.id);
        if (!b || !r) return;
        r.sel = r.sel === Number(b.dataset.i) ? -1 : Number(b.dataset.i);
        paint(p); count();
      });
      row.querySelector('.bi-more').addEventListener('click', () => {
        const panel = row.querySelector('.bi-panel');
        if (panel.innerHTML) { panel.innerHTML = ''; return; }
        webImagePanel(panel, { name: p.name, barcode: p.barcode, onPick: (url) => {
          const r = rows.get(p.id) || { list: [], sel: -1 };
          r.list = [{ url, title: '', source: 'Elegida a mano' }, ...r.list.filter((x) => x.url !== url)];
          r.sel = 0;
          rows.set(p.id, r);
          panel.innerHTML = '';
          paint(p); count();
        } });
      });
    }
    slice.filter((p) => rows.has(p.id)).forEach(paint);
    // Busca de 3 en 3 para no saturar el servicio gratuito
    const todo = slice.filter((p) => !rows.has(p.id));
    let k = 0;
    const worker = async () => {
      while (k < todo.length) {
        const p = todo[k++];
        let list = [];
        try { list = await searchImages(p); } catch { /* sin resultados */ }
        if (!rows.has(p.id)) rows.set(p.id, { list, sel: list[0]?.exact ? 0 : -1 });
        paint(p); count();
      }
    };
    Promise.all([worker(), worker(), worker()]);
    $('#biFirst').addEventListener('click', () => { for (const p of slice) { const r = rows.get(p.id); if (r?.list.length) { r.sel = 0; paint(p); } } count(); });
    $('#biNone').addEventListener('click', () => { for (const p of slice) { const r = rows.get(p.id); if (r) { r.sel = -1; paint(p); } } count(); });
    $('#biPrev')?.addEventListener('click', () => { page--; draw(); });
    $('#biNext')?.addEventListener('click', () => { page++; draw(); });
    $('#biSave').addEventListener('click', async () => {
      const picks = [...rows.entries()].filter(([, r]) => r.sel >= 0);
      if (!picks.length) return toast('Elige al menos una foto', 'err');
      const btn = $('#biSave');
      btn.disabled = true;
      const pairs = [];
      let fails = 0;
      for (const [id, r] of picks) {
        btn.textContent = `Descargando ${pairs.length + fails + 1} de ${picks.length}…`;
        const p = product(id);
        if (!p || p.image_path) continue;
        try {
          const rec = { ...p };
          await attachImage(rec, await downloadImage(r.list[r.sel].url));
          pairs.push(['products', rec]);
        } catch { fails++; }
      }
      closeModal();
      if (pairs.length) await saveMany(pairs);
      toast(`${pairs.length} foto(s) guardadas${fails ? ` · ${fails} no se pudieron descargar (intenta con otra imagen)` : ''}`, fails ? '' : 'ok');
    });
  };
  draw();
}

async function refresh() { await loadAll(); render(); }

const userName = () => me()?.name || sync.userEmail() || 'Administrador';

// Agrega al guardado un registro de historial por cada cambio de precio o costo.
// ctx: { source: manual | purchase | ai_ticket | import, ref_id, note }
function withHistory(pairs, ctx = {}) {
  const extra = [];
  for (const [table, rec] of pairs) {
    if (table !== 'products') continue;
    const prev = S.products.find((x) => x.id === rec.id);
    for (const field of ['price', 'cost']) {
      const nv = r2(rec[field]);
      const ov = prev ? r2(prev[field]) : null;
      const changed = prev ? nv !== ov : (field === 'price' || nv !== 0);
      if (!changed || rec.deleted) continue;
      extra.push(['product_changes', {
        id: uuid(), product_id: rec.id, field, old_value: ov, new_value: nv,
        source: ctx.source || 'manual', ref_id: ctx.ref_id || null,
        note: ctx.note || (prev ? '' : 'Alta del producto'), user_name: userName(), device_id: S.device.id,
      }]);
    }
  }
  return [...pairs, ...extra];
}
// Cantidades imposibles (casi siempre un código de barras escaneado en un campo de número): no se guardan, porque la nube no las acepta.
const MAX_NUM = 1e7;
const MAX_CASH = 1e6; // al cobrar se revisa antes, para que una venta nunca se quede a medias
function blockHugeNumbers(pairs) {
  if (pairs.some(([, r]) => r.deleted)) return; // quitar un registro malo siempre se permite
  if (!pairs.some(([, r]) => Object.values(r).some((v) => typeof v === 'number' && Math.abs(v) >= MAX_NUM))) return;
  toast('No se guardó: una cantidad es demasiado grande. Revisa que no se haya escaneado un código de barras en ese campo.', 'err');
  throw new PreviewBlocked('cantidad demasiado grande');
}
async function saveMany(pairs, ctx) { blockInPreview(); blockHugeNumbers(pairs); await db.saveMany(withHistory(pairs, ctx)); sync.schedule(); await refresh(); }

async function initDevice() {
  S.device = await db.updateMeta('device', (d) => d || { id: uuid(), prefix: Math.random().toString(36).slice(2, 5).toUpperCase(), counter: 0 });
  S.settings = (await db.getMeta('settings')) || { business_name: DEFAULT_NAME, ticket_footer: '¡Gracias por su compra!' };
  // Los dispositivos que se quedaron con el nombre genérico anterior toman el del negocio
  if (!S.settings.business_name || S.settings.business_name === 'Mi Negocio') { S.settings.business_name = DEFAULT_NAME; await db.setMeta('settings', S.settings); }
}
// El folio más alto ya usado por este dispositivo (ventas, compras, devoluciones, cajas y gastos comparten el contador)
function topFolio() {
  const re = new RegExp(`^[A-Z]+${S.device.prefix}-(\\d+)$`);
  return [S.sales, S.pos, S.returns, S.cashSessions, S.expenses].flat()
    .reduce((top, r) => Math.max(top, Number(re.exec(r.folio || '')?.[1] || 0)), 0);
}
// El contador guardado pudo quedar atrás de los folios ya usados (dos ventanas con versiones anteriores): se pone al día al abrir
async function fixFolioCounter() {
  const top = topFolio();
  S.device = await db.updateMeta('device', (d) => ({ ...(d || S.device), counter: Math.max(d?.counter || 0, S.device.counter, top) }));
}
async function nextFolio(kind) {
  blockInPreview(); // en vista previa no se gastan folios
  // Se toma el contador guardado y no el de la memoria: otra ventana de la app pudo haber avanzado
  S.device = await db.updateMeta('device', (d) => ({ ...(d || S.device), counter: Math.max(d?.counter || 0, S.device.counter) + 1 }));
  return `${kind}${S.device.prefix}-${String(S.device.counter).padStart(5, '0')}`;
}
const movement = (product_id, qty, type, ref_id, note) => ['stock_movements', { id: uuid(), product_id, qty: r2(qty), type, ref_id, note, user_name: userName(), device_id: S.device.id }];

// Para botones que guardan: mientras la primera vez no termina, los demás clics (o Enter) no hacen nada
const once = (fn) => { let busy = false; return async (...a) => { if (busy) return; busy = true; try { return await fn(...a); } finally { busy = false; } }; };

// ---------- UI base ----------
function toast(msg, kind = '', action) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-btn';
    b.textContent = action.label;
    b.addEventListener('click', () => { el.remove(); action.run(); });
    el.append(b);
  }
  $('#toasts').append(el);
  setTimeout(() => el.remove(), action ? 6000 : 3800);
}
// Diálogos propios de la app (en lugar de las ventanitas confirm y prompt del navegador). Se enciman a la ventana abierta
// sin cerrarla. Enter = la opción resaltada, Esc o clic afuera = No. Mientras están abiertos, los atajos de la
// app no reaccionan.
const DANGER_Q = /^¿(Eliminar|Borrar|Anular|Cancelar|Descartar|Quitar|Desactivar|Dejar|Cerrar la sesión)/;
function dialog(html, { onKey } = {}) {
  const prevFocus = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'dialog-wrap';
  wrap.innerHTML = `<div class="dialog" role="alertdialog" aria-modal="true">${html}</div>`;
  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    window.removeEventListener('keydown', key, true);
    wrap.remove();
    if (prevFocus?.isConnected) prevFocus.focus?.();
  };
  const key = (e) => {
    e.stopImmediatePropagation();
    if (e.key === 'Tab') { // el foco no se sale del diálogo
      const f = $$('button, input', wrap);
      const i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length]?.focus();
      return;
    }
    onKey?.(e);
  };
  window.addEventListener('keydown', key, true);
  document.body.append(wrap);
  return { wrap, close };
}
// safe: el foco queda en "No" (para que un Enter de más, p. ej. del lector de códigos, no confirme)
function ask(message, { yes = 'Sí', no = 'No', danger = DANGER_Q.test(message), safe = false } = {}) {
  return new Promise((resolve) => {
    let d;
    const done = (v) => { d.close(); resolve(v); };
    d = dialog(`<p class="dialog-msg">${esc(message).replace(/\n/g, '<br>')}</p>
      <div class="row gap end"><button type="button" class="btn ghost" data-r="0">${esc(no)}</button><button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-r="1">${esc(yes)}</button></div>`, {
      onKey: (e) => {
        if (e.key === 'Escape') { e.preventDefault(); done(false); }
        else if (e.key === 'Enter') { e.preventDefault(); done(document.activeElement?.dataset?.r !== '0'); }
      },
    });
    d.wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) done(b.dataset.r === '1'); else if (e.target === d.wrap) done(false); });
    $(`[data-r="${safe ? 0 : 1}"]`, d.wrap).focus();
  });
}

// ---------- cantidades que no hacen sentido ----------
// Antes de guardar se compara lo escrito con lo normal de ese producto o de la tienda; si algo se ve raro se pregunta, y
// quien captura decide. Los límites salen de los datos reales (dic 2026): 99.5 % de las ventas llevan 10 piezas o menos, y
// nunca se ha vendido ni comprado una fracción de pieza.
async function sensible(notes) {
  const list = [...new Set(notes.flat().filter(Boolean))];
  if (!list.length) return true;
  return ask(`Revisa antes de guardar:\n\n${list.slice(0, 6).map((t) => `• ${t}`).join('\n')}${list.length > 6 ? `\n• y ${list.length - 6} más` : ''}\n\n¿Es correcto?`, { yes: 'Sí, es correcto', no: 'Corregir', danger: false, safe: true });
}
const maxBought = (id) => S.movements.reduce((m, x) => (x.product_id === id && x.type === 'purchase' ? Math.max(m, Number(x.qty)) : m), 0);
const oddPiece = (p, q) => (!isBulk(p) && !Number.isInteger(r2(q)) ? `${p.name}: ${q} no es un número entero de piezas` : '');
const oddSale = (i) => {
  const p = product(i.product_id) || { name: i.name, unit: i.unit };
  if (isBulk(p) || i.unit === 'kg') return i.qty > 20 ? `${i.name}: ${kgFmt(i.qty)} en una sola venta` : '';
  return oddPiece(p, i.qty) || (i.qty > 30 ? `${i.name}: ${qtyFmt(i.qty, p.unit)} en una sola venta` : '');
};
// Existencia contada o ajustada: más de 100 y más de 5 veces lo que había o lo que se llega a comprar
const oddStock = (p, q) => oddPiece(p, q) || (q > 100 && q > 5 * Math.max(20, stockOf(p.id), maxBought(p.id)) ? `${p.name}: ${qtyFmt(q, p.unit)} en existencia (el sistema tiene ${qtyFmt(stockOf(p.id), p.unit)})` : '');
const oddCost = (p, c) => {
  const prev = Number(p.cost) || 0;
  if (prev > 0 && c > 0 && (c >= prev * 3 || c <= prev / 3)) return `${p.name}: costo de ${fmt(c)}; antes era ${fmt(prev)} (¿es por caja o por pieza?)`;
  if (c > 2000) return `${p.name}: costo de ${fmt(c)}`;
  return Number(p.price) > 0 && c > Number(p.price) ? `${p.name}: cuesta ${fmt(c)} y se vende en ${fmt(p.price)}` : '';
};
const oddBuy = (p, q, c) => [oddPiece(p, q) || (q > 100 && q > 3 * Math.max(20, maxBought(p.id)) ? `${p.name}: comprar ${qtyFmt(q, p.unit)} es mucho más de lo normal` : ''), oddCost(p, c)];
const oddPrice = (prev, rec) => {
  const a = Number(prev?.price) || 0, b = Number(rec.price) || 0;
  if (b <= 0) return `${rec.name}: el precio de venta queda en $0`;
  if (a > 0 && (b >= a * 3 || b <= a / 3)) return `${rec.name}: el precio cambia de ${fmt(a)} a ${fmt(b)}`;
  return b > 1000 ? `${rec.name}: precio de ${fmt(b)}` : '';
};
const oddMoney = (what, n, limit) => (n > limit ? `${what}: ${fmt(n)} es una cantidad muy alta` : '');
// Muestra un texto para copiarlo a mano (cuando el navegador no deja copiar solo)
function showCopy(title, text) {
  const d = dialog(`<p class="dialog-msg">${esc(title)}</p><input class="dialog-copy" readonly value="${esc(text)}">
    <div class="row gap end"><button type="button" class="btn primary" data-r="1">Listo</button></div>`, {
    onKey: (e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); d.close(); } },
  });
  d.wrap.addEventListener('click', (e) => { if (e.target.closest('[data-r]') || e.target === d.wrap) d.close(); });
  const inp = $('.dialog-copy', d.wrap); inp.focus(); inp.select();
}
let modalClose = null;
// Todas las ventanas se cierran solo con la X de la esquina superior derecha (o Esc). Un clic afuera ya no cierra:
// la X se resalta para indicar dónde está. dirty(): la ventana tiene algo capturado sin guardar (p. ej. un conteo);
// mientras sea así, Esc tampoco cierra, la X pregunta antes de descartar y el navegador avisa si se cierra la pestaña.
let modalDirty = null;
function openModal(html, { wide = false, onClose, dirty = null, dirtyMsg = '' } = {}) {
  const m = $('#modal');
  m.innerHTML = `<div class="modal-box ${wide ? 'wide' : ''}" tabindex="-1"><button type="button" class="modal-x" data-action="close-x" title="Cerrar" aria-label="Cerrar"><i class="ic ic-x"></i></button><div class="modal-body">${html}</div></div>`;
  // Los botones "Cerrar" o "Cancelar" de abajo sobran: la ventana se cierra con la X
  $$('.btn.ghost[data-action="close"]', m).forEach((b) => b.remove());
  $$('.row.end', m).forEach((r) => { if (!r.children.length) r.remove(); });
  m.classList.remove('hidden');
  modalClose = onClose || null;
  modalDirty = dirty ? { test: dirty, msg: dirtyMsg } : null;
  const first = $('input:not([type=hidden]),select,textarea', m);
  // El cursor pasa a la ventana (si no tiene casillas, a la ventana misma) para que el teclado no siga en lo de atrás
  if (matchMedia('(pointer:fine)').matches) (first || $('.modal-box', m)).focus();
  return m;
}
const modalIsDirty = () => !$('#modal').classList.contains('hidden') && !!modalDirty?.test();
// Resalta la X (clic afuera de la ventana, o Esc con algo sin guardar)
function nudgeModalX() {
  const x = $('#modal .modal-x');
  if (!x) return;
  x.classList.remove('nudge'); void x.offsetWidth; x.classList.add('nudge');
}
// La X: si hay algo sin guardar, pregunta antes (el foco queda en "No" para que un Enter de más no descarte)
async function closeModalX() {
  if (modalIsDirty() && !await ask(modalDirty.msg || '¿Cerrar sin guardar? Se perderá lo que capturaste.', { yes: 'Sí, cerrar sin guardar', no: 'No, seguir aquí', danger: true, safe: true })) return;
  closeModal();
}
function closeModal() {
  $('#modal').classList.add('hidden');
  $('#modal').innerHTML = '';
  modalDirty = null;
  const fn = modalClose; modalClose = null;
  if (fn) fn();
  if (S.view === 'sell' && isDesktop()) $('#sellSearch')?.focus();
}
// Ctrl+W, cerrar la pestaña o recargar con un conteo a medias: el navegador pregunta antes de salir
window.addEventListener('beforeunload', (e) => { if (modalIsDirty()) { e.preventDefault(); e.returnValue = ''; } });

function renderSyncBadge(st) {
  renderSyncBar(st);
  const b = $('#syncBadge');
  let txt, cls;
  if (!st.online) { txt = `Sin internet${st.pending ? ` · ${st.pending} por subir` : ''}`; cls = 'off'; }
  else if (!st.configured) { txt = 'Solo local'; cls = 'local'; }
  else if (!st.loggedIn) { txt = 'Sin sesión'; cls = 'err'; }
  else if (st.syncing) { txt = 'Sincronizando…'; cls = 'busy'; }
  else if (st.error) { txt = 'Error de sincronización'; cls = 'err'; }
  else if (st.pending) { txt = `${st.pending} por subir`; cls = 'busy'; }
  else { txt = 'Sincronizado'; cls = 'ok'; }
  b.innerHTML = `<span>${esc(txt)}</span>`; // en un <span> para que se recorte con … si no cabe
  b.className = `sync-badge ${cls}`;
  b.title = st.error || (st.lastSync ? `Última sincronización: ${dateTime(st.lastSync)}` : '');
}

// Aviso grande arriba de la pantalla: no se ha podido sincronizar (sin internet, la nube no responde, un error), hay ventas
// esperando sin sesión, los cambios llevan rato sin subir o la nube no aceptó algún dato. La app sigue intentando sola.
const STUCK_MS = 10 * 60 * 1000;
const FAIL_MS = 60 * 1000; // una falla de un momento no se avisa
let syncFailing = false;
function renderSyncBar(st) {
  let bar = $('#syncBar');
  const old = (iso, ms) => !!iso && Date.now() - Date.parse(iso) > ms;
  const failing = st.loggedIn && old(st.failSince, FAIL_MS);
  const noSession = st.configured && !st.loggedIn && st.pending > 0;
  const stuck = st.loggedIn && st.pending && old(st.stuckSince, STUCK_MS);
  if (syncFailing && !st.failSince && st.loggedIn) toast('Se volvió a sincronizar', 'ok');
  syncFailing = failing;
  const waiting = st.pending ? `<b>${st.pending} cambio(s)</b> esperan guardados en este equipo: no borres los datos del navegador.` : '';
  const html = failing
    ? `<span><i class="ic ic-alert"></i> <b>No se ha podido sincronizar${st.lastSync ? ` desde: ${dateTime(st.lastSync)}` : '.'}</b><br>${st.online ? `${esc(st.error || 'La nube no responde').replace(/[.\s]+$/, '')}.` : 'Este equipo no tiene internet.'} Puedes seguir vendiendo; la app lo sigue intentando cada 30 segundos. ${waiting}</span><button class="btn sm" data-action="sync-now">Intentar ahora</button>`
    : noSession ? `<span><i class="ic ic-alert"></i> <b>${st.pending} cambio(s) sin subir:</b> inicia sesión para sincronizarlos.</span>`
      : stuck ? `<span><b>${st.pending} cambio(s) de este equipo no se han subido desde ${dateTime(st.stuckSince)}.</b> Las ventas están guardadas aquí: no borres los datos del navegador y avisa al administrador.</span><button class="btn sm" data-action="sync-now">Intentar ahora</button>`
        : st.loggedIn && st.badData ? `<span><b>La nube no aceptó ${st.badData} registro(s) con un dato equivocado.</b> Lo demás sí se subió.</span><button class="btn sm" data-action="show-rejected">Ver cuál</button>` : '';
  if (!html) return bar?.remove();
  if (!bar) { bar = document.createElement('div'); bar.id = 'syncBar'; bar.setAttribute('role', 'alert'); $('#main').before(bar); }
  if (bar.dataset.html !== html) { bar.dataset.html = html; bar.innerHTML = html; }
}

function renderPreviewBar() {
  let bar = $('#previewBar');
  const p = previewStaff();
  if (!p) { bar?.remove(); document.body.classList.remove('previewing'); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'previewBar'; document.body.prepend(bar); }
  document.body.classList.add('previewing');
  bar.innerHTML = `<span>Vista previa como <b>${esc(p.name || p.email)}</b> · no se guarda nada</span><button class="btn sm" data-action="preview-exit">Volver a administrador</button>`;
}
function render() {
  applyTheme();
  renderPreviewBar();
  $('#brand').textContent = S.settings.business_name || DEFAULT_NAME;
  const mode = accessMode();
  const locked = !['local', 'ok'].includes(mode);
  if (!locked && !VIEW_ALLOWED[S.view]()) S.view = 'sell';
  $('#nav').classList.toggle('hidden', locked);
  $('#app').classList.toggle('locked', locked);
  $$('#nav button[data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === S.view);
    b.classList.toggle('hidden', !VIEW_ALLOWED[b.dataset.view]());
  });
  // Contador de productos pendientes de alta en Compras
  const pBtn = $('#nav button[data-view="purchases"]');
  if (pBtn) {
    const n = !locked && seesPending() ? pendingCount() : 0;
    let dot = $('.nav-count', pBtn);
    if (n && !dot) { dot = document.createElement('span'); dot.className = 'nav-count'; pBtn.append(dot); }
    if (dot) { if (n) dot.textContent = n > 99 ? '99+' : String(n); else dot.remove(); }
    pBtn.title = n ? `${n} producto(s) pendiente(s) de dar de alta` : '';
  }
  layoutNav();
  const u = me();
  $('#userChip').innerHTML = `<i class="ic ic-user"></i> <span>${esc(mode === 'local' ? 'Administrador (local)' : u ? `${u.name || u.email}${u.role === 'admin' ? ' · Administrador' : ''}` : sync.status.email || 'Sin sesión')}</span>`;
  if (locked) { $('#main').innerHTML = viewLock(mode); afterRender.lock($('#main')); return; }
  const views = { day: viewDay, sell: viewSell, sales: viewSales, cash: viewCash, customers: viewCustomers, products: viewProducts, purchases: viewPurchases, reports: viewReports, schedule: viewSchedule, make: viewMake, settings: viewSettings };
  const main = $('#main');
  main.innerHTML = views[S.view]();
  afterRender[S.view]?.(main);
}
const afterRender = {};

// Menú en el celular (barra de abajo): caben NAV_MOBILE_MAX botones. Si quien entra ve más secciones, se quedan las
// más usadas (NAV_PRIMARY) y las demás pasan al botón «Más». En computadora el menú lateral muestra todas.
// Ajustes no cuenta: en el celular está arriba, junto al usuario.
const NAV_PRIMARY = ['sell', 'sales', 'cash', 'products', 'purchases'];
const NAV_MOBILE_MAX = 6;
function layoutNav() {
  const btns = $$('#nav button[data-view]').filter((b) => !b.classList.contains('hidden') && b.dataset.view !== 'settings');
  const rank = (b) => { const i = NAV_PRIMARY.indexOf(b.dataset.view); return i < 0 ? 99 : i; };
  const keep = new Set([...btns].sort((a, b) => rank(a) - rank(b)).slice(0, NAV_MOBILE_MAX - 1));
  const crowded = btns.length > NAV_MOBILE_MAX;
  $$('#nav button[data-view]').forEach((b) => b.classList.toggle('nav-over', crowded && btns.includes(b) && !keep.has(b)));
  const over = btns.filter((b) => b.classList.contains('nav-over'));
  const more = $('#navMore');
  more.classList.toggle('hidden', !over.length);
  more.classList.toggle('active', over.some((b) => b.dataset.view === S.view));
  more.classList.toggle('has-dot', over.some((b) => $('.nav-count', b)));
}
function navMoreMenu() {
  const over = $$('#nav button.nav-over[data-view]').filter((b) => !b.classList.contains('hidden'));
  openModal(`<h2>Más secciones</h2>
    <div class="more-grid">${over.map((b) => `<button class="more-item ${b.dataset.view === S.view ? 'active' : ''}" data-action="go-view" data-view="${b.dataset.view}">${b.innerHTML}</button>`).join('')}</div>
    <div class="row end"><button class="btn ghost" data-action="close">Cerrar</button></div>`);
}
// Cambiar de sección desde el menú. En Vender el cursor queda en la búsqueda de productos (en el celular abre el teclado).
function goView(v) {
  closeModal();
  S.view = v;
  render();
  window.scrollTo(0, 0);
  if (S.view === 'sell') $('#sellSearch')?.focus();
}

// ---------- VENDER ----------
// Favoritos (marcados con la estrella) y, en su propia sección debajo, los productos de la categoría Mostrador
// El orden de los favoritos lo elige el administrador (app_settings 'favorite_order'); los que no están en esa lista
// (favoritos nuevos) van al final, por nombre. De izquierda a derecha, los primeros 10 se agregan con Ctrl+1 … Ctrl+9 y Ctrl+0.
const FAV_KEYS = 10;
const favKeyLabel = (i) => (i < 9 ? String(i + 1) : i === 9 ? '0' : '');
function favoriteList() {
  const order = S.appSettings.get('favorite_order')?.value?.ids || [];
  const pos = new Map(order.map((id, i) => [id, i]));
  const pinned = S.products.filter((p) => p.is_favorite && p.active !== false)
    .sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9) || a.name.localeCompare(b.name, 'es'));
  return { pinned, counter: counterProducts() };
}
// Ctrl+número en Vender: agrega el favorito de esa posición
function addFavoriteAt(i) {
  const p = favoriteList().pinned[i];
  if (!p) return toast(`No hay favorito en la posición ${i + 1}`, 'err');
  addToCart(p);
  render();
}
// El administrador acomoda los favoritos (flechas o arrastrando)
function favOrderModal() {
  if (!isAdmin()) return toast('Solo el administrador ordena los favoritos', 'err');
  const list = favoriteList().pinned.map((p) => p.id);
  if (!list.length) return toast('Aún no hay favoritos: márcalos con la estrella en Productos');
  let dragFrom = -1;
  const draw = (focus) => {
    openModal(`<h2><i class="ic ic-star-fill"></i> Orden de los favoritos</h2>
      <p class="muted"><small>Así se ven en <b>Vender</b>, de izquierda a derecha. Los primeros ${FAV_KEYS} se agregan a la venta con <b>Ctrl+1</b> … <b>Ctrl+9</b> y <b>Ctrl+0</b>. Mueve con las flechas o arrastrando.</small></p>
      <div class="list fav-order">${list.map((id, i) => { const p = product(id); return `<div class="list-row fav-row" draggable="true" data-i="${i}">
        <span class="row gap"><kbd class="fav-key">${favKeyLabel(i) ? `Ctrl+${favKeyLabel(i)}` : '—'}</kbd> ${esc(p?.name || 'Producto')}</span>
        <span class="row gap"><button type="button" class="btn sm ghost favUp" data-i="${i}" ${i ? '' : 'disabled'} title="Subir" aria-label="Subir">↑</button><button type="button" class="btn sm ghost favDown" data-i="${i}" ${i < list.length - 1 ? '' : 'disabled'} title="Bajar" aria-label="Bajar">↓</button></span></div>`; }).join('')}</div>
      <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="favSave">Guardar</button></div>`, { wide: true });
    const move = (from, to) => { if (to < 0 || to >= list.length || from === to) return; const [x] = list.splice(from, 1); list.splice(to, 0, x); draw({ i: to }); };
    $$('.favUp').forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.i), Number(b.dataset.i) - 1)));
    $$('.favDown').forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.i), Number(b.dataset.i) + 1)));
    $$('.fav-row').forEach((r) => {
      r.addEventListener('dragstart', (e) => { dragFrom = Number(r.dataset.i); e.dataTransfer.effectAllowed = 'move'; r.classList.add('dragging'); });
      r.addEventListener('dragend', () => r.classList.remove('dragging'));
      r.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
      r.addEventListener('drop', (e) => { e.preventDefault(); if (dragFrom >= 0) move(dragFrom, Number(r.dataset.i)); dragFrom = -1; });
    });
    if (focus) $(`.${focus.dir || 'favUp'}[data-i="${focus.i}"]:not([disabled])`)?.focus();
    $('#favSave').addEventListener('click', async () => {
      const prev = S.appSettings.get('favorite_order');
      closeModal();
      await saveMany([['app_settings', { ...(prev || {}), id: 'favorite_order', value: { ids: list }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }]]);
      toast('Orden de favoritos guardado', 'ok');
    });
  };
  draw();
}
// Mostrador: productos de esa categoría que no son favoritos (ya salen arriba). El administrador oculta los que no quiere
// ver (app_settings 'counter_products'); los nuevos de la categoría aparecen solos. Se muestran hasta COUNTER_MAX para no
// saturar la pantalla, los más vendidos de los últimos 30 días primero.
const COUNTER_CAT = 'Mostrador';
const COUNTER_MAX = 12;
const isCounterProduct = (p) => p.active !== false && norm(String(p.category || '').trim()) === norm(COUNTER_CAT);
const counterHidden = () => new Set(S.appSettings.get('counter_products')?.value?.hidden_ids || []);
function salesByProduct(days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const count = new Map();
  for (const s of S.sales) {
    if (s.status !== 'completed' || s.created_at < since) continue;
    for (const it of s.items || []) if (it.product_id) count.set(it.product_id, (count.get(it.product_id) || 0) + Number(it.qty));
  }
  return count;
}
function counterProducts() {
  const hidden = counterHidden();
  const sold = salesByProduct();
  const all = S.products.filter((p) => isCounterProduct(p) && !p.is_favorite && !hidden.has(p.id))
    .sort((a, b) => (sold.get(b.id) || 0) - (sold.get(a.id) || 0) || a.name.localeCompare(b.name, 'es'));
  return { shown: all.slice(0, COUNTER_MAX), total: all.length };
}
// El administrador elige qué productos de Mostrador se ven en Vender
function counterModal() {
  if (!isAdmin()) return toast('Solo el administrador elige los productos de Mostrador', 'err');
  const hidden = counterHidden();
  const list = S.products.filter(isCounterProduct).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const on = new Set(list.filter((p) => !hidden.has(p.id)).map((p) => p.id));
  openModal(`<h2>Mostrador en Vender</h2>
    <p class="muted"><small>Marca los productos de la categoría <b>${COUNTER_CAT}</b> que se ven en <b>Vender</b>, debajo de Favoritos. Se muestran hasta ${COUNTER_MAX}, los más vendidos primero. Los favoritos ya salen en Favoritos. Los productos nuevos de ${COUNTER_CAT} se muestran solos.</small></p>
    ${list.length ? `<div class="row gap wrap"><input id="ctSearch" class="grow" type="search" placeholder="Buscar…" autocomplete="off">
      <button class="btn sm" id="ctAll">Mostrar todos</button><button class="btn sm" id="ctNone">Ocultar todos</button></div>
    <p class="muted" id="ctCount"></p>
    <div class="list ct-list">${list.map((p) => `<label class="list-row check" data-name="${esc(norm(p.name))}"><span class="row gap"><input type="checkbox" class="ctOn" value="${p.id}" ${on.has(p.id) ? 'checked' : ''}> ${esc(p.name)}</span>
      <small class="muted">${fmt(p.price)}${p.is_favorite ? ' · ya está en Favoritos' : ''}</small></label>`).join('')}</div>`
    : `<p class="muted">Aún no hay productos en la categoría ${COUNTER_CAT}. Asígnasela en <b>Productos → Editar</b>.</p>`}
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button>${list.length ? '<button class="btn primary" id="ctSave">Guardar</button>' : ''}</div>`, { wide: true });
  if (!list.length) return;
  const count = () => { const n = $$('.ctOn').filter((c) => c.checked).length; $('#ctCount').textContent = `${n} de ${list.length} se muestran${n > COUNTER_MAX ? ` (en pantalla caben ${COUNTER_MAX}: salen los más vendidos)` : ''}`; };
  $$('.ctOn').forEach((c) => c.addEventListener('change', count));
  $('#ctAll').addEventListener('click', () => { $$('.ctOn').forEach((c) => { if (!c.closest('label').hidden) c.checked = true; }); count(); });
  $('#ctNone').addEventListener('click', () => { $$('.ctOn').forEach((c) => { if (!c.closest('label').hidden) c.checked = false; }); count(); });
  $('#ctSearch').addEventListener('input', (e) => { const t = norm(e.target.value); $$('.ct-list label').forEach((l) => { l.hidden = !!t && !hasWords(l.dataset.name, t); }); });
  count();
  $('#ctSave').addEventListener('click', async () => {
    // Se guardan los ocultos de Mostrador; se conservan los que ya no son de la categoría (por si vuelven)
    const ids = new Set(list.map((p) => p.id));
    const hiddenIds = [...[...hidden].filter((id) => !ids.has(id)), ...$$('.ctOn').filter((c) => !c.checked).map((c) => c.value)];
    const prev = S.appSettings.get('counter_products');
    closeModal();
    await saveMany([['app_settings', { ...(prev || {}), id: 'counter_products', value: { hidden_ids: hiddenIds }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }]]);
    toast('Mostrador actualizado', 'ok');
  });
}
// Búsqueda por palabras: deben aparecer todas, en cualquier orden y en cualquier parte del nombre ("bida", "500 jumex").
const wordsOf = (t) => norm(t).split(/[^a-z0-9.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter(Boolean);
const hasWords = (text, q) => { const t = norm(text); return t.includes(norm(q).trim()) || (wordsOf(q).length > 0 && wordsOf(q).every((w) => t.includes(w))); };
// Qué tan buena es la coincidencia (0 = la mejor, -1 = no coincide). La categoría cuenta solo si la palabra la empieza:
// antes "bida" coincidía con todas las "Be-bida-s" y esos productos tapaban a los que sí se llaman así.
function productRank(p, q, { partialCode = false } = {}) {
  const raw = String(q).trim(), t = norm(raw);
  if (!t) return -1;
  if (hasCode(p, raw) || (p.sku && norm(p.sku) === t)) return 0;
  const name = norm(p.name);
  if (name.startsWith(t)) return 1;
  const ws = wordsOf(t), nw = wordsOf(name);
  if (ws.length && ws.every((w) => nw.some((x) => x.startsWith(w)))) return 2; // cada palabra empieza una palabra del nombre
  if (hasWords(name, t)) return 3;
  if (partialCode && (norm(p.sku).includes(t) || codesOf(p).some((c) => c.includes(raw)))) return 4;
  const cw = wordsOf(p.category);
  return ws.length && ws.every((w) => name.includes(w) || cw.some((x) => x.startsWith(w))) ? 5 : -1;
}
// Los productos que coinciden, los mejores primero (y por nombre entre iguales)
const rankProducts = (list, q, opts) => list.map((p) => [productRank(p, q, opts), p]).filter(([k]) => k >= 0).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
const SEARCH_MAX = 60;
const searchProducts = (q) => rankProducts(S.products.filter((p) => p.active !== false), q);
const cartTotal = () => r2(S.cart.reduce((s, i) => s + i.qty * i.price, 0));
const cartCount = () => S.cart.reduce((s, i) => s + (i.unit === 'kg' ? 1 : i.qty), 0);

// Color estable por producto (para el recuadro con iniciales cuando no hay foto)
const hueOf = (t) => { let h = 0; for (const ch of String(t)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
const initials = (t) => String(t).replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·';

function productTile(p, pin, key = '') {
  const src = imgSrc(p);
  const tracked = S.tracked.has(p.id);
  return `<button class="tile" data-action="add-to-cart" data-id="${p.id}" title="${esc(p.name)}${key ? ` (Ctrl+${key})` : ''}">
    ${key ? `<kbd class="sc tile-key">Ctrl+${key}</kbd>` : ''}
    <span class="tile-media ${src ? 'has-photo' : ''}" style="--h:${hueOf(p.name)}">
      <span class="tile-initials">${esc(initials(p.name))}</span>
      ${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-onerr="tile">` : ''}
      ${pin === 'counter' ? '' : pin ? '<span class="tile-badge fav" title="Favorito"><i class="ic ic-star-fill"></i></span>' : '<span class="tile-badge hot" title="De los más vendidos"><i class="ic ic-trending"></i></span>'}
    </span>
    <span class="tile-body">
      <span class="tile-name">${esc(p.name)}</span>
      <span class="tile-foot">
        <span class="tile-price">${fmt(p.price)}</span>
        ${tracked ? `<span class="tile-stock ${isLow(p) ? 'low' : ''}">${stockOf(p.id)} ${esc(p.unit || 'pz')}</span>` : ''}
      </span>
    </span>
  </button>`;
}

// Resultados de la búsqueda de Vender. Al escribir solo se cambia esta parte (redibujar toda la pantalla cerraba el teclado del celular).
function sellResultsHtml() {
  if (!S.search) return '';
  const all = searchProducts(S.search), shown = all.slice(0, SEARCH_MAX);
  return `<h3>Resultados ${sc('↑ ↓ y Enter')}</h3><div class="tiles" id="sellResults">${shown.map((p) => productTile(p, p.is_favorite)).join('') || '<p class="muted">Sin resultados</p>'}</div>
    ${all.length > shown.length ? `<p class="muted"><small>Hay ${all.length - shown.length} más: escribe otra palabra para encontrarlo.</small></p>` : ''}`;
}
function updateSellResults() { const box = $('#sellResBox'); if (box) box.innerHTML = sellResultsHtml(); else render(); }
function viewSell() {
  const favs = favoriteList();
  const hasDetector = 'BarcodeDetector' in window;
  return `<div class="sell">
    <section class="sell-left">
      ${healthBanner()}
      ${pendingCount() && seesPending() ? `<div class="warn row gap wrap"><span class="grow"><i class="ic ic-alert"></i> Hay <b>${pendingCount()} producto(s) pendiente(s) de dar de alta</b> en compras.</span><button class="btn sm" data-action="purchases-go">Ver</button></div>` : ''}
      ${S.session ? '' : '<div class="warn row gap wrap"><span class="grow"><i class="ic ic-lock"></i> La caja está cerrada.</span><button class="btn sm primary" data-action="cash-open"><i class="ic ic-wallet"></i> Abrir caja</button></div>'}
      <div class="searchbar">
        <input id="sellSearch" type="search" placeholder="Buscar producto o escanear código de barras…${isDesktop() ? '  (Ctrl+K)' : ''}" value="${esc(S.search)}" autocomplete="off">
        ${hasDetector ? '<button class="btn icon" data-action="scan-camera" title="Escanear con cámara"><i class="ic ic-scan"></i></button>' : ''}
        ${can('free_amount') ? `<button class="btn icon" data-action="quick-item" title="Cobrar monto libre (Ctrl+L)"><i class="ic ic-dollar"></i>${sc('Ctrl+L')}</button>` : ''}
      </div>
      <div class="sell-extras">
        ${fxCard()}
        <button class="per-btn" data-action="perishables" title="Perecederos (Ctrl+G)"><span class="per-ico"><i class="ic ic-leaf"></i></span><span><b>Perecederos</b><br><small>${perishables().length} producto(s)</small></span>${sc('Ctrl+G')}</button>
        <button class="per-btn tort-btn" data-action="tortilla" title="Tortilla recibida (Ctrl+I)"><span class="per-ico"><i class="ic ic-tortilla"></i></span><span><b>Tortilla</b><br><small>${tortillaLine()}</small></span>${sc('Ctrl+I')}</button>
        <button class="per-btn qc-btn" data-action="quick-count" title="Conteo rápido (Ctrl+Y)"><span class="per-ico"><i class="ic ic-clipboard"></i></span><span><b>Conteo rápido</b><br><small>${quickCountLine()}</small></span>${sc('Ctrl+Y')}</button>
        <button class="per-btn debt-btn" data-action="debts" title="Deudas y envases (Ctrl+D)"><span class="per-ico"><i class="ic ic-notebook"></i></span><span><b>Deudas y Envases</b><br><small>${debtSummaryLine()}</small></span>${sc('Ctrl+D')}</button>
      </div>
      <div id="sellResBox">${sellResultsHtml()}</div>
      <h3 class="row gap">Favoritos ${favs.pinned.length ? sc('Ctrl+1 … 9') : ''}${isAdmin() && favs.pinned.length > 1 ? '<button class="btn sm ghost" data-action="fav-order">Ordenar</button>' : ''}</h3>
      <div class="tiles">${favs.pinned.map((p, i) => productTile(p, true, favKeyLabel(i))).join('') || '<p class="muted">Marca productos con <i class="ic ic-star-fill"></i> en <b>Productos</b> para tenerlos siempre aquí.</p>'}</div>
      ${favs.counter.total || isAdmin() ? `<h3 class="row gap">Mostrador${favs.counter.total > COUNTER_MAX ? ` <small class="muted">· ${COUNTER_MAX} de ${favs.counter.total}, los más vendidos</small>` : ''}${isAdmin() ? '<button class="btn sm ghost" data-action="counter-pick">Elegir productos</button>' : ''}</h3>
      <div class="tiles">${favs.counter.shown.map((p) => productTile(p, 'counter')).join('') || `<p class="muted">No hay productos de ${COUNTER_CAT} para mostrar.${isAdmin() ? ' Usa <b>Elegir productos</b> o asigna la categoría en <b>Productos</b>.' : ''}</p>`}</div>` : ''}
    </section>
    <aside class="cart">
      <h3>Venta actual ${S.cart.length ? sc('↑ ↓ + − Supr') : ''}</h3>
      <div class="cart-items">
        ${S.cart.map((i, idx) => `<div class="cart-row ${idx === cartSelIdx() ? 'sel' : ''}">
          <div class="cart-name">${esc(i.name)}<small>${fmt(i.price)}${i.unit === 'kg' ? '/kg' : ''}</small></div>
          ${i.unit === 'kg' ? `<div class="qty">
            <button class="btn sm" data-action="cart-del" data-idx="${idx}" title="Quitar">✕</button>
            <input class="qty-input" data-idx="${idx}" value="${i.qty}" inputmode="decimal"><small>kg</small>
          </div>` : `<div class="qty">
            <button class="btn sm" data-action="cart-dec" data-idx="${idx}">−</button>
            <input class="qty-input" data-idx="${idx}" value="${i.qty}" inputmode="decimal">
            <button class="btn sm" data-action="cart-inc" data-idx="${idx}">+</button>
          </div>`}
          <div class="cart-sub">${fmt(i.qty * i.price)}</div>
        </div>`).join('') || `${themeHello()}<p class="muted">Toca un producto para agregarlo.</p>`}
      </div>
      <div class="cart-total"><span>Total</span><b>${fmt(cartTotal())}</b></div>
      <div class="row gap">
        <button class="btn ghost" data-action="cart-clear" title="Vaciar la venta (Ctrl+Supr)" ${S.cart.length ? '' : 'disabled'}>Vaciar ${sc('Ctrl+Supr')}</button>
        <button class="btn primary grow big" data-action="checkout" title="Cobrar (Ctrl+Enter)" ${S.cart.length ? '' : 'disabled'}>Cobrar ${fmt(cartTotal())} ${sc('Ctrl+Enter')}</button>
      </div>
      <button class="kbd-hint" data-action="shortcuts"><i class="ic ic-keyboard"></i> <span>Ver todos los atajos de teclado</span></button>
      <button class="kbd-hint calc-btn" data-action="calculator"><i class="ic ic-calc"></i> <span>Calculadora</span></button>
    </aside>
    ${S.cart.length ? `<button class="mobile-pay" data-action="go-cart">Ver venta (${cartCount()}) · ${fmt(cartTotal())}</button>` : ''}
  </div>`;
}
afterRender.sell = (main) => {
  const inp = $('#sellSearch', main);
  inp.addEventListener('input', () => { S.search = inp.value; S.resIdx = -1; updateSellResults(); });
  inp.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !$('#modal').classList.contains('hidden')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      if (inp.value.trim()) {
        const tiles = $$('#sellResults .tile');
        if (!tiles.length) return;
        S.resIdx = Math.max(0, Math.min(tiles.length - 1, S.resIdx + d));
        tiles.forEach((t, i) => t.classList.toggle('kb-sel', i === S.resIdx));
        tiles[S.resIdx].scrollIntoView({ block: 'nearest' });
      } else if (S.cart.length) {
        S.cartSel = Math.max(0, Math.min(S.cart.length - 1, cartSelIdx() + d));
        render();
      }
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // Con la búsqueda vacía, Enter edita la cantidad del renglón elegido
    if (!inp.value.trim()) { const q2 = $(`.qty-input[data-idx="${cartSelIdx()}"]`); if (q2) { q2.focus(); q2.select(); } return; }
    // Producto elegido con las flechas
    const picked = S.resIdx >= 0 ? $$('#sellResults .tile')[S.resIdx] : null;
    if (picked) { const p = product(picked.dataset.id); S.resIdx = -1; if (p) { addToCart(p); S.search = ''; render(); $('#sellSearch')?.focus(); } return; }
    let q = inp.value.trim();
    // "3*código" (o "3*nombre") agrega 3 piezas de un jalón
    const mult = /^(\d{1,4})\s*\*\s*(.+)$/.exec(q);
    const times = mult ? Number(mult[1]) : 1;
    if (mult) q = mult[2].trim();
    if (!q) return;
    const exact = S.products.find((p) => p.barcode && p.barcode === q) || S.products.find((p) => hasCode(p, q)) || S.products.find((p) => p.sku && norm(p.sku) === norm(q));
    const res = exact ? [exact] : searchProducts(q);
    if (res.length === 1) {
      if (times > 1 && isBulk(res[0])) toast('Los productos por kilo se capturan por peso', 'err');
      addToCart(res[0]);
      if (times > 1 && !isBulk(res[0])) { const it = S.cart.find((i) => i.product_id === res[0].id); if (it) it.qty += times - 1; }
      S.search = ''; render(); $('#sellSearch').focus();
    } else if (!res.length) toast('Producto no encontrado', 'err');
    else toast(`Hay ${res.length} productos que coinciden: elige uno o escribe más`, '');
  });
  // En computadora el cursor siempre regresa a la búsqueda (si nadie más lo tiene y no hay ventana abierta)
  if (matchMedia('(pointer:fine)').matches && $('#modal').classList.contains('hidden') && (!document.activeElement || document.activeElement === document.body)) {
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }
  // Enter en la cantidad la guarda y regresa a la búsqueda
  $$('.qty-input', main).forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); el.blur(); $('#sellSearch')?.focus(); } }));
  $$('.qty-input', main).forEach((el) => el.addEventListener('change', () => {
    const i = S.cart[el.dataset.idx];
    const q = num(el.value);
    if (q <= 0) S.cart.splice(el.dataset.idx, 1); else i.qty = q;
    render();
  }));
};
const cartSelIdx = () => (S.cartSel >= 0 && S.cartSel < S.cart.length ? S.cartSel : S.cart.length - 1);
function addToCart(p) {
  S.cartSel = -1;
  if (isBulk(p)) return bulkModal(p);
  const ex = S.cart.find((i) => i.product_id === p.id);
  if (ex) ex.qty += 1; else S.cart.push({ product_id: p.id, name: p.name, price: Number(p.price) || 0, qty: 1 });
  if (navigator.vibrate) navigator.vibrate(15);
}

async function checkoutModal() {
  if (!S.cart.length) return;
  if (!S.session) { toast('Abre la caja para empezar a cobrar'); return openCashModal(checkoutModal); }
  if (cartTotal() >= MAX_CASH || S.cart.some((i) => i.qty >= MAX_CASH)) return toast('La venta es demasiado grande: revisa las cantidades', 'err');
  if (!await sensible(S.cart.map(oddSale))) return;
  sync.syncNow(); // por si la caja se cerró en otro dispositivo hace unos segundos
  const total = cartTotal();
  const term = S.settings.terminal_id;
  openModal(`<h2>Cobrar ${fmt(total)}</h2>
    <div class="pay-methods">
      <button class="pay" data-sc="Ctrl+E" data-method="cash"><i class="ic ic-banknote"></i><span>Efectivo</span></button>
      <button class="pay" data-sc="Ctrl+M" data-method="mp_point" ${term ? '' : 'title="Configura la terminal en Ajustes"'}><i class="ic ic-card"></i><span>Tarjeta<br><small>Mercado Pago Point</small></span></button>
      <button class="pay" data-sc="Ctrl+O" data-method="card_other"><i class="ic ic-card"></i><span>Tarjeta<br><small>otra terminal</small></span></button>
      <button class="pay" data-sc="Ctrl+B" data-method="transfer"><i class="ic ic-bank"></i><span>Transferencia</span></button>
      <button class="pay" data-sc="Ctrl+F" data-method="credit"><i class="ic ic-user"></i><span>A cuenta (fiado)<br><small>cliente frecuente</small></span></button>
      <button class="pay" data-sc="Ctrl+D" data-method="split"><i class="ic ic-coins"></i><span>Dividir pago<br><small>efectivo + tarjeta…</small></span></button>
    </div>
    <div id="payDetail"></div>
    <div class="row end"><button class="btn ghost" data-action="close">Cancelar ${sc('Esc')}</button></div>`);
  $$('.pay').forEach((b) => b.addEventListener('click', () => choosePay(b.dataset.method, total)));
}
function choosePay(method, total) {
  const box = $('#payDetail');
  $$('.pay').forEach((b) => b.classList.toggle('active', b.dataset.method === method));
  if (method === 'cash') {
    const quick = [...new Set([total, Math.ceil(total / 50) * 50, Math.ceil(total / 100) * 100, Math.ceil(total / 500) * 500])].filter((v) => v >= total).slice(0, 4);
    box.innerHTML = `<div class="cash-pay">
        <label class="cash-label" for="cashIn">Recibido</label>
        <div class="cash-input"><span class="cash-cur">$</span><input id="cashIn" inputmode="decimal" autocomplete="off" value="${total}"></div>
        <div class="cash-quick">${quick.map((v) => `<button type="button" class="cash-chip" data-cash="${v}">${v === total ? '<small>Exacto</small>' : ''}${fmt(v)}</button>`).join('')}</div>
        <div class="change-box" id="chgBox"><span>Cambio</span><b id="chg">${fmt(0)}</b></div>
      </div>
      <button class="btn primary big full" id="payOk">Confirmar venta ${sc('Enter')}</button>`;
    const inp = $('#cashIn');
    const upd = () => {
      const v = num(inp.value);
      $('#chg').textContent = fmt(Math.max(0, v - total));
      $('#chgBox').classList.toggle('short', v < total);
      $('#chgBox span').textContent = v < total ? 'Falta' : 'Cambio';
      if (v < total) $('#chg').textContent = fmt(total - v);
      $$('[data-cash]', box).forEach((b) => b.classList.toggle('on', num(b.dataset.cash) === v));
    };
    inp.addEventListener('input', upd);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#payOk').click(); } });
    inp.select();
    upd();
    $$('[data-cash]', box).forEach((b) => b.addEventListener('click', () => { inp.value = b.dataset.cash; upd(); inp.focus(); inp.select(); }));
    $('#payOk').addEventListener('click', async () => {
      const rec = num(inp.value);
      if (rec < total) return toast('El monto recibido es menor al total', 'err');
      if (rec >= MAX_CASH) { inp.select(); return toast('Revisa lo recibido: es demasiado (¿se escaneó un código?)', 'err'); }
      if (!await sensible([rec - total > 1000 && `Recibiste ${fmt(rec)} y darías ${fmt(rec - total)} de cambio`])) { inp.focus(); inp.select(); return; }
      completeSale('cash', { cash_received: rec, change_given: r2(rec - total) });
    });
  } else if (method === 'split') {
    splitPay(box, total);
  } else if (method === 'mp_point') {
    if (!S.settings.terminal_id) { box.innerHTML = '<p class="warn">Primero elige tu terminal Mercado Pago Point en <b>Ajustes</b>.</p>'; return; }
    if (!navigator.onLine) { box.innerHTML = '<p class="warn">Sin internet no se puede enviar el cobro a la terminal. Usa "Tarjeta (otra terminal)" si cobras directo en el dispositivo, o efectivo.</p>'; return; }
    box.innerHTML = `<p>Se enviará <b>${fmt(total)}</b> a la terminal <b>${esc(S.settings.terminal_name || S.settings.terminal_id)}</b>.</p><button class="btn primary big full" id="payOk">Enviar a la terminal ${sc('Enter')}</button>`;
    $('#payOk').addEventListener('click', () => payWithPoint(total));
    $('#payOk').focus();
  } else if (method === 'credit') {
    const list = S.customers.filter((c) => c.frequent && c.active !== false);
    if (!list.length) { box.innerHTML = `<p class="warn">Aún no hay clientes frecuentes. ${isAdmin() ? 'Dalos de alta en <b>Clientes</b>.' : 'El administrador los da de alta en <b>Clientes</b>.'}</p>`; return; }
    box.innerHTML = `${list.length > 6 ? '<input type="search" id="crSearch" placeholder="Buscar cliente… (Enter elige el primero)" autocomplete="off">' : ''}
      <div class="cr-list">${list.map((c) => { const owed = Math.max(0, balanceOf(c.id).money); const lim = Number(c.credit_limit) || 0; return `<button class="cr-opt" data-id="${c.id}" data-name="${esc(norm(`${c.name} ${c.phone || ''}`))}"><b>${esc(c.name)}</b><small class="muted">${owed ? `Debe ${fmt(owed)}` : 'Sin deuda'}${lim ? ` · límite ${fmt(lim)}` : ''}</small></button>`; }).join('')}</div>
      <div id="crConfirm"><p class="muted">Elige a quién se le carga la venta.</p></div>`;
    $('#crSearch')?.addEventListener('input', (e) => { const t = norm(e.target.value); $$('.cr-opt', box).forEach((b) => { b.style.display = !t || b.dataset.name.includes(t) ? '' : 'none'; }); });
    // Enter en la búsqueda elige al primer cliente que coincide
    $('#crSearch')?.addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; e.preventDefault(); $$('.cr-opt', box).find((b) => b.style.display !== 'none')?.click(); });
    if (matchMedia('(pointer:fine)').matches) ($('#crSearch') || $('.cr-opt', box))?.focus();
    $('.cr-list', box).addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const opts = $$('.cr-opt', box).filter((b) => b.style.display !== 'none');
      const i = opts.indexOf(document.activeElement);
      const n = opts[Math.max(0, Math.min(opts.length - 1, i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1)))];
      if (n) { e.preventDefault(); n.focus(); }
    });
    $('#crSearch')?.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); $$('.cr-opt', box).find((b) => b.style.display !== 'none')?.focus(); } });
    $$('.cr-opt', box).forEach((b) => b.addEventListener('click', () => {
      const c = customer(b.dataset.id);
      $$('.cr-opt', box).forEach((x) => x.classList.toggle('active', x === b));
      const after = r2(Math.max(0, balanceOf(c.id).money) + total);
      $('#crConfirm').innerHTML = `<p>Se cargan <b>${fmt(total)}</b> a la cuenta de <b>${esc(c.name)}</b>; quedará debiendo <b>${fmt(after)}</b>.</p><button class="btn primary big full" id="payOk">Confirmar venta a cuenta ${sc('Enter')}</button>`;
      $('#payOk').addEventListener('click', async () => { if (await creditOk(c, total)) completeSale('credit', { customer_id: c.id, customer_name: c.name }); });
      $('#payOk').focus();
    }));
  } else {
    box.innerHTML = `<p>Confirma que el cobro de <b>${fmt(total)}</b> fue exitoso.</p><button class="btn primary big full" id="payOk">Confirmar venta ${sc('Enter')}</button>`;
    $('#payOk').addEventListener('click', () => completeSale(method));
    $('#payOk').focus();
  }
}

// Cobro dividido: un monto por método; si hay efectivo, lo recibido y el cambio. La parte con Point se manda a la terminal al final.
function splitPay(box, total) {
  const term = !!S.settings.terminal_id;
  const methods = SPLIT_METHODS.filter((m) => m !== 'mp_point' || term);
  box.innerHTML = `<div class="split-pay">
      <p class="muted"><small>Escribe cuánto paga con cada método. <b>Resto</b> llena lo que falta.</small></p>
      ${methods.map((m) => `<div class="split-row ${PAY_CLS[m]}"><span class="split-name"><span class="mkey ${PAY_CLS[m]}"></span>${esc(PAY[m])}</span>
        <input class="num splitAmt" data-m="${m}" inputmode="decimal" placeholder="0.00" autocomplete="off">
        <button type="button" class="btn sm ghost splitRest" data-m="${m}">Resto</button></div>`).join('')}
      <div class="split-cash hidden" id="splitCash"><label>Efectivo recibido<input class="num" id="splitRecv" inputmode="decimal" autocomplete="off"></label><span>Cambio <b id="splitChg">${fmt(0)}</b></span></div>
      <div class="change-box" id="splitBox"><span>Falta</span><b id="splitLeft">${fmt(total)}</b></div>
    </div>
    <button class="btn primary big full" id="payOk">Confirmar venta ${sc('Enter')}</button>`;
  const amt = (m) => r2(num($(`.splitAmt[data-m="${m}"]`, box)?.value));
  const parts = () => methods.map((m) => ({ method: m, amount: amt(m) })).filter((x) => x.amount > 0);
  let recvTouched = false;
  const upd = () => {
    const paid = r2(parts().reduce((t, x) => t + x.amount, 0));
    const left = r2(total - paid);
    $('#splitLeft', box).textContent = fmt(Math.abs(left));
    $('#splitBox span', box).textContent = left > 0 ? 'Falta' : left < 0 ? 'Sobra' : 'Completo';
    $('#splitBox', box).classList.toggle('short', left !== 0);
    const cash = amt('cash');
    $('#splitCash', box).classList.toggle('hidden', !cash);
    if (!recvTouched) $('#splitRecv', box).value = cash || '';
    $('#splitChg', box).textContent = fmt(Math.max(0, r2(num($('#splitRecv', box).value) - cash)));
  };
  $$('.splitAmt', box).forEach((el) => {
    el.addEventListener('input', upd);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#payOk').click(); } });
  });
  $('#splitRecv', box).addEventListener('input', () => { recvTouched = true; upd(); });
  $('#splitRecv', box).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#payOk').click(); } });
  $$('.splitRest', box).forEach((b) => b.addEventListener('click', () => {
    const el = $(`.splitAmt[data-m="${b.dataset.m}"]`, box);
    el.value = '';
    const rest = r2(total - parts().reduce((t, x) => t + x.amount, 0));
    if (rest > 0) el.value = rest;
    upd(); el.focus();
  }));
  $('.splitAmt', box).focus();
  upd();
  $('#payOk').addEventListener('click', async () => {
    const ps = parts();
    const paid = r2(ps.reduce((t, x) => t + x.amount, 0));
    if (Math.abs(paid - total) > 0.004) return toast(paid < total ? `Falta ${fmt(r2(total - paid))} por cubrir` : `Los montos suman ${fmt(r2(paid - total))} de más`, 'err');
    if (ps.length < 2) return toast('Para pagar con un solo método, elígelo arriba', 'err');
    const cash = amt('cash');
    const extra = { payments: ps };
    if (cash) {
      const rec = r2(num($('#splitRecv', box).value));
      if (rec < cash) return toast('El efectivo recibido es menor a la parte en efectivo', 'err');
      if (rec >= MAX_CASH) return toast('Revisa lo recibido: es demasiado (¿se escaneó un código?)', 'err');
      if (!await sensible([rec - cash > 1000 && `Recibiste ${fmt(rec)} y darías ${fmt(rec - cash)} de cambio`])) return;
      extra.cash_received = rec; extra.change_given = r2(rec - cash);
    }
    const mp = amt('mp_point');
    if (mp) {
      if (!navigator.onLine) return toast('Sin internet no se puede enviar el cobro a la terminal', 'err');
      return payWithPoint(mp, (orderId) => completeSale('split', { ...extra, mp_order_id: orderId }));
    }
    completeSale('split', extra);
  });
}

async function payWithPoint(total, onPaid = (orderId) => completeSale('mp_point', { mp_order_id: orderId })) {
  blockInPreview(); // en vista previa nunca se manda un cobro real a la terminal
  const box = $('#payDetail');
  const ext = `POS-${S.device.prefix}-${Date.now()}`;
  let order;
  box.innerHTML = `<div class="mp-send" role="status" aria-live="polite">
      <div class="mp-send-anim" aria-hidden="true"><span class="mp-send-card"><i class="ic ic-card"></i></span><span class="mp-send-track"><i></i><i></i><i></i></span><span class="mp-send-term"><i class="ic ic-terminal"></i></span></div>
      <p><b>Enviando cobro de ${fmt(total)} a la terminal</b><span class="mp-dots"><i>.</i><i>.</i><i>.</i></span></p></div>`;
  try {
    order = await sync.callFunction('mp-point', { action: 'create_order', terminal_id: S.settings.terminal_id, amount: total.toFixed(2), external_reference: ext, description: S.settings.business_name || 'Venta' });
  } catch (e) { box.innerHTML = `<p class="warn">No se pudo enviar: ${esc(e.message)}</p>`; return; }
  let stopped = false;
  modalClose = () => { stopped = true; };
  box.innerHTML = `<div class="center"><div class="big-icon mp-wait"><i class="ic ic-terminal"></i></div><p><b>Pide al cliente que pase su tarjeta en la terminal.</b></p><p class="muted" id="mpState">Esperando pago…</p>
    <button class="btn danger" id="mpCancel">Cancelar cobro</button></div>`;
  $('#mpCancel').addEventListener('click', async () => {
    try { await sync.callFunction('mp-point', { action: 'cancel_order', order_id: order.id }); $('#mpState').textContent = 'Cancelación solicitada…'; }
    catch (e) { toast(`No se pudo cancelar: ${e.message}`, 'err'); }
  });
  const started = Date.now();
  while (!stopped && Date.now() - started < 6 * 60 * 1000) {
    await new Promise((r) => setTimeout(r, 3000));
    if (stopped) return;
    try {
      const o = await sync.callFunction('mp-point', { action: 'get_order', order_id: order.id });
      const st = $('#mpState');
      if (st) st.textContent = { created: 'Esperando que la terminal reciba el cobro…', at_terminal: 'En la terminal: esperando tarjeta…' }[o.status] || `Estado: ${o.status}`;
      if (o.status === 'processed') {
        modalClose = null;
        return onPaid(order.id);
      }
      if (['canceled', 'refunded', 'expired', 'failed'].includes(o.status)) {
        modalClose = null;
        box.innerHTML = `<p class="warn">El cobro no se completó (${esc(o.status_detail || o.status)}). Puedes intentar de nuevo o usar otro método.</p>`;
        return;
      }
    } catch (e) { const st = $('#mpState'); if (st) st.textContent = `Reintentando… (${e.message})`; }
  }
  if (!stopped) box.innerHTML = '<p class="warn">Tiempo de espera agotado. Revisa la terminal antes de cobrar de nuevo.</p>';
}

// Una venta se registra una sola vez aunque se presione dos veces Enter o el botón: la segunda llegaba con la venta ya
// vaciada y guardaba otra de $0 sin productos.
let completing = false;
async function completeSale(method, extra = {}) {
  if (completing) return;
  if (!S.cart.length) {
    // La terminal cobró, pero la venta ya se había registrado con otro método (o se vació): hay que revisarlo
    if (extra.mp_order_id) await ask('La terminal aprobó un cobro, pero la venta ya no tiene productos: quizá ya se registró con otro método. Revisa en Ventas y en la terminal que no se haya cobrado dos veces.', { yes: 'Entendido', no: 'Cerrar', danger: false });
    return;
  }
  completing = true;
  const cart = S.cart;
  try { await saveSale(cart, method, extra); } finally { completing = false; }
}
async function saveSale(cart, method, extra) {
  const total = cartTotal();
  const sale = {
    id: uuid(), folio: await nextFolio('V'), device_id: S.device.id, session_id: S.session?.id || null,
    items: cart.map((i) => ({ product_id: i.product_id, name: i.name, qty: i.qty, price: i.price, ...(i.unit ? { unit: i.unit } : {}) })),
    subtotal: total, total, payment_method: method, payments: method === 'split' ? extra.payments : null,
    cash_received: extra.cash_received ?? null, change_given: extra.change_given ?? null,
    mp_order_id: extra.mp_order_id ?? null, status: 'completed', seller: me()?.name || sync.userEmail(),
    customer_id: extra.customer_id ?? null, customer_name: extra.customer_name ?? null,
  };
  const pairs = [['sales', sale]];
  if (method === 'credit') pairs.push(['debt_moves', { id: uuid(), customer_id: sale.customer_id, kind: 'money', type: 'charge', amount: total, item: null, method: 'sale', sale_id: sale.id, ref: sale.folio, session_id: sale.session_id, cash_move_id: null, note: '', user_name: userName(), device_id: S.device.id }]);
  for (const i of cart) if (i.product_id) pairs.push(movement(i.product_id, -i.qty, 'sale', sale.id, `Venta ${sale.folio}`));
  S.cart = [];
  S.search = '';
  modalClose = null;
  try { await saveMany(pairs); } catch (e) {
    // Si de verdad no se guardó, la venta regresa a la pantalla (no se pierde lo capturado)
    if (!await db.get('sales', sale.id).catch(() => null)) {
      S.cart = cart;
      render();
      if (!(e instanceof PreviewBlocked)) toast(`La venta no se guardó: ${e.message}. Intenta de nuevo.`, 'err');
      throw e;
    }
  }
  ticketModal(sale);
}

function ticketHtml(sale) {
  return `<div class="ticket">
    <h3>${esc(S.settings.business_name)}</h3>
    <p>${esc(sale.folio)} · ${dateTime(sale.created_at)}</p>
    <table>${sale.items.map((i) => `<tr><td>${i.unit === 'kg' ? `${kgFmt(i.qty)} × ${esc(i.name)} <small>(${fmt(i.price)}/kg)</small>` : `${i.qty} × ${esc(i.name)}`}</td><td class="r">${fmt(r2(i.qty * i.price))}</td></tr>`).join('')}</table>
    <p class="r"><b>Total ${fmt(sale.total)}</b></p>
    <p>${sale.payment_method === 'split' ? `<b>Pago dividido</b><br>${salePays(sale).map((x) => `${esc(PAY[x.method] || x.method)}: ${fmt(x.amount)}`).join('<br>')}<br>` : PAY[sale.payment_method] || ''}${sale.cash_received != null ? `${sale.payment_method === 'split' ? '' : ' · '}Efectivo recibido ${fmt(sale.cash_received)} · Cambio ${fmt(sale.change_given)}` : ''}${sale.customer_name ? `<br>Cliente: <b>${esc(sale.customer_name)}</b>` : ''}</p>
    ${sale.status === 'cancelled' ? '<p><b>VENTA CANCELADA</b></p>' : ''}
    ${returnsOf(sale).map((r) => `<p>Devolución ${esc(r.folio)} · ${dateTime(r.created_at)}: <b>−${fmt(r.amount)}</b><br><small>${r.items.map((i) => `${i.qty} × ${esc(i.name)}`).join(', ')}</small></p>`).join('')}
    <p class="center">${esc(S.settings.ticket_footer || '')}</p>
  </div>`;
}
function ticketModal(sale) {
  openModal(`<div class="center">${doneArt()}<h2>Venta registrada</h2>
    ${sale.change_given ? `<p class="change">Cambio: <b>${fmt(sale.change_given)}</b></p>` : ''}</div>
    ${ticketHtml(sale)}
    <div class="row gap end" id="ticketDone"><button class="btn" data-action="print-ticket" data-id="${sale.id}"><i class="ic ic-printer"></i> Imprimir ${sc('Ctrl+P')}</button><button class="btn primary" data-action="close" id="tkNew">Nueva venta ${sc('Enter')}</button></div>`);
  if (isDesktop()) $('#tkNew').focus();
}
function printTicket(sale) {
  $('#printArea').innerHTML = ticketHtml(sale);
  window.print();
}

function quickItemModal() {
  openModal(`<h2>Monto libre</h2>
    <label>Concepto<input id="qiName" value="Varios"></label>
    <label>Precio<input id="qiPrice" inputmode="decimal"></label>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar ${sc('Esc')}</button><button class="btn primary" id="qiOk" data-enter>Agregar ${sc('Enter')}</button></div>`);
  // El cursor empieza en Concepto ("Varios" seleccionado: al escribir se reemplaza); Enter ahí pasa a Precio
  const qn = $('#qiName');
  qn.focus(); qn.select();
  qn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#qiPrice').focus(); } });
  $('#qiOk').addEventListener('click', () => {
    const price = num($('#qiPrice').value);
    if (price <= 0) return toast('Escribe un precio', 'err');
    S.cart.push({ product_id: null, name: $('#qiName').value || 'Varios', price, qty: 1 });
    closeModal(); render();
  });
}

// El escáner usa la ventana (modal): onCancel sirve para volver a la ventana de antes si se cierra sin leer nada.
const hasScanner = () => 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
async function scanCamera(onCode, { onCancel } = {}) {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
  catch { return toast('No se pudo abrir la cámara', 'err'); }
  let active = true;
  let found = false;
  openModal(`<h2>Escanear código</h2><video id="scanVideo" playsinline autoplay muted class="scan-video"></video>
    <div class="row end"><button class="btn ghost" data-action="close">Cerrar</button></div>`, { onClose: () => { active = false; stream.getTracks().forEach((t) => t.stop()); if (!found) onCancel?.(); } });
  const video = $('#scanVideo');
  video.srcObject = stream;
  const detector = new window.BarcodeDetector();
  while (active) {
    await new Promise((r) => setTimeout(r, 250));
    if (!active || video.readyState < 2) continue;
    try {
      const codes = await detector.detect(video);
      if (codes.length) { const c = codes[0].rawValue; found = true; closeModal(); onCode(c); return; }
    } catch { /* cuadro no listo */ }
  }
}
// Casilla con botón de cámara al lado (solo si el dispositivo puede escanear)
const scanField = (input, kind) => (hasScanner() ? `<span class="inp-scan">${input}<button type="button" class="btn icon" data-scan="${kind}" title="Escanear con cámara" aria-label="Escanear con cámara"><i class="ic ic-scan"></i></button></span>` : input);
// Escáner dentro de una ventana abierta: muestra la cámara en `box` hasta leer un código o tocar «Cerrar cámara».
// Si la ventana se cierra, la cámara se apaga sola.
async function inlineScan(box, onCode) {
  box.stopScan?.();
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
  catch { return toast('No se pudo abrir la cámara', 'err'); }
  if (!box.isConnected) { stream.getTracks().forEach((t) => t.stop()); return; }
  box.innerHTML = '<video playsinline autoplay muted class="scan-video"></video><div class="row end"><button type="button" class="btn sm ghost">Cerrar cámara</button></div>';
  box.classList.remove('hidden');
  const video = $('video', box);
  video.srcObject = stream;
  let active = true;
  const stop = () => {
    if (!active) return;
    active = false;
    stream.getTracks().forEach((t) => t.stop());
    box.stopScan = null;
    box.innerHTML = '';
    box.classList.add('hidden');
  };
  box.stopScan = stop;
  $('button', box).addEventListener('click', stop);
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const detector = new window.BarcodeDetector();
  while (active) {
    await new Promise((r) => setTimeout(r, 250));
    if (!video.isConnected) { stop(); return; } // se cerró la ventana
    if (!active || video.readyState < 2) continue;
    try {
      const codes = await detector.detect(video);
      const c = String(codes[0]?.rawValue || '').trim();
      if (c && active) { stop(); onCode(c); return; }
    } catch { /* cuadro no listo */ }
  }
}
// Producto por código escaneado: primero código de barras exacto, luego SKU
const productByScan = (code) => {
  const c = String(code || '').trim();
  return S.products.find((p) => p.barcode && p.barcode === c) || S.products.find((p) => hasCode(p, c)) || S.products.find((p) => p.sku && norm(p.sku) === norm(c)) || null;
};

// ---------- productos a granel (por kilo), dólar y báscula ----------
const isBulk = (p) => /^(kg|kgs|kilo|kilos|kilogramos?|g|gr|grs|gramos?)$/i.test(String(p?.unit || '').trim());
const bulkProducts = () => S.products.filter((p) => isBulk(p) && p.active !== false);
// Perecederos: lo que se vende por kilo y lo que el administrador marcó como perecedero aunque se venda
// por pieza (un chile, un elote, una rebanada de queso: al tocarlo se agrega 1 pieza sin pesar).
// Los perecederos no llevan existencia.
const isPerishable = (p) => isBulk(p) || p?.perishable === true;
const perishables = () => S.products.filter((p) => isPerishable(p) && p.active !== false);
const kgFmt = (n) => `${(Math.round(Number(n) * 1000) / 1000).toLocaleString('es-MX', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kg`;
const qtyLabel = (i) => (i.unit === 'kg' ? kgFmt(i.qty) : String(i.qty));

// Tipo de cambio del dólar: lo fija el administrador y se queda así hasta que él lo cambie.
// Se guarda en la nube (app_settings) para que todos los dispositivos usen el mismo valor.
const usdRate = () => S.appSettings.get('usd_rate') || null;
function fxCard() {
  const fx = usdRate();
  const rate = Number(fx?.value?.rate) || 0;
  const usd = rate ? cartTotal() / rate : 0;
  return `<div class="fx-card">
    <span class="fx-flag" title="Tipo de cambio del dólar"><i class="ic ic-dollar"></i></span>
    <div class="grow">${rate ? `<b>1 dólar = ${fmt(rate)}</b><br><small class="muted">${isAdmin() ? `Fijado por ${esc(fx.user_name || 'el administrador')} · ` : 'Actualizado '}${dateTime(fx.updated_at)}</small>` : `<span class="muted">Tipo de cambio sin asignar${isAdmin() ? '' : ' (lo asigna el administrador)'}</span>`}</div>
    ${rate && S.cart.length ? `<div class="r"><small class="muted">Venta actual</small><br><b>US$ ${usd.toFixed(2)}</b></div>` : ''}
    ${isAdmin() ? `<button class="btn sm ${rate ? 'ghost' : 'primary'}" data-action="fx-edit">${rate ? 'Cambiar' : 'Asignar'}</button>` : ''}
  </div>`;
}
function fxModal() {
  if (!isAdmin()) return toast('Solo el administrador puede cambiar el tipo de cambio', 'err');
  const cur = Number(usdRate()?.value?.rate) || '';
  openModal(`<h2>Tipo de cambio del dólar</h2>
    <p class="muted">El valor se queda fijo en todos los dispositivos hasta que lo vuelvas a cambiar.</p>
    <label>1 dólar = (pesos)<input id="fxRate" inputmode="decimal" value="${cur}" placeholder="Ej. 18.50"></label>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="fxOk" data-enter>Guardar ${sc('Enter')}</button></div>`);
  $('#fxRate').select();
  $('#fxOk').addEventListener('click', async () => {
    const rate = r2(num($('#fxRate').value));
    if (rate <= 0) return toast('Escribe un valor válido', 'err');
    if (!await sensible([(rate < 10 || rate > 30) && `Dólar a ${fmt(rate)}`])) return;
    const prev = usdRate();
    closeModal();
    await saveMany([['app_settings', { ...(prev || {}), id: 'usd_rate', value: { rate }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }]]);
    toast(`Dólar fijado en ${fmt(rate)}`, 'ok');
  });
}

// Menú de perecederos (productos por kilo). Quien puede editar productos cambia el precio ahí mismo.
function perishablesModal() {
  const list = perishables().sort(byName);
  const edit = can('products_edit');
  openModal(`<h2>Perecederos <small class="muted">· por kilo y por pieza</small></h2>
    ${list.length ? `<input type="search" id="perSearch" placeholder="Buscar…${isDesktop() ? ' (Enter abre el primero · Tab para moverse)' : ''}">` : ''}
    <div class="tiles per-grid">${list.map((p) => { const src = imgSrc(p); return `<div class="per-cell" data-name="${esc(norm(p.name))}">
      <button class="tile" data-action="bulk-add" data-id="${p.id}" title="${esc(p.name)}">
        <span class="tile-media ${src ? 'has-photo' : ''}" style="--h:${hueOf(p.name)}"><span class="tile-initials">${esc(initials(p.name))}</span>
          ${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-onerr="tile">` : ''}</span>
        <span class="tile-body"><span class="tile-name">${esc(p.name)}</span>
          <span class="tile-foot"><span class="tile-price">${fmt(p.price)}<small>${isBulk(p) ? '/kg' : ' c/u'}</small></span>${S.tracked.has(p.id) ? `<span class="tile-stock ${isLow(p) ? 'low' : ''}">${isBulk(p) ? kgFmt(stockOf(p.id)) : qtyFmt(stockOf(p.id), p.unit)}</span>` : ''}</span></span>
      </button>
      ${edit ? `<label class="per-price">${isBulk(p) ? 'Precio por kilo' : 'Precio por pieza'}<input class="num perPrice" data-id="${p.id}" inputmode="decimal" value="${Number(p.price).toFixed(2)}"></label>` : ''}
    </div>`; }).join('') || '<p class="muted">Aún no hay perecederos. Créalos con la unidad <b>kg</b>, o márcalos como <b>Perecedero</b> en <b>Productos → Editar</b> (administrador).</p>'}</div>
    ${edit ? '<p class="muted"><small>Los precios se guardan al salir de cada casilla y quedan en el historial de precios.</small></p>' : ''}
    <div class="row gap end wrap">${edit ? '<button class="btn" data-action="bulk-new">+ Nuevo producto por kilo</button>' : ''}<span class="grow"></span><button class="btn ghost" data-action="close">Cerrar</button></div>`, { wide: true });
  $('#perSearch')?.addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; e.preventDefault(); $$('.per-cell').find((r) => r.style.display !== 'none')?.querySelector('.tile')?.click(); });
  $('#perSearch')?.addEventListener('input', (e) => { const t = norm(e.target.value); $$('.per-cell').forEach((r) => { r.style.display = !t || hasWords(r.dataset.name, t) ? '' : 'none'; }); });
  $$('.perPrice').forEach((el) => el.addEventListener('change', async () => {
    const p = product(el.dataset.id);
    const price = r2(num(el.value));
    if (!p || price <= 0) { el.value = Number(p?.price || 0).toFixed(2); return toast('Escribe un precio válido', 'err'); }
    if (price === Number(p.price)) return;
    if (!await sensible([oddPrice(p, { ...p, price })])) { el.value = Number(p.price).toFixed(2); return; }
    await saveMany([['products', { ...p, price }]], { source: 'manual', note: 'Cambio desde Perecederos' });
    el.value = price.toFixed(2);
    toast(`${p.name}: ${fmt(price)}${isBulk(p) ? '/kg' : ' c/u'}`, 'ok');
  }));
}

// Aviso en la parte de abajo (solo en escritorio) cuando llega de otro dispositivo un cambio
// en el precio de un perecedero o en el valor del dólar. Se queda hasta que lo cierren.
// Las últimas 10 se guardan en este dispositivo y se consultan con la campana de arriba.
const NOTICE_MAX = 10;
const priceSnapshot = () => ({
  ready: S.products.length > 0,
  bulk: new Map(perishables().map((p) => [p.id, Number(p.price)])),
  usd: Number(usdRate()?.value?.rate) || 0,
});
const noticeLine = (l) => `<div><i class="ic ic-${l.kind === 'usd' ? 'dollar' : 'leaf'}"></i> <b>${esc(l.name)}</b>: ${fmt(l.old)} → <b>${fmt(l.price)}</b>${l.kind === 'bulk' ? '/kg' : l.kind === 'pz' ? ' c/u' : ''}</div>`;
async function priceNotices(before) {
  if (!before.ready || !isDesktop()) return;
  const lines = [];
  for (const p of perishables()) {
    const old = before.bulk.get(p.id);
    if (old === undefined || old === Number(p.price)) continue;
    lines.push({ kind: isBulk(p) ? 'bulk' : 'pz', name: p.name, old, price: Number(p.price) });
  }
  const rate = Number(usdRate()?.value?.rate) || 0;
  if (before.usd && rate && rate !== before.usd) lines.push({ kind: 'usd', name: 'Dólar', old: before.usd, price: rate });
  if (!lines.length) return;
  const at = new Date().toISOString();
  let box = $('#priceNotices');
  if (!box) { box = document.createElement('div'); box.id = 'priceNotices'; document.body.append(box); }
  const el = document.createElement('div');
  el.className = 'price-notice';
  el.innerHTML = `<div class="grow"><small class="muted">Cambio de precio · ${timeOf(at)}</small>${lines.map(noticeLine).join('')}</div>
    <button class="pn-x" title="Cerrar" aria-label="Cerrar"><i class="ic ic-x"></i></button>`;
  $('button', el).addEventListener('click', () => el.remove());
  box.append(el);
  while (box.children.length > 4) box.firstElementChild.remove();
  const list = [{ at, lines }, ...((await db.getMeta('price_notices')) || [])].slice(0, NOTICE_MAX);
  await db.setMeta('price_notices', list);
  await db.setMeta('price_notices_unread', Math.min(NOTICE_MAX, ((await db.getMeta('price_notices_unread')) || 0) + 1));
  noticeBadge();
}
async function noticeBadge() {
  const n = (await db.getMeta('price_notices_unread')) || 0;
  const b = $('#noticeCount');
  if (b) { b.textContent = n; b.hidden = !n; }
}
async function noticesModal() {
  const list = (await db.getMeta('price_notices')) || [];
  await db.setMeta('price_notices_unread', 0);
  noticeBadge();
  $$('.price-notice').forEach((el) => el.remove());
  openModal(`<h2>Cambios de precio <small class="muted">· últimos ${NOTICE_MAX}</small></h2>
    <p class="muted"><small>Perecederos y dólar cambiados desde otro dispositivo. Se guardan solo en esta computadora.</small></p>
    ${list.length ? `<div class="notice-list">${list.map((n) => `<div class="notice-item"><small class="muted">${dateTime(n.at)}</small>${n.lines.map(noticeLine).join('')}</div>`).join('')}</div>` : '<p class="muted">Todavía no hay cambios de precio.</p>'}
    <div class="row gap end"><button class="btn ghost" data-action="close">Cerrar</button></div>`);
}

// ---------- TORTILLA ----------
// La tortilla llega en varias entregas durante el día: cada una se anota con sus kilos y su precio por kilo
// (tortilla_receipts). "Pagar toda la tortilla" junta las entregas pendientes en una orden de compra recibida
// (source 'tortilla') y, si se paga con efectivo de la caja, registra el egreso (kind 'tortilla').
// Cada entrega suma a la existencia del producto "Tortilla" (que se vende por pieza: 1 pieza = medio kilo),
// con un movimiento de tipo 'tortilla'; si la entrega se quita, se resta con otro movimiento.
const TORTILLA_PZ_PER_KG = 2;
const TORTILLA_MAX_KG = 1000, TORTILLA_MAX_PRICE = 1000; // por encima es un error de captura
const tortillaProduct = () => S.products.find((p) => norm(p.name).trim() === 'tortilla' && p.active !== false) || null;
const tortillaPz = (kg) => r2(Number(kg) * TORTILLA_PZ_PER_KG);
const pzFmt = (n) => `${r2(n).toLocaleString('es-MX')} pz`;
const tortillaPending = () => S.tortilla.filter((t) => !t.po_id);
const kg3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const tortillaKg = (list) => kg3(list.reduce((t, x) => t + Number(x.kg), 0));
const tortillaTotal = (list) => r2(list.reduce((t, x) => t + Number(x.kg) * Number(x.price), 0));
function tortillaLastPrice() {
  for (let i = S.tortilla.length - 1; i >= 0; i--) if (Number(S.tortilla[i].price) > 0) return Number(S.tortilla[i].price);
  // Sin entregas anteriores: el costo por pieza del producto convertido a kilo
  return r2((Number(tortillaProduct()?.cost) || 0) * TORTILLA_PZ_PER_KG);
}
function tortillaLine() {
  const p = tortillaPending();
  return p.length ? `${kgFmt(tortillaKg(p))} · ${fmt(tortillaTotal(p))} por pagar` : 'Nada pendiente de pagar';
}
const timeOf = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
const sameDay = (iso) => dayKey(iso) === dayKey(new Date());
function tortillaRows(list, { remove = false } = {}) {
  return list.map((t) => `<tr><td><small>${sameDay(t.created_at) ? `Hoy ${timeOf(t.created_at)}` : dateTime(t.created_at)}</small>${t.note ? `<br><small class="muted">${esc(t.note)}</small>` : ''}</td>
    <td class="r">${kgFmt(t.kg)}</td><td class="r">${fmt(t.price)}</td><td class="r">${fmt(Number(t.kg) * Number(t.price))}</td><td><small>${esc(t.user_name || '')}</small></td>
    ${remove ? `<td class="r"><button class="btn sm ghost" data-tort-del="${t.id}" title="Quitar esta entrega (se anotó por error)"><i class="ic ic-x"></i></button></td>` : ''}</tr>`).join('');
}
function tortillaModal() {
  const pend = tortillaPending();
  const total = tortillaTotal(pend);
  const last = tortillaLastPrice();
  const paid = S.pos.filter((o) => o.source === 'tortilla' && o.status === 'received').slice(0, 5);
  openModal(`<h2><i class="ic ic-tortilla"></i> Tortilla</h2>
    <div class="tort-add">
      <label>Kilos recibidos<input id="toKg" inputmode="decimal" placeholder="Ej. 10"></label>
      <label>Precio por kilo<input id="toPrice" inputmode="decimal" value="${last ? last.toFixed(2) : ''}" placeholder="0.00"></label>
      <label class="tort-note">Nota (opcional)<input id="toNote" placeholder="Ej. entrega de la tarde"></label>
      <button class="btn primary" id="toAdd" data-enter>Agregar ${sc('Enter')}</button>
    </div>
    <p class="muted" id="toCalc"><small>Anota cada entrega en cuanto llegue; cuando se le pague al tortillero usa <b>Pagar toda la tortilla</b>.</small></p>
    <p class="muted tort-stock"><small>${tortillaProduct() ? `Cada kilo suma ${TORTILLA_PZ_PER_KG} piezas a la existencia de <b>${esc(tortillaProduct().name)}</b> (hoy: ${pzFmt(stockOf(tortillaProduct().id))}).` : '<span class="low">No se encontró el producto <b>Tortilla</b>: lo recibido no se suma a ninguna existencia.</span>'}</small></p>
    <h3>Pendiente de pagar</h3>
    ${pend.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Entrega</th><th class="r">Kilos</th><th class="r">Precio/kg</th><th class="r">Importe</th><th>Anotó</th><th></th></tr></thead>
      <tbody>${tortillaRows(pend, { remove: true })}</tbody>
      <tfoot><tr><td><b>${pend.length} entrega${pend.length === 1 ? '' : 's'}</b></td><td class="r"><b>${kgFmt(tortillaKg(pend))}</b></td><td></td><td class="r"><b>${fmt(total)}</b></td><td colspan="2"></td></tr></tfoot></table></div>`
    : '<p class="muted">No hay tortilla pendiente de pagar.</p>'}
    ${paid.length ? `<details><summary><b>Últimos pagos</b></summary><div class="table-wrap"><table class="table compact"><thead><tr><th>Orden</th><th>Pagada</th><th class="r">Total</th><th>De caja</th>${can('purchases') ? '<th></th>' : ''}</tr></thead>
      <tbody>${paid.map((o) => `<tr><td>${esc(o.folio)}</td><td><small>${dateTime(o.received_at || o.created_at)}</small></td><td class="r">${fmt(o.total)}</td><td><small>${num(o.cash_paid) ? fmt(o.cash_paid) : 'No'}</small></td>
        ${can('purchases') ? `<td class="r"><button class="btn sm" data-action="po-open" data-id="${o.id}">Ver</button></td>` : ''}</tr>`).join('')}</tbody></table></div></details>` : ''}
    <div class="row gap end wrap"><button class="btn ghost" data-action="close">Cerrar ${sc('Esc')}</button>
      <button class="btn danger" id="toPay" ${pend.length ? '' : 'disabled'}><i class="ic ic-wallet"></i> Pagar toda la tortilla${pend.length ? ` · ${fmt(total)}` : ''}</button></div>`, { wide: true });
  const calc = () => {
    const kg = num($('#toKg').value), price = num($('#toPrice').value);
    if (kg > 0 && price > 0) $('#toCalc').innerHTML = `Esta entrega: <b>${kgFmt(kg)} × ${fmt(price)} = ${fmt(kg * price)}</b>${tortillaProduct() ? ` · suma ${pzFmt(tortillaPz(kg))} a la existencia` : ''}`;
  };
  $('#toKg').addEventListener('input', calc);
  $('#toPrice').addEventListener('input', calc);
  $('#toKg').focus();
  $('#toAdd').addEventListener('click', async () => {
    const kg = kg3(num($('#toKg').value));
    const price = r2(num($('#toPrice').value));
    if (kg <= 0) { $('#toKg').focus(); return toast('Escribe los kilos recibidos', 'err'); }
    if (price <= 0) { $('#toPrice').focus(); return toast('Escribe el precio por kilo', 'err'); }
    if (kg > TORTILLA_MAX_KG) { $('#toKg').select(); return toast(`${kgFmt(kg)} es demasiado: revisa los kilos (¿se escaneó un código?)`, 'err'); }
    if (price > TORTILLA_MAX_PRICE) { $('#toPrice').select(); return toast(`${fmt(price)} por kilo es demasiado: revisa el precio (¿se escaneó un código?)`, 'err'); }
    const usual = Math.max(...S.tortilla.slice(-30).map((t) => Number(t.kg)).filter((n) => n <= TORTILLA_MAX_KG), 35);
    const lastP = tortillaLastPrice();
    if (!await sensible([kg > usual * 2 && `${kgFmt(kg)} de tortilla; la entrega más grande ha sido de ${kgFmt(usual)}`,
      lastP > 0 && lastP <= TORTILLA_MAX_PRICE && (price > lastP * 1.5 || price < lastP / 1.5) && `${fmt(price)} por kilo; el último precio fue ${fmt(lastP)}`])) return;
    const id = uuid();
    const prod = tortillaProduct();
    const pairs = [['tortilla_receipts', { id, kg, price, amount: r2(kg * price), note: $('#toNote').value.trim(), po_id: null, paid_at: null, paid_by: null, user_name: userName(), device_id: S.device.id }]];
    if (prod) pairs.push(movement(prod.id, tortillaPz(kg), 'tortilla', id, `Tortilla recibida (${kgFmt(kg)})`));
    await saveMany(pairs);
    toast(`Tortilla anotada: ${kgFmt(kg)} · ${fmt(kg * price)}${prod ? ` · +${pzFmt(tortillaPz(kg))} a la existencia` : ''}`, 'ok');
    tortillaModal();
  });
  $$('[data-tort-del]').forEach((b) => b.addEventListener('click', async () => {
    const t = S.tortilla.find((x) => x.id === b.dataset.tortDel);
    if (!t || t.po_id) return;
    if (!await ask(`¿Quitar la entrega de ${kgFmt(t.kg)} (${fmt(Number(t.kg) * Number(t.price))})? Úsalo solo si se anotó por error.`)) return;
    // Se resta solo si al anotarla se sumó a la existencia
    const added = S.movements.find((m) => m.type === 'tortilla' && m.ref_id === t.id && Number(m.qty) > 0);
    const pairs = [['tortilla_receipts', { ...t, deleted: true }]];
    if (added) pairs.push(movement(added.product_id, -Number(added.qty), 'tortilla', t.id, `Entrega de tortilla quitada (${kgFmt(t.kg)})`));
    await saveMany(pairs);
    toast(`Entrega quitada${added ? ` · −${pzFmt(added.qty)} de la existencia` : ''}`, 'ok');
    tortillaModal();
  }));
  $('#toPay').addEventListener('click', () => tortillaPayModal());
}
function tortillaPayModal() {
  const pend = tortillaPending();
  if (!pend.length) return tortillaModal();
  const ids = pend.map((t) => t.id).sort().join();
  const total = tortillaTotal(pend);
  openModal(`<h2><i class="ic ic-wallet"></i> Pagar toda la tortilla</h2>
    <p>Se pagan <b>${pend.length} entrega${pend.length === 1 ? '' : 's'}</b> · <b>${kgFmt(tortillaKg(pend))}</b> · total <b>${fmt(total)}</b>.</p>
    <p class="muted"><small>Se creará una <b>orden de compra recibida</b> de la tortillería con cada entrega como renglón. La existencia ya se sumó al anotar cada entrega.</small></p>
    ${cashPayHtml(total)}
    <div class="row gap end wrap"><button class="btn ghost" id="tpBack">Regresar</button><button class="btn primary" id="tpOk">Pagar ${fmt(total)}</button></div>`);
  bindCashPay();
  $('#tpBack').addEventListener('click', () => tortillaModal());
  $('#tpOk').addEventListener('click', async () => {
    const pay = readCashPay(total);
    if (pay.error) {
      toast(pay.error, 'err');
      if (pay.needsSession) openCashModal(() => tortillaPayModal());
      return;
    }
    // Si mientras tanto llegó (o se quitó) una entrega desde otro dispositivo, se vuelve a confirmar
    const now = tortillaPending();
    if (now.map((t) => t.id).sort().join() !== ids) { toast('Cambiaron las entregas pendientes: revisa el total otra vez', 'err'); return tortillaPayModal(); }
    if (pay.amount && pay.amount > sessionSummary(S.session).expected && !await ask('El pago es mayor al efectivo que debería haber en caja. ¿Registrarlo de todos modos?')) return;
    const pairs = [];
    let sup = S.suppliers.find((s) => norm(s.name).includes('tortill'));
    if (!sup && can('purchases')) { sup = { id: uuid(), name: 'Tortillería', contact: '', phone: '', email: '', notes: 'Proveedor creado al pagar la tortilla' }; pairs.push(['suppliers', sup]); }
    const at = new Date().toISOString();
    const o = {
      id: uuid(), folio: await nextFolio('OC'), supplier_id: sup?.id || null, supplier_name: sup?.name || 'Tortillería', status: 'received',
      items: now.map((t) => ({ product_id: null, name: `Tortilla · ${dateTime(t.created_at)}${t.note ? ` · ${t.note}` : ''}`, qty: Number(t.kg), cost: Number(t.price), net_cost: Number(t.price), tortilla_id: t.id })),
      subtotal: total, discount_type: 'pct', discount_value: 0, discount_amount: 0, discount_prorate: true, tax_type: 'pct', tax_value: 0, tax_amount: 0, tax_prorate: true, total,
      cash_paid: pay.amount, cash_session_id: pay.amount ? S.session.id : null,
      notes: `Pago de tortilla: ${now.length} entrega(s), ${kgFmt(tortillaKg(now))}`, expected_date: null, received_at: at, source: 'tortilla', ticket_ref: null,
    };
    pairs.push(['purchase_orders', o]);
    if (pay.amount) pairs.push(['cash_movements', { id: uuid(), session_id: S.session.id, type: 'out', kind: 'tortilla', amount: pay.amount, reason: `Pago de tortilla ${o.folio}`, user_name: userName(), device_id: S.device.id }]);
    for (const t of now) pairs.push(['tortilla_receipts', { ...t, po_id: o.id, paid_at: at, paid_by: userName() }]);
    closeModal();
    await saveMany(pairs);
    toast(`Tortilla pagada: orden ${o.folio} por ${fmt(total)}${pay.amount ? ` · egreso de caja ${fmt(pay.amount)}` : ''}`, 'ok');
  });
}

// ---------- CONTEO RÁPIDO ----------
// Botón en Vender: cualquier cajero cuenta los productos sugeridos (y otros que busque). Al guardar, la existencia
// se ajusta a lo contado con un movimiento 'count' y cada producto queda en stock_counts (sale en el Resumen por día).
// Los sugeridos los elige el administrador (app_settings 'quick_count'); si nunca los ha elegido, se usan estos:
const QC_DEFAULT = ['huevo', 'cigarro rojo', 'cigarro mentolado'];
function quickCountIds() {
  const st = S.appSettings.get('quick_count');
  if (Array.isArray(st?.value?.product_ids)) return st.value.product_ids.filter((id) => product(id) && !noStock(product(id)));
  return QC_DEFAULT.map((n) => S.products.find((p) => norm(p.name).trim() === n && p.active !== false && !noStock(p))?.id).filter(Boolean);
}
const lastCount = (id) => S.counts.find((c) => c.product_id === id); // S.counts va del más reciente al más antiguo
function quickCountLine() {
  const ids = quickCountIds();
  if (!ids.length) return 'Sin productos sugeridos';
  const done = new Set(S.counts.filter((c) => sameDay(c.created_at)).map((c) => c.product_id));
  return `${ids.filter((id) => done.has(id)).length} de ${ids.length} contados hoy`;
}
async function saveQuickCountIds(ids) {
  const prev = S.appSettings.get('quick_count');
  await saveMany([['app_settings', { ...(prev || {}), id: 'quick_count', value: { product_ids: ids }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }]]);
}
const qtyFmt = (n, unit) => `${r2(n).toLocaleString('es-MX')} ${unit || 'pz'}`;
const diffHtml = (d, unit) => (d === 0 ? '<span class="pos">Cuadra</span>' : `<b class="${d < 0 ? 'neg' : 'pos'}">${d > 0 ? '+' : '−'}${qtyFmt(Math.abs(d), unit)}</b>`);

// hidden: sugeridos que se quitaron solo de este conteo (la próxima vez vuelven a aparecer)
function quickCountModal(extra = [], values = {}, hidden = []) {
  const sug = quickCountIds();
  const ids = [...sug.filter((id) => !hidden.includes(id)), ...extra.filter((id) => !sug.includes(id) && product(id))];
  const admin = isAdmin();
  const neg = negatives().filter((p) => !ids.includes(p.id));
  openModal(`<h2><i class="ic ic-clipboard"></i> Conteo rápido</h2>
    <p class="muted"><small>Cuenta lo que hay físicamente y escribe la cantidad. Al guardar, la existencia se ajusta a lo contado y la diferencia queda registrada. Deja vacío lo que no contaste.</small></p>
    ${ids.length ? `<div class="qc-list">${ids.map((id) => {
      const p = product(id);
      const last = lastCount(id);
      const isSug = sug.includes(id);
      return `<div class="qc-row">
        <div class="qc-name"><b>${esc(p.name)}</b>${isSug ? '' : ' <span class="badge">Extra</span>'}
          <br><small class="muted">Sistema: <b>${qtyFmt(stockOf(id), p.unit)}</b>${last ? ` · último conteo ${sameDay(last.created_at) ? `hoy ${timeOf(last.created_at)}` : dateTime(last.created_at)}` : ''}</small></div>
        <label class="qc-count">Contado<input class="num qc-in" data-id="${id}" inputmode="decimal" value="${esc(values[id] ?? '')}" placeholder="—"></label>
        <span class="qc-diff" data-diff="${id}"></span>
        <span class="qc-act">${admin && !isSug ? `<button type="button" class="btn sm" data-qc-sug="${id}">Agregar a sugeridos</button>` : ''}<button type="button" class="btn sm ghost" data-qc-drop="${id}" title="Quitar de este conteo" aria-label="Quitar de este conteo"><i class="ic ic-x"></i></button></span>
      </div>`;
    }).join('')}</div>` : `<p class="muted">${hidden.length ? 'Quitaste los sugeridos de este conteo; volverán a aparecer la próxima vez.' : `No hay productos sugeridos.${admin ? ' Busca uno abajo y presiona <b>Agregar a sugeridos</b>.' : ' El administrador los elige.'}`}</p>`}
    <div class="qc-search">${catalogSearchBox(0, 'qcSearch', 'Contar otro producto: nombre, código de barras o SKU…')}${hasScanner() ? '<button type="button" class="btn icon" id="qcScan" title="Escanear con cámara" aria-label="Escanear con cámara"><i class="ic ic-scan"></i></button>' : ''}</div>
    ${neg.length ? `<p><button type="button" class="btn sm" id="qcNeg"><i class="ic ic-alert"></i> Agregar ${Math.min(NEG_BATCH, neg.length)} en negativo</button> <small class="muted">${neg.length} producto${neg.length === 1 ? '' : 's'} con existencia menor a cero</small></p>` : ''}
    <p class="muted"><small>La <b>✕</b> quita el producto solo de este conteo: la próxima vez vuelve a aparecer.${admin ? ' Los <b>sugeridos</b> aparecen siempre para todos los cajeros; para quitarlos de forma permanente ve a <b>Ajustes → Conteo rápido</b>.' : ''}</small></p>
    <div class="row gap end wrap"><button class="btn primary" id="qcSave">Guardar conteo</button></div>`, { wide: true, dirty: () => $$('#modal .qc-in').some((i) => i.value.trim() !== ''),
    dirtyMsg: '¿Salir sin guardar el conteo? Se perderán las cantidades que ya escribiste.' });
  const m = $('#modal');
  const vals = () => Object.fromEntries($$('.qc-in', m).map((i) => [i.dataset.id, i.value]));
  const upd = (inp) => {
    const p = product(inp.dataset.id);
    const out = $(`[data-diff="${inp.dataset.id}"]`, m);
    out.innerHTML = inp.value.trim() === '' ? '' : diffHtml(r2(num(inp.value) - stockOf(p.id)), p.unit);
  };
  const inputs = $$('.qc-in', m);
  inputs.forEach((inp, i) => {
    upd(inp);
    inp.addEventListener('input', () => upd(inp));
    // Enter pasa al siguiente producto; en el último, guarda
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation();
      if (inputs[i + 1]) { inputs[i + 1].focus(); inputs[i + 1].select(); } else $('#qcSave').click();
    });
  });
  if (matchMedia('(pointer:fine)').matches) (inputs.find((x) => x.value === '') || inputs[0])?.focus();
  // Agrega el producto al conteo (o lo regresa si era un sugerido quitado) y deja el cursor en su cantidad
  const addToCount = (p, v) => {
    if (noStock(p)) { noStockToast(p); return quickCountModal(extra, v, hidden); }
    if (hidden.includes(p.id)) quickCountModal(extra, v, hidden.filter((x) => x !== p.id)); // un sugerido quitado vuelve
    else quickCountModal(ids.includes(p.id) ? extra : [...extra, p.id], v, hidden);
    const inp = $(`.qc-in[data-id="${p.id}"]`);
    inp?.focus(); inp?.select();
  };
  bindCatalogSearch(m, 'qcSearch', (_i, p) => addToCount(p, vals()));
  $('#qcNeg', m)?.addEventListener('click', () => {
    const add = neg.slice(0, NEG_BATCH).map((p) => p.id);
    quickCountModal([...extra, ...add.filter((id) => !sug.includes(id))], vals(), hidden.filter((id) => !add.includes(id)));
    $(`.qc-in[data-id="${add[0]}"]`)?.focus();
  });
  $('#qcScan', m)?.addEventListener('click', () => {
    const v = vals(); // lo ya escrito se conserva al volver de la cámara
    scanCamera((code) => {
      const p = productByScan(code);
      if (p) return addToCount(p, v);
      toast(`El código ${code} no está en el catálogo`, 'err');
      quickCountModal(extra, v, hidden);
    }, { onCancel: () => quickCountModal(extra, v, hidden) });
  });
  $$('[data-qc-drop]', m).forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.qcDrop;
    const v = vals(); delete v[id];
    if (sug.includes(id)) quickCountModal(extra, v, [...hidden, id]);
    else quickCountModal(extra.filter((x) => x !== id), v, hidden);
  }));
  $$('[data-qc-sug]', m).forEach((b) => b.addEventListener('click', async () => {
    const v = vals(); const id = b.dataset.qcSug;
    await saveQuickCountIds([...sug, id]);
    toast(`${product(id)?.name} agregado a sugeridos`, 'ok');
    quickCountModal(extra.filter((x) => x !== id), v, hidden);
  }));
  $('#qcSave').addEventListener('click', async () => {
    const filled = $$('.qc-in', m).filter((i) => i.value.trim() !== '');
    if (!filled.length) return toast('Escribe lo contado de al menos un producto', 'err');
    const bad = filled.find((i) => !Number.isFinite(parseFloat(i.value.replace(',', '.'))) || num(i.value) < 0);
    if (bad) { bad.focus(); return toast('Revisa las cantidades: deben ser números de 0 en adelante', 'err'); }
    await saveCounts(filled.map((i) => ({ p: product(i.dataset.id), counted: num(i.value) })), 'Conteo rápido');
  });
}
// Guarda lo contado ([{ p, counted }]): ajusta la existencia con un movimiento 'count' y deja el registro en stock_counts
async function saveCounts(entries, title) {
  if (!await sensible(entries.map(({ p, counted }) => oddStock(p, counted)))) return;
  const batch = uuid();
  const pairs = [];
  const done = [];
  for (const { p, counted: c } of entries) {
    const expected = r2(stockOf(p.id));
    const counted = r2(c);
    const difference = r2(counted - expected);
    const mv = difference !== 0 ? movement(p.id, difference, 'count', batch, `${title}: contado ${counted}, sistema ${expected}`) : null;
    if (mv) pairs.push(mv);
    const rec = { id: uuid(), batch_id: batch, product_id: p.id, product_name: p.name, unit: p.unit || 'pz', expected, counted, difference, movement_id: mv ? mv[1].id : null, session_id: S.session?.id || null, note: '', user_name: userName(), device_id: S.device.id };
    pairs.push(['stock_counts', rec]);
    done.push(rec);
  }
  closeModal();
  await saveMany(pairs);
  const off = done.filter((d) => d.difference !== 0);
  const left = negatives().length;
  openModal(`<div class="center"><div class="sale-done">${countSVG(currentTheme(), 'sale-done-art', !off.length)}</div>
    <h2>Conteo guardado</h2><p>${off.length ? `${off.length} producto${off.length === 1 ? '' : 's'} con diferencia; la existencia ya se ajustó a lo contado.` : 'Todo cuadra con el sistema.'}</p></div>
    <div class="table-wrap"><table class="table compact"><thead><tr><th>Producto</th><th class="r">Sistema</th><th class="r">Contado</th><th class="r">Diferencia</th></tr></thead>
    <tbody>${done.map((d) => `<tr><td>${esc(d.product_name)}</td><td class="r">${qtyFmt(d.expected, d.unit)}</td><td class="r">${qtyFmt(d.counted, d.unit)}</td><td class="r">${diffHtml(d.difference, d.unit)}</td></tr>`).join('')}</tbody></table></div>
    <div class="row gap end wrap">${left ? `<button class="btn" data-action="negatives">Quedan ${left} en negativo</button>` : ''}<button class="btn primary" data-action="close">Listo ${sc('Enter')}</button></div>`);
  $('#modal .btn.primary').focus();
}

// ---------- PRODUCTOS EN NEGATIVO ----------
// Una existencia menor a cero es un error de registro (nadie puede tener −5 piezas). Se listan del más vendido al menos
// vendido, con la causa probable según sus movimientos, y se corrigen contando (igual que el conteo rápido).
const NEG_BATCH = 5; // cuántos agrega de una vez el conteo rápido
const bySold = () => { const sold = salesByProduct(30); return (a, b) => (sold.get(b.id) || 0) - (sold.get(a.id) || 0) || stockOf(a.id) - stockOf(b.id) || byName(a, b); };
const negatives = () => S.products.filter(isNegative).sort(bySold());
function negReason(types) {
  if (types?.has('purchase') || types?.has('tortilla')) return 'Se vendió más de lo comprado: puede faltar una compra, o se compra por caja y se vende por pieza.';
  if (types?.has('import') || types?.has('initial') || types?.has('adjust') || types?.has('count')) return 'Se acabó lo que había registrado y no se anotó ninguna compra.';
  return 'Solo tiene ventas: nunca se anotó cuánto había.';
}
function negativesModal() {
  const list = negatives();
  const sold = salesByProduct(30);
  const types = new Map();
  for (const m of S.movements) { if (!types.has(m.product_id)) types.set(m.product_id, new Set()); types.get(m.product_id).add(m.type); }
  const row = (p, why) => { const src = imgSrc(p); return `<div class="qc-row neg-row" data-q="${esc(`${norm(p.name)} ${norm(p.sku)} ${codesOf(p).join(' ')}`)}">
      ${src ? `<img class="thumb" src="${esc(src)}" alt="" loading="lazy">` : '<span class="thumb empty"></span>'}
      <div class="qc-name"><b>${esc(p.name)}</b><br><small>Sistema: <b class="neg">${qtyFmt(stockOf(p.id), p.unit)}</b> · vendidos en 30 días: ${qtyFmt(sold.get(p.id) || 0, p.unit)}</small>${why ? `<br><small class="muted">${why}</small>` : ''}</div>
      <label class="qc-count">Hay en tienda<input class="num ng-in" data-id="${p.id}" inputmode="decimal" placeholder="—" aria-label="Cuánto hay de ${esc(p.name)}"></label></div>`; };
  openModal(`<h2><i class="ic ic-alert"></i> Productos en negativo <small class="muted">(${list.length})</small></h2>
    <p class="muted"><small>Cuenta los que puedas y deja vacíos los demás: al guardar, la existencia queda en lo que contaste. Primero están los que más se venden.</small></p>
    ${list.length ? '<input id="ngFind" type="search" placeholder="Buscar o escanear en esta lista…" aria-label="Buscar en esta lista">' : ''}
    <div class="qc-list neg-list">${list.map((p) => row(p, negReason(types.get(p.id)))).join('') || '<p class="muted">Ningún producto está en negativo.</p>'}
      <p class="muted hidden" id="ngNone">Ningún producto de esta lista coincide.</p></div>
    <div class="row gap end wrap"><button class="btn ghost" data-action="close">Cerrar</button>${list.length ? '<button class="btn primary" id="ngSave">Guardar conteo</button>' : ''}</div>`, { wide: true, dirty: () => $$('#modal .ng-in').some((i) => i.value.trim() !== ''),
    dirtyMsg: '¿Salir sin guardar el conteo? Se perderán las cantidades que ya escribiste.' });
  const m = $('#modal');
  const visible = () => $$('.ng-in', m).filter((i) => i.offsetParent);
  const find = $('#ngFind', m);
  const filter = () => {
    const q = norm(find.value.trim());
    let n = 0;
    $$('.neg-row', m).forEach((r) => { const ok = !q || hasWords(r.dataset.q, q); r.classList.toggle('hidden', !ok); if (ok) n++; });
    $('#ngNone', m).classList.toggle('hidden', !!n || !q);
  };
  find?.addEventListener('input', filter);
  find?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); filter(); visible()[0]?.focus(); } });
  // Enter pasa al siguiente; no guarda solo, para no cerrar la lista a medias
  $$('.ng-in', m).forEach((inp) => inp.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); e.stopPropagation();
    const v = visible(); (v[v.indexOf(inp) + 1] || $('#ngSave', m)).focus();
  }));
  $('#ngSave', m)?.addEventListener('click', async () => {
    const filled = $$('.ng-in', m).filter((i) => i.value.trim() !== '');
    if (!filled.length) return toast('Escribe lo contado de al menos un producto', 'err');
    const bad = filled.find((i) => !/^(\d+[.,]?\d*|[.,]\d+)$/.test(i.value.trim()));
    if (bad) { find.value = ''; filter(); bad.focus(); return toast('Revisa las cantidades: deben ser números de 0 en adelante', 'err'); }
    await saveCounts(filled.map((i) => ({ p: product(i.dataset.id), counted: num(i.value) })), 'Productos en negativo');
  });
  if (isDesktop()) $('.ng-in', m)?.focus();
}

// ---------- DEUDAS Y ENVASES ----------
// Cada persona tiene una cuenta (customers). A los clientes frecuentes los da de alta el administrador y se les
// puede fiar al cobrar ("A cuenta"); las deudas ocasionales las anota cualquier cajero con solo el nombre.
// El saldo es la suma de los movimientos (debt_moves): cargos (+) y abonos (−), en pesos o en envases.
// Clientes frecuentes: los abonos en efectivo entran a la caja abierta como ingreso (kind 'debt') y salen en el corte.
// "Deudas y Envases" (deudas ocasionales y envases) es solo un bloc de notas: lo que se anota ahí no toca la caja
// ni el inventario. Los clientes frecuentes no aparecen ahí; se manejan en Clientes.
const isNoteAcct = (c) => !!c && !c.frequent;
const DEBT_PAY = { cash: 'Efectivo', transfer: 'Transferencia', card_other: 'Tarjeta' };
const DEBT_METHOD = { sale: 'Venta a cuenta', manual: 'Anotado a mano', cash: 'Abono en efectivo', transfer: 'Abono por transferencia', card_other: 'Abono con tarjeta', return: 'Devolución de productos', cancel: 'Venta cancelada' };
const BOTTLE_TYPES = ['Coca-Cola 2.5 L retornable', 'Coca-Cola 500 ml vidrio', 'Caguama', 'Cerveza media', 'Garrafón de agua'];
function balanceOf(id) { return S.balances.get(id) || { money: 0, bottles: new Map() }; }
const customer = (id) => S.customers.find((x) => x.id === id);
const bottlesOwed = (b) => [...b.bottles.values()].filter((e) => e.qty > 0);
const bottleCount = (b) => r2(bottlesOwed(b).reduce((t, e) => t + e.qty, 0));
const bottleText = (b) => bottlesOwed(b).map((e) => `${e.qty} ${e.label}`).join(', ');
const pcs = (n) => `${r2(n)} envase${r2(n) === 1 ? '' : 's'}`;
const hasPending = (c) => { const b = balanceOf(c.id); return Math.abs(b.money) > 0.009 || bottleCount(b) > 0; };
const findAccount = (name, exceptId) => S.customers.find((c) => c.id !== exceptId && norm(c.name).trim() === norm(name).trim());
const canEditAccount = (c) => isAdmin() || !c.frequent;
function debtTotals() {
  let money = 0, bottles = 0, people = 0;
  for (const c of S.customers.filter(isNoteAcct)) {
    const b = balanceOf(c.id);
    const m = Math.max(0, b.money);
    const n = bottleCount(b);
    if (m > 0.009 || n > 0) people++;
    money += m; bottles += n;
  }
  return { money: r2(money), bottles: r2(bottles), people };
}
function debtSummaryLine() {
  const t = debtTotals();
  if (!t.people) return 'Sin pendientes';
  return [t.money ? `${fmt(t.money)} por cobrar` : '', t.bottles ? pcs(t.bottles) : ''].filter(Boolean).join(' · ');
}
// Revisa el límite de crédito de un cliente frecuente (0 = sin límite). El administrador puede pasarlo.
async function creditOk(c, amount) {
  const limit = c.frequent ? Number(c.credit_limit) || 0 : 0;
  if (!limit) return true;
  const owed = Math.max(0, balanceOf(c.id).money);
  const after = r2(owed + amount);
  if (after <= limit + 0.009) return true;
  if (isAdmin()) return ask(`Con esto ${c.name} debería ${fmt(after)} y su límite de crédito es ${fmt(limit)}. ¿Fiar de todos modos?`);
  toast(`Se pasa del límite de crédito de ${c.name} (límite ${fmt(limit)}, ya debe ${fmt(owed)}). Solo el administrador lo puede autorizar.`, 'err');
  return false;
}

function debtsModal() {
  S.acctFrom = 'debts';
  const t = debtTotals();
  const filters = [['pending', 'Con pendientes'], ['all', 'Todas las notas']];
  if (!filters.some(([v]) => v === S.debtFilter)) S.debtFilter = 'pending';
  openModal(`<h2 class="ico-title"><span class="per-ico debt-ico"><i class="ic ic-notebook"></i></span> Deudas y envases</h2>
    <div class="facts">
      <div class="fact"><span>Por cobrar</span><b class="${t.money ? 'neg' : ''}">${fmt(t.money)}</b></div>
      <div class="fact"><span>Envases prestados</span><b>${pcs(t.bottles)}</b></div>
      <div class="fact"><span>Personas con pendientes</span><b>${t.people}</b></div>
    </div>
    <p class="muted"><small><i class="ic ic-notebook"></i> Bloc de notas: lo que se anota aquí no toca la caja ni el inventario. Los clientes frecuentes (fiado) se manejan en <b>Clientes</b>.</small></p>
    <div class="debt-filters">
      <input type="search" id="dbSearch" placeholder="Buscar por nombre o teléfono…" value="${esc(S.debtSearch)}" autocomplete="off">
      <select id="dbFilter">${filters.map(([v, l]) => `<option value="${v}" ${S.debtFilter === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    </div>
    <div class="debt-list" id="dbList"></div>
    <div class="row gap end wrap">
      <button class="btn" data-action="customers-go"><i class="ic ic-users"></i> Clientes</button>
      <button class="btn primary" data-action="debt-new"><i class="ic ic-plus-circle"></i> Anotar deuda o préstamo de envases</button>
      <span class="grow"></span><button class="btn ghost" data-action="close">Cerrar</button>
    </div>`, { wide: true });
  const last = new Map();
  for (const m of S.debtMoves) if (!last.has(m.customer_id)) last.set(m.customer_id, m.created_at); // ya vienen del más reciente al más viejo
  const draw = () => {
    const q = norm(S.debtSearch).trim();
    const list = S.customers.filter((c) => isNoteAcct(c) && (S.debtFilter === 'all' || hasPending(c))
      && (!q || norm(`${c.name} ${c.phone || ''}`).includes(q)));
    if (S.debtFilter === 'pending') list.sort((a, b) => balanceOf(b.id).money - balanceOf(a.id).money || byName(a, b));
    const empty = S.debtFilter === 'pending' && !q ? 'Nadie debe nada. Anota una deuda o un préstamo de envases con el botón de abajo.'
      : 'Sin resultados.';
    $('#dbList').innerHTML = list.map((c) => {
      const b = balanceOf(c.id);
      const n = bottleCount(b);
      return `<button class="debt-row ${c.active === false ? 'inactive' : ''}" data-action="acct-open" data-from="debts" data-id="${c.id}">
        <span class="grow"><b>${esc(c.name)}</b> ${c.frequent ? '<span class="badge sent">Frecuente</span>' : ''}${c.active === false ? ' <span class="badge">Inactivo</span>' : ''}
          <br><small class="muted">${[c.phone ? esc(c.phone) : '', last.has(c.id) ? `Último movimiento ${dateTime(last.get(c.id))}` : 'Sin movimientos'].filter(Boolean).join(' · ')}</small></span>
        <span class="r">${b.money > 0.009 ? `<b class="neg">${fmt(b.money)}</b>` : b.money < -0.009 ? `<small class="pos">A favor ${fmt(-b.money)}</small>` : '<small class="muted">Sin deuda</small>'}
          ${n ? `<br><small title="${esc(bottleText(b))}"><i class="ic ic-bottle"></i> ${pcs(n)}</small>` : ''}</span>
      </button>`;
    }).join('') || `<p class="muted">${empty}</p>`;
  };
  draw();
  $('#dbSearch').addEventListener('input', (e) => { S.debtSearch = e.target.value; draw(); });
  $('#dbSearch').addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; e.preventDefault(); $('#dbList .debt-row')?.click(); });
  $('#dbFilter').addEventListener('change', (e) => { S.debtFilter = e.target.value; draw(); });
}

function debtMoveLabel(m) {
  if (m.kind === 'bottles') return m.type === 'charge' ? ['Préstamo de envases', 'mv-adjust'] : ['Devolvió envases', 'mv-sale_return'];
  if (m.type === 'charge') return [m.method === 'sale' ? 'Venta a cuenta' : 'Deuda', 'mv-sale'];
  return [m.method === 'return' ? 'Devolución' : m.method === 'cancel' ? 'Cancelación' : 'Abono', 'mv-purchase'];
}
function accountRows(moves, { actions = false } = {}) {
  return moves.map((m) => {
    const [label, cls] = debtMoveLabel(m);
    const sign = m.type === 'charge' ? '+' : '−';
    const detail = m.kind === 'bottles' ? esc(m.item || 'Envase')
      : `${esc(DEBT_METHOD[m.method] || '')}${m.ref ? ` ${esc(m.ref)}` : ''}`;
    return `<tr><td><small>${dateTime(m.created_at)}</small></td><td><span class="mv ${cls}">${label}</span></td>
      <td>${detail}${m.note ? `<br><small class="muted">${esc(m.note)}</small>` : ''}</td><td><small>${esc(m.user_name || '')}</small></td>
      <td class="r ${m.type === 'charge' ? 'neg' : 'pos'}">${sign}${m.kind === 'bottles' ? pcs(m.amount) : fmt(m.amount)}</td>
      ${actions ? `<td class="r">${isAdmin() && !m.sale_id ? `<button class="btn sm ghost" data-action="debt-void" data-id="${m.id}" title="Anular este movimiento">Anular</button>` : ''}</td>` : ''}</tr>`;
  }).join('');
}
function accountModal(id, from) {
  if (from) S.acctFrom = from;
  const c = customer(id);
  if (!c) return S.acctFrom === 'debts' ? debtsModal() : closeModal();
  const b = balanceOf(id);
  const n = bottleCount(b);
  const moves = S.debtMoves.filter((m) => m.customer_id === id);
  const limit = Number(c.credit_limit) || 0;
  const off = c.active === false;
  openModal(`<h2>${esc(c.name)} ${c.frequent ? '<span class="badge sent">Cliente frecuente</span>' : '<span class="badge">Deuda ocasional</span>'}${off ? ' <span class="badge cancelled">Inactivo</span>' : ''}</h2>
    ${c.phone || c.notes ? `<p class="muted">${[c.phone, c.notes].filter(Boolean).map(esc).join(' · ')}</p>` : ''}
    ${isNoteAcct(c) ? '<p class="muted"><small><i class="ic ic-notebook"></i> Solo notas: lo que se anota aquí no toca la caja ni el inventario.</small></p>' : ''}
    <div class="facts">
      <div class="fact"><span>${b.money < -0.009 ? 'Saldo a favor' : 'Debe'}</span><b class="${b.money > 0.009 ? 'neg' : b.money < -0.009 ? 'pos' : ''}">${fmt(Math.abs(b.money))}</b></div>
      <div class="fact"><span>Envases prestados</span><b>${pcs(n)}</b>${n ? `<small class="muted">${esc(bottleText(b))}</small>` : ''}</div>
      ${c.frequent ? `<div class="fact"><span>Límite de crédito</span><b>${limit ? fmt(limit) : 'Sin límite'}</b>${limit ? `<small class="muted">Disponible ${fmt(Math.max(0, limit - Math.max(0, b.money)))}</small>` : ''}</div>` : ''}
    </div>
    <div class="row gap wrap">
      <button class="btn primary" data-action="debt-entry" data-id="${c.id}" data-kind="money" data-type="payment"><i class="ic ic-banknote"></i> Abonar</button>
      ${n ? `<button class="btn" data-action="debt-entry" data-id="${c.id}" data-kind="bottles" data-type="payment"><i class="ic ic-undo"></i> Devolvió envases</button>` : ''}
      ${off ? '' : `<button class="btn" data-action="debt-entry" data-id="${c.id}" data-kind="money" data-type="charge"><i class="ic ic-plus-circle"></i> Agregar deuda</button>
      <button class="btn" data-action="debt-entry" data-id="${c.id}" data-kind="bottles" data-type="charge"><i class="ic ic-bottle"></i> Prestar envases</button>`}
      <span class="grow"></span>
      ${moves.length ? `<button class="btn ghost" data-action="debt-print" data-id="${c.id}"><i class="ic ic-printer"></i> Estado de cuenta</button>` : ''}
      ${canEditAccount(c) ? `<button class="btn ghost" data-action="customer-edit" data-id="${c.id}">Editar</button>` : ''}
    </div>
    <h3>Movimientos</h3>
    <div class="table-wrap debt-moves"><table class="table compact"><thead><tr><th>Fecha</th><th>Movimiento</th><th>Detalle</th><th>Usuario</th><th class="r">Importe</th><th></th></tr></thead>
      <tbody>${accountRows(moves, { actions: true }) || '<tr><td colspan="6" class="muted">Sin movimientos.</td></tr>'}</tbody></table></div>
    <div class="row gap end">${S.acctFrom === 'debts' ? '<button class="btn ghost" data-action="debts"><i class="ic ic-arrow-left"></i> Todas las cuentas</button>' : ''}<button class="btn ghost" data-action="close">Cerrar</button></div>`, { wide: true });
}
function accountStatementHtml(c) {
  const b = balanceOf(c.id);
  const moves = S.debtMoves.filter((m) => m.customer_id === c.id).slice(0, 60);
  return `<div class="ticket">
    <h3>${esc(S.settings.business_name)}</h3>
    <h4>ESTADO DE CUENTA</h4>
    <p><b>${esc(c.name)}</b><br>${dateTime(new Date().toISOString())}</p>
    <table>${moves.map((m) => `<tr><td><small>${dateTime(m.created_at)}</small><br>${debtMoveLabel(m)[0]}${m.kind === 'bottles' ? ` · ${esc(m.item || 'Envase')}` : m.ref ? ` ${esc(m.ref)}` : ''}</td>
      <td class="r">${m.type === 'charge' ? '+' : '−'}${m.kind === 'bottles' ? r2(m.amount) : fmt(m.amount)}</td></tr>`).join('')}</table>
    <p class="r"><b>${b.money < -0.009 ? `Saldo a favor ${fmt(-b.money)}` : `Debe ${fmt(Math.max(0, b.money))}`}</b>${bottleCount(b) ? `<br>Envases: ${esc(bottleText(b))}` : ''}</p>
  </div>`;
}
function debtReceiptHtml(c, m) {
  const b = balanceOf(c.id);
  return `<div class="ticket">
    <h3>${esc(S.settings.business_name)}</h3>
    <p><b>${m.kind === 'bottles' ? 'DEVOLUCIÓN DE ENVASES' : 'COMPROBANTE DE ABONO'}</b><br>${dateTime(m.created_at)}</p>
    <p>${esc(c.name)}</p>
    <p class="r"><b>${m.kind === 'bottles' ? `${pcs(m.amount)} · ${esc(m.item || '')}` : `Abono ${fmt(m.amount)}`}</b>${m.kind === 'money' ? `<br>${esc(DEBT_PAY[m.method] || '')}` : ''}</p>
    <p>${b.money < -0.009 ? `Saldo a favor: ${fmt(-b.money)}` : `Resta: <b>${fmt(Math.max(0, b.money))}</b>`}${bottleCount(b) ? `<br>Envases pendientes: ${esc(bottleText(b))}` : ''}<br>Atendió: ${esc(m.user_name || '')}</p>
  </div>`;
}

// Anotar una deuda o préstamo de envases (con o sin cuenta), un abono o una devolución de envases.
function debtEntryModal({ id = null, kind = 'money', type = 'charge' } = {}) {
  const c = id ? customer(id) : null;
  if (id && !c) return debtsModal();
  if (c && c.active === false && type === 'charge') return toast('Esta cuenta está desactivada: solo se le pueden recibir abonos', 'err');
  const b = c ? balanceOf(c.id) : null;
  const isPay = type === 'payment';
  let curKind = kind;
  const items = [...new Set([...BOTTLE_TYPES, ...S.debtMoves.filter((m) => m.kind === 'bottles' && m.item).map((m) => m.item)])];
  const owedItems = b ? bottlesOwed(b) : [];
  const title = isPay ? (kind === 'money' ? 'Abono' : 'Devolución de envases') : c ? (kind === 'money' ? 'Agregar deuda' : 'Prestar envases') : 'Anotar deuda o préstamo';
  openModal(`<h2>${title}${c ? ` · ${esc(c.name)}` : ''}</h2>
    ${c ? (isPay ? `<p class="muted">${kind === 'money' ? (b.money > 0.009 ? `Debe ${fmt(b.money)}` : 'No tiene deuda') : `Tiene ${esc(bottleText(b))}`}</p>` : '')
    : `<label>Nombre<input id="deName" list="deNames" placeholder="¿Quién?" autocomplete="off"><datalist id="deNames">${S.customers.filter((x) => isNoteAcct(x) && x.active !== false).map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist></label>
      <p class="muted"><small id="deHint">Si el nombre ya tiene cuenta, se suma a esa.</small></p>
      <div class="row gap" id="deKind"><button type="button" class="btn grow" data-k="money"><i class="ic ic-banknote"></i> Dinero</button><button type="button" class="btn grow" data-k="bottles"><i class="ic ic-bottle"></i> Envases</button></div>`}
    <div id="deMoney">
      <label>${isPay ? 'Monto del abono' : 'Monto que queda a deber'}<input id="deAmt" inputmode="decimal" placeholder="0.00" value="${isPay && b && b.money > 0.009 ? b.money.toFixed(2) : ''}"></label>
      ${isPay ? `<label>Cómo paga<select id="deMethod">${Object.entries(DEBT_PAY).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <p class="muted"><small id="deCashNote"></small></p>` : ''}
    </div>
    <div id="deBottles">
      ${isPay ? `<label>Envase<select id="deItem">${owedItems.map((e) => `<option value="${esc(e.label)}" data-max="${e.qty}">${esc(e.label)} (debe ${e.qty})</option>`).join('')}</select></label>`
    : `<label>Envase<input id="deItem" list="deItems" placeholder="Ej. Coca-Cola 2.5 L retornable" autocomplete="off"><datalist id="deItems">${items.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <div class="row gap wrap">${items.slice(0, 6).map((x) => `<button type="button" class="btn sm" data-item="${esc(x)}">${esc(x)}</button>`).join('')}</div>`}
      <label>Cantidad de envases<input id="deQty" inputmode="numeric" value="${isPay && owedItems[0] ? owedItems[0].qty : 1}"></label>
    </div>
    <label>Nota (opcional)<input id="deNote" placeholder="${isPay ? 'Ej. pagó su hijo' : 'Ej. se llevó 2 kilos de tortilla'}"></label>
    <div class="row gap end"><button class="btn ghost" id="deBack">Cancelar</button><button class="btn primary" id="deOk" data-enter>${isPay ? 'Registrar' : 'Anotar'} ${sc('Enter')}</button></div>`);
  const setKind = (k) => {
    curKind = k;
    $('#deMoney').classList.toggle('hidden', k !== 'money');
    $('#deBottles').classList.toggle('hidden', k !== 'bottles');
    $$('#deKind [data-k]').forEach((x) => x.classList.toggle('primary', x.dataset.k === k));
  };
  setKind(kind);
  $$('#deKind [data-k]').forEach((x) => x.addEventListener('click', () => setKind(x.dataset.k)));
  $$('[data-item]').forEach((x) => x.addEventListener('click', () => { $('#deItem').value = x.dataset.item; }));
  if (isPay && kind === 'bottles') $('#deItem').addEventListener('change', (e) => { $('#deQty').value = e.target.selectedOptions[0]?.dataset.max || 1; });
  $('#deName')?.addEventListener('input', (e) => {
    const a = findAccount(e.target.value);
    if (a && !isNoteAcct(a)) { $('#deHint').textContent = `${a.name} es cliente frecuente: sus deudas se manejan en Clientes.`; return; }
    $('#deHint').textContent = a ? `Se suma a la cuenta de ${a.name}${hasPending(a) ? ` (debe ${fmt(Math.max(0, balanceOf(a.id).money))}${bottleCount(balanceOf(a.id)) ? `, ${pcs(bottleCount(balanceOf(a.id)))}` : ''})` : ''}.` : 'Si el nombre ya tiene cuenta, se suma a esa.';
  });
  const cashNote = () => { const el = $('#deCashNote'); if (el) el.innerHTML = isNoteAcct(c) ? 'Solo queda anotado: no entra a la caja.' : $('#deMethod').value === 'cash' ? (S.session ? `El efectivo entra a la caja ${esc(S.session.folio)} y sale en su corte como abono.` : '<span class="low">La caja está cerrada: se pedirá abrirla para recibir el efectivo.</span>') : 'No toca la caja; solo queda registrado en la cuenta.'; };
  $('#deMethod')?.addEventListener('change', cashNote);
  cashNote();
  if (c && isPay && kind === 'money') $('#deAmt').select();
  $('#deBack').addEventListener('click', () => (c ? accountModal(c.id) : S.acctFrom === 'debts' ? debtsModal() : closeModal()));
  $('#deOk').addEventListener('click', async () => {
    const pairs = [];
    let acct = c;
    if (!acct) {
      const name = $('#deName').value.trim().replace(/\s+/g, ' ');
      if (!name) return toast('Escribe el nombre', 'err');
      acct = findAccount(name);
      if (acct && !isNoteAcct(acct)) return toast(`${acct.name} es cliente frecuente: sus deudas y abonos se manejan en Clientes`, 'err');
      if (acct && acct.active === false) return toast(`La cuenta de ${acct.name} está desactivada`, 'err');
      if (!acct) {
        acct = { id: uuid(), name, phone: '', notes: '', frequent: false, credit_limit: 0, active: true, user_name: userName(), device_id: S.device.id };
        pairs.push(['customers', acct]);
      }
    }
    const mv = { id: uuid(), customer_id: acct.id, kind: curKind, type, item: null, method: null, sale_id: null, ref: null, session_id: null, cash_move_id: null, note: $('#deNote').value.trim(), user_name: userName(), device_id: S.device.id };
    let msg;
    if (curKind === 'money') {
      const amount = r2(num($('#deAmt').value));
      if (amount <= 0) return toast('Escribe el monto', 'err');
      if (!await sensible([oddMoney(isPay ? 'Abono' : 'Deuda', amount, 2000)])) return;
      mv.amount = amount;
      if (!isPay) {
        mv.method = 'manual';
        if (!(await creditOk(acct, amount))) return;
        msg = `${acct.name}: se anotó una deuda de ${fmt(amount)}`;
      } else {
        const method = $('#deMethod').value;
        const owed = balanceOf(acct.id).money;
        if (amount > owed + 0.009 && !await ask(owed > 0.009 ? `El abono es mayor a lo que debe (${fmt(owed)}). La diferencia quedará como saldo a favor. ¿Registrarlo?` : 'Esta cuenta no tiene deuda: el abono quedará como saldo a favor. ¿Registrarlo?')) return;
        mv.method = method;
        if (method === 'cash' && !isNoteAcct(acct)) { // en Deudas y Envases el abono solo queda anotado
          if (!S.session) { toast('Abre la caja para recibir el efectivo del abono'); return openCashModal(() => debtEntryModal({ id: acct.id, kind, type })); }
          const cm = { id: uuid(), session_id: S.session.id, type: 'in', kind: 'debt', amount, reason: `Abono de ${acct.name}`, user_name: userName(), device_id: S.device.id };
          mv.session_id = S.session.id;
          mv.cash_move_id = cm.id;
          pairs.push(['cash_movements', cm]);
        }
        msg = `Abono de ${fmt(amount)} registrado`;
      }
    } else {
      const item = $('#deItem').value.trim().replace(/\s+/g, ' ');
      const qty = num($('#deQty').value);
      if (!item) return toast('Escribe qué envase es', 'err');
      if (qty <= 0 || !Number.isInteger(qty)) return toast('Escribe cuántos envases (número entero)', 'err');
      if (isPay) {
        const max = Number($('#deItem').selectedOptions[0]?.dataset.max) || 0;
        if (qty > max) return toast(`Solo debe ${max} de ese envase`, 'err');
      }
      if (!await sensible([qty > 50 && `${pcs(qty)} es una cantidad muy alta`, !Number.isInteger(qty) && `${qty} no es un número entero de envases`])) return;
      mv.item = item;
      mv.amount = qty;
      msg = isPay ? `${acct.name} devolvió ${pcs(qty)}` : `${acct.name}: se le prestaron ${pcs(qty)}`;
    }
    pairs.push(['debt_moves', mv]);
    await saveMany(pairs);
    toast(msg, 'ok', isPay ? { label: 'Imprimir', run: () => printHtml(debtReceiptHtml(acct, { ...mv, created_at: new Date().toISOString() })) } : undefined);
    accountModal(acct.id);
  });
}

// Alta y edición de cuentas. El administrador da de alta clientes frecuentes (con límite de crédito opcional);
// un cajero solo puede corregir el nombre, teléfono o notas de una deuda ocasional.
function customerModal(c, { fromTable = false } = {}) {
  const admin = isAdmin();
  if (!c && !admin) return toast('Solo el administrador da de alta clientes frecuentes', 'err');
  if (c && !canEditAccount(c)) return toast('Solo el administrador puede modificar a un cliente frecuente', 'err');
  const x = c || { frequent: true, active: true, credit_limit: 0 };
  const back = () => (c && !fromTable ? accountModal(c.id) : closeModal());
  openModal(`<h2>${c ? `Editar · ${esc(c.name)}` : 'Nuevo cliente frecuente'}</h2>
    <div class="form-grid">
      <label class="span2">Nombre<input id="cuName" value="${esc(x.name || '')}" autocomplete="off"></label>
      <label>Teléfono<input id="cuPhone" inputmode="tel" value="${esc(x.phone || '')}"></label>
      ${admin ? `<label>Límite de crédito<input id="cuLimit" inputmode="decimal" value="${Number(x.credit_limit) || ''}" placeholder="Vacío = sin límite"></label>` : ''}
      <label class="span2">Notas<input id="cuNotes" value="${esc(x.notes || '')}" placeholder="Ej. paga los viernes"></label>
      ${admin ? `<label class="check span2"><input type="checkbox" id="cuFreq" ${x.frequent ? 'checked' : ''}> Cliente frecuente <small class="muted">(se le puede fiar al cobrar con "A cuenta")</small></label>` : ''}
      ${admin && c ? `<label class="check span2"><input type="checkbox" id="cuActive" ${x.active !== false ? 'checked' : ''}> Activo <small class="muted">(si lo desactivas ya no se le puede fiar ni prestar; se le siguen recibiendo abonos)</small></label>` : ''}
    </div>
    <div class="row gap end wrap">${c && admin ? '<button class="btn danger ghost" id="cuDel">Borrar cuenta</button><span class="grow"></span>' : ''}<button class="btn ghost" id="cuCancel">Cancelar</button><button class="btn primary" id="cuOk">Guardar</button></div>`);
  $('#cuCancel').addEventListener('click', back);
  $('#cuDel')?.addEventListener('click', async () => {
    if (hasPending(c)) return toast('No se puede borrar: la cuenta tiene saldo o envases pendientes', 'err');
    if (!await ask(`¿Borrar la cuenta de ${c.name}? Su historial deja de mostrarse.`)) return;
    await saveMany([['customers', { ...c, deleted: true }]]);
    toast('Cuenta borrada', 'ok');
    if (S.acctFrom === 'debts') debtsModal(); else closeModal();
  });
  $('#cuOk').addEventListener('click', async () => {
    const name = $('#cuName').value.trim().replace(/\s+/g, ' ');
    if (!name) return toast('Escribe el nombre', 'err');
    let base = c;
    const dup = findAccount(name, c?.id);
    if (dup) {
      // Si ya había una cuenta ocasional con ese nombre, se convierte en cliente frecuente (conserva su historial)
      if (!c && !dup.frequent && await ask(`Ya hay una cuenta de deuda ocasional de ${dup.name}. ¿Convertirla en cliente frecuente? Conserva lo que debe y su historial.`)) base = dup;
      else return toast(`Ya existe una cuenta llamada ${dup.name}`, 'err');
    }
    const rec = {
      ...(base || { id: uuid(), user_name: userName(), device_id: S.device.id }),
      name, phone: $('#cuPhone').value.trim(), notes: $('#cuNotes').value.trim(),
      frequent: admin ? $('#cuFreq').checked : !!base?.frequent,
      credit_limit: admin ? Math.max(0, r2(num($('#cuLimit').value))) : Number(base?.credit_limit) || 0,
      active: admin && c ? $('#cuActive').checked : base?.active !== false,
    };
    await saveMany([['customers', rec]]);
    toast(c ? 'Cuenta actualizada' : `${name} ya es cliente frecuente`, 'ok');
    accountModal(rec.id);
  });
}

// Anular un movimiento capturado por error (solo administrador). Los que vienen de una venta se corrigen
// cancelando la venta o haciendo la devolución; un abono en efectivo solo mientras su caja siga abierta.
async function voidDebtMove(id) {
  if (!isAdmin()) return toast('Solo el administrador puede anular movimientos', 'err');
  const m = S.debtMoves.find((x) => x.id === id);
  if (!m) return;
  if (m.sale_id) return toast('Este movimiento viene de una venta: cancélala o haz la devolución desde Ventas', 'err');
  const pairs = [['debt_moves', { ...m, deleted: true }]];
  const note = isNoteAcct(customer(m.customer_id));
  if (m.cash_move_id && !note) {
    const cm = S.cashMoves.find((x) => x.id === m.cash_move_id);
    const sess = cm && S.cashSessions.find((x) => x.id === cm.session_id);
    if (cm && sess?.status !== 'open') return toast('Ese abono en efectivo ya está en un corte cerrado; no se puede anular. Para corregirlo, agrega la deuda de nuevo.', 'err');
    if (cm) pairs.push(['cash_movements', { ...cm, deleted: true }]);
  }
  const what = m.kind === 'bottles' ? pcs(m.amount) : fmt(m.amount);
  if (!await ask(`¿Anular este movimiento (${debtMoveLabel(m)[0]} de ${what})?${m.cash_move_id && !note ? '\n\nTambién se quita el ingreso de efectivo de la caja.' : note ? '\n\nSolo se quita de las notas; la caja no cambia.' : ''}`)) return;
  await saveMany(pairs);
  toast('Movimiento anulado', 'ok');
  accountModal(m.customer_id);
}


// ---------- HORARIOS ----------
// Calendario semanal de turnos (tabla work_shifts: un turno por fila). Cada turno tiene día, entrada, salida y una
// etiqueta libre (p. ej. "Turno mañana" o el nombre de alguien sin usuario); opcionalmente se liga a un usuario
// registrado (staff_id), que lo ve resaltado como suyo. Solo el administrador crea, cambia o quita turnos; los demás
// solo los ven (la nube también lo impide), salvo las horas de las etiquetas con permiso abierto (ver openLabels).
const schFrom = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
const schAdd = (s, n) => { const d = schFrom(s); d.setDate(d.getDate() + n); return ymd(d); };
const schMonday = (d = new Date()) => { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return ymd(x); };
const schDays = (w) => Array.from({ length: 7 }, (_, i) => schAdd(w, i));
const schDate = (s, o) => schFrom(s).toLocaleDateString('es-MX', o);
const schDayName = (s) => { const t = schDate(s, { weekday: 'long', day: 'numeric', month: 'short' }); return t.charAt(0).toUpperCase() + t.slice(1); };
const schWeekTitle = (w) => `${schDate(w, { day: 'numeric', month: 'short' })} – ${schDate(schAdd(w, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;
const schHm = (t) => String(t || '').replace(/^0(\d):/, '$1:');
const schMin = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const shiftMinutes = (sh) => Math.max(0, schMin(sh.end_time) - schMin(sh.start_time));
const hoursText = (min) => { const h = Math.floor(min / 60), m = min % 60; return m ? `${h} h ${m} min` : `${h} h`; };
const shiftTime = (sh) => `${schHm(sh.start_time)} – ${schHm(sh.end_time)}`;
const staffLabel = (x) => x?.name || x?.email || 'Sin nombre';
const schedStaff = () => S.staff.filter((x) => x.active !== false && !x.deleted).sort((a, b) => staffLabel(a).localeCompare(staffLabel(b), 'es'));
// Lo que se muestra del turno: la etiqueta y, si está ligado a un usuario, su nombre
const shiftTitle = (sh) => String(sh.label || '').trim() || sh.staff_name || 'Turno';
const shiftWho = (sh) => (sh.staff_id && String(sh.label || '').trim() && sh.staff_name && norm(sh.staff_name) !== norm(sh.label) ? sh.staff_name : '');
// Color de cada etiqueta: lo elige el administrador (app_settings 'shift_colors' = { colors: { etiqueta normalizada: '#rrggbb' } },
// compartido entre dispositivos); si no eligió, uno automático y estable a partir del texto.
const SHIFT_PALETTE = [['#dc2626', 'Rojo'], ['#ea580c', 'Naranja'], ['#ca8a04', 'Amarillo'], ['#16a34a', 'Verde'], ['#0d9488', 'Verde azulado'], ['#0284c7', 'Azul cielo'], ['#2563eb', 'Azul'], ['#7c3aed', 'Morado'], ['#db2777', 'Rosa'], ['#78716c', 'Café grisáceo'], ['#475569', 'Gris']];
const shiftKey = (sh) => norm(shiftTitle(sh)).trim();
const shiftColors = () => { const c = S.appSettings.get('shift_colors')?.value?.colors; return c && typeof c === 'object' ? c : {}; };
const autoColor = (key) => { let h = 0; for (const c of key) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 55% 45%)`; };
const keyColor = (key) => { const c = shiftColors()[key]; return /^#[0-9a-f]{6}$/i.test(c || '') ? c : autoColor(key); };
const shiftColor = (sh) => keyColor(shiftKey(sh));
// Guarda (o quita, con '') el color de una etiqueta: devuelve el par para saveMany, o null si no cambió
function shiftColorPair(key, color) {
  const prev = S.appSettings.get('shift_colors');
  const colors = { ...shiftColors() };
  if ((colors[key] || '') === (color || '')) return null;
  if (color) colors[key] = color; else delete colors[key];
  return ['app_settings', { ...(prev || {}), id: 'shift_colors', value: { colors }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }];
}
const paletteHtml = (sel) => `<div class="sched-colors" role="radiogroup" aria-label="Color">
  <button type="button" class="swatch auto ${sel ? '' : 'on'}" data-color="" title="Automático" aria-label="Automático" role="radio" aria-checked="${!sel}"></button>
  ${SHIFT_PALETTE.map(([c, n]) => `<button type="button" class="swatch ${sel === c ? 'on' : ''}" data-color="${c}" style="--c:${c}" title="${n}" aria-label="${n}" role="radio" aria-checked="${sel === c}"></button>`).join('')}</div>`;
// Marca el color elegido en una paleta y avisa con onPick(color)
function bindPalette(box, onPick) {
  $$('.swatch', box).forEach((b) => b.addEventListener('click', () => {
    $$('.swatch', box).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    onPick(b.dataset.color);
  }));
}
// Permiso temporal por etiqueta (app_settings 'shift_open' = { labels: { etiqueta normalizada: nombre } }): mientras el
// administrador lo tenga abierto, el cajero que tenga la sesión puede cambiar la entrada y la salida de esos turnos (nada
// más). El cambio lo hace la función pos_shift_hours, que revisa el permiso en la nube en ese momento, guarda qué había
// antes (hours_log) y avisa a los administradores.
const openLabels = () => { const l = S.appSettings.get('shift_open')?.value?.labels; return l && typeof l === 'object' ? l : {}; };
const isOpenLabel = (key) => Object.hasOwn(openLabels(), key);
const shiftIsOpen = (sh) => isOpenLabel(shiftKey(sh));
function shiftOpenPair(key, name, on) {
  if (on === isOpenLabel(key)) return null;
  const prev = S.appSettings.get('shift_open');
  const labels = { ...openLabels() };
  if (on) labels[key] = name; else delete labels[key];
  return ['app_settings', { ...(prev || {}), id: 'shift_open', value: { labels }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }];
}
async function closeShiftOpen(key, name) {
  if (!isAdmin()) return toast('Solo el administrador quita este permiso', 'err');
  const pair = shiftOpenPair(key, name, false);
  if (!pair) return;
  await saveMany([pair]);
  toast(`Permiso cerrado: el cajero ya no puede cambiar las horas de «${name}»`, 'ok');
}
const shiftLog = (sh) => (Array.isArray(sh.hours_log) ? sh.hours_log : []);
const shiftsOn = (day) => S.shifts.filter((x) => x.day === day).sort((a, b) => a.start_time.localeCompare(b.start_time) || shiftTitle(a).localeCompare(shiftTitle(b), 'es'));
const shiftById = (id) => S.shifts.find((x) => x.id === id) || null;
const shiftRec = (base, f) => ({ ...base, ...f, staff_name: f.staff_id ? staffLabel(S.staff.find((x) => x.id === f.staff_id)) : '', user_name: userName(), device_id: S.device.id });

function viewSchedule() {
  const week = S.schedWeek || (S.schedWeek = schMonday());
  const days = schDays(week);
  const today = ymd(new Date());
  const admin = isAdmin();
  const myId = me()?.id || '';
  const weekShifts = S.shifts.filter((x) => x.day >= days[0] && x.day <= days[6]);
  // Horas de la semana por persona o etiqueta
  const tot = new Map();
  for (const sh of weekShifts) {
    const k = sh.staff_id || `l:${norm(shiftTitle(sh))}`;
    const t = tot.get(k) || { name: sh.staff_id ? sh.staff_name || shiftTitle(sh) : shiftTitle(sh), mine: !!myId && sh.staff_id === myId, n: 0, min: 0 };
    t.n += 1; t.min += shiftMinutes(sh);
    tot.set(k, t);
  }
  const totals = [...tot.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  // Etiquetas de la semana con su color (el administrador toca una para cambiarle el color)
  const legend = [...new Map(weekShifts.map((sh) => [shiftKey(sh), shiftTitle(sh)])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'es'));
  const drag = admin && isDesktop();
  const canHours = (sh) => !admin && shiftIsOpen(sh);
  const supVisits = can('purchases') ? visitsBetween(days[0], days[6]) : null;
  const log = weekShifts.flatMap((sh) => shiftLog(sh).map((x) => ({ sh, ...x }))).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return `<div class="page">
    <div class="page-head"><h2>Horarios</h2>${admin || supVisits ? `<div class="row gap wrap">${supVisits ? '<button class="btn" data-action="visit-orders"><i class="ic ic-truck"></i> Pedidos por proveedor</button>' : ''}${admin ? '<button class="btn" data-action="sched-copy"><i class="ic ic-calendar"></i> Copiar semana anterior</button>' : ''}</div>` : ''}</div>
    <div class="sched-nav">
      <button class="btn icon" data-action="sched-week" data-d="-7" title="Semana anterior" aria-label="Semana anterior"><i class="ic ic-arrow-left"></i></button>
      <div class="grow center"><b>${schWeekTitle(week)}</b><br>${week === schMonday() ? '<small class="muted">Esta semana</small>' : '<button class="btn sm ghost" data-action="sched-week" data-d="0">Ir a esta semana</button>'}</div>
      <button class="btn icon" data-action="sched-week" data-d="7" title="Semana siguiente" aria-label="Semana siguiente"><i class="ic ic-arrow-left flip"></i></button>
    </div>
    ${admin ? `<p class="muted"><small>Toca <b>+ Agregar</b> para poner un turno, o un turno para cambiarlo o quitarlo.${drag ? ' <b>Arrastra</b> un turno a otro día para moverlo; con <b>Ctrl</b> presionada, se copia.' : ''} Los cajeros solo ven los horarios; para dejarles cambiar las horas de una etiqueta, toca la etiqueta aquí abajo.</small></p>` : ''}
    ${admin ? Object.entries(openLabels()).map(([k, name]) => `<div class="warn row gap wrap"><span class="grow"><i class="ic ic-edit"></i> El cajero puede cambiar las horas de <b>${esc(name)}</b>.</span><button class="btn sm" data-action="shift-close" data-key="${esc(k)}" data-name="${esc(name)}">Cerrar permiso</button></div>`).join('')
    : weekShifts.some(canHours) ? `<div class="warn"><i class="ic ic-edit"></i> Puedes cambiar la entrada y la salida de <b>${esc([...new Set(weekShifts.filter(canHours).map(shiftTitle))].join(', '))}</b>: toca el turno. Se le avisa al administrador.</div>` : ''}
    ${supVisits ? '<p class="muted"><small><i class="ic ic-truck"></i> <b>Proveedores:</b> con línea punteada van las visitas <b>probables</b>, calculadas con tus compras recibidas. Toca una para confirmarla o ver el pedido sugerido.</small></p>' : ''}
    ${legend.length ? `<div class="sched-legend">${legend.map(([k, name]) => (admin ? `<button class="sched-tag" data-action="shift-color" data-key="${esc(k)}" data-name="${esc(name)}" title="Color y permiso de «${esc(name)}»" style="--c:${keyColor(k)}">${esc(name)}${isOpenLabel(k) ? ' <i class="ic ic-edit"></i>' : ''}</button>` : `<span class="sched-tag" style="--c:${keyColor(k)}">${esc(name)}</span>`)).join('')}</div>` : ''}
    <div class="sched-grid">${days.map((d) => `<div class="sched-day ${d === today ? 'today' : ''} ${d < today ? 'past' : ''}" data-day="${d}">
        <div class="sched-dh"><b>${schDayName(d)}</b>${d === today ? ' <span class="badge sent">Hoy</span>' : ''}</div>
        ${shiftsOn(d).map((sh) => {
          const who = shiftWho(sh);
          const inner = `<span class="sched-who">${esc(shiftTitle(sh))}${who ? ` <small>· ${esc(who)}</small>` : ''}${canHours(sh) || shiftLog(sh).length ? ` <i class="ic ic-edit" title="${canHours(sh) ? 'Puedes cambiar las horas' : 'Un cajero cambió las horas'}"></i>` : ''}</span><span class="sched-time">${shiftTime(sh)}</span>`;
          const attrs = `class="sched-shift ${myId && sh.staff_id === myId ? 'mine' : ''}" style="--c:${shiftColor(sh)}"`;
          return admin ? `<div ${attrs} role="button" tabindex="0" data-action="shift-edit" data-id="${sh.id}" data-day="${d}"${drag ? ' draggable="true" title="Toca para cambiar · arrastra para mover (Ctrl: copiar)"' : ' title="Cambiar o quitar"'}>${inner}</div>` : canHours(sh) ? `<div ${attrs} role="button" tabindex="0" data-action="shift-hours" data-id="${sh.id}" title="Cambiar las horas">${inner}</div>` : `<div ${attrs}>${inner}</div>`;
        }).join('') || '<p class="muted sched-empty"><small>Sin horarios</small></p>'}
        ${supVisits ? supVisits.filter((v) => v.day === d).map(visitChip).join('') : ''}
        ${admin || supVisits ? `<div class="sched-adds">${admin ? `<button class="btn sm ghost sched-add" data-action="shift-edit" data-day="${d}">+ Agregar</button>` : ''}${supVisits ? `<button class="btn sm ghost sched-add" data-action="visit-new" data-day="${d}">+ Proveedor</button>` : ''}</div>` : ''}
      </div>`).join('')}</div>
    ${totals.length ? `<h3>Horas de la semana</h3>
    <div class="table-wrap"><table class="table compact"><thead><tr><th>Turno / persona</th><th class="r">Turnos</th><th class="r">Horas</th></tr></thead>
      <tbody>${totals.map((t) => `<tr class="${t.mine ? 'sched-me' : ''}"><td>${esc(t.name)}</td><td class="r">${t.n}</td><td class="r">${hoursText(t.min)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${log.length ? `<h3>Horas cambiadas por cajeros</h3>
    <div class="table-wrap"><table class="table compact"><thead><tr><th>Turno</th><th>Antes</th><th>Después</th><th>Quién y cuándo</th></tr></thead>
      <tbody>${log.map((x) => `<tr><td><b>${esc(shiftTitle(x.sh))}</b><br><small>${schDayName(x.sh.day)}</small></td><td>${esc(x.from)}</td><td><b>${esc(x.to)}</b></td><td><small>${esc(x.by || '')}<br>${dateTime(x.at)}</small></td></tr>`).join('')}</tbody></table></div>` : ''}
  </div>`;
}

// Agregar (sin id) o cambiar un turno. Solo el administrador.
function shiftModal(id, day) {
  if (!isAdmin()) return toast('Solo el administrador cambia los horarios', 'err');
  const cur = id ? shiftById(id) : null;
  if (id && !cur) return toast('Ese turno ya no existe', 'err');
  day = cur?.day || day;
  const week = schMonday(schFrom(day));
  const staff = schedStaff();
  // Atajos: combinaciones de etiqueta, persona y horas que ya se han usado (las más recientes primero)
  const seen = new Map();
  for (const sh of [...S.shifts].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))) {
    const k = `${norm(shiftTitle(sh))}|${sh.staff_id || ''}|${sh.start_time}|${sh.end_time}`;
    if (!seen.has(k)) seen.set(k, sh);
  }
  const recent = cur ? [] : [...seen.values()].slice(0, 6);
  const labels = [...new Set([...S.shifts.map((x) => String(x.label || '').trim()), ...staff.map(staffLabel)].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const others = schDays(week).filter((d) => d !== day);
  openModal(`<h2>${cur ? 'Cambiar turno' : 'Agregar turno'}</h2>
    <p class="muted">${schDayName(day)} · semana del ${schWeekTitle(week)}</p>
    ${recent.length ? `<p class="muted"><small>Usados antes:</small></p><div class="row gap wrap sched-recent">${recent.map((sh, i) => `<button type="button" class="chip" data-i="${i}">${esc(shiftTitle(sh))} · ${shiftTime(sh)}</button>`).join('')}</div>` : ''}
    <div class="form-grid">
      <label class="span2">Etiqueta <small class="muted">(p. ej. Turno mañana, o el nombre de quien lo cubre)</small><input id="shLabel" list="shLabels" value="${esc(cur?.label || '')}" autocomplete="off" maxlength="60"><datalist id="shLabels">${labels.map((l) => `<option value="${esc(l)}">`).join('')}</datalist></label>
      <div class="span2"><small class="muted">Color de la etiqueta <span id="shColorNote"></span></small>${paletteHtml('')}</div>
      <label>Entrada<input type="time" id="shStart" value="${esc(cur?.start_time || '')}" step="900"></label>
      <label>Salida<input type="time" id="shEnd" value="${esc(cur?.end_time || '')}" step="900"></label>
      <label class="span2">Usuario registrado <small class="muted">(opcional: así lo ve resaltado como suyo)</small><select id="shStaff"><option value="">— Ninguno —</option>${staff.map((s) => `<option value="${s.id}" ${cur?.staff_id === s.id ? 'selected' : ''}>${esc(staffLabel(s))}</option>`).join('')}${cur?.staff_id && !staff.some((s) => s.id === cur.staff_id) ? `<option value="${cur.staff_id}" selected>${esc(cur.staff_name || 'Usuario dado de baja')}</option>` : ''}</select></label>
    </div>
    ${cur ? '' : `<p class="muted"><small>Agregar el mismo turno también el:</small></p><div class="sched-also">${others.map((d) => `<label class="check"><input type="checkbox" class="shAlso" value="${d}"> ${schDayName(d)}</label>`).join('')}</div>`}
    <div class="row gap end">${cur ? '<button class="btn danger ghost" id="shDel">Quitar</button><span class="grow"></span>' : ''}<button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="shOk">Guardar</button></div>`);
  $$('.sched-recent .chip').forEach((b) => b.addEventListener('click', () => {
    const sh = recent[b.dataset.i];
    $('#shLabel').value = sh.label || ''; $('#shStart').value = sh.start_time; $('#shEnd').value = sh.end_time; $('#shStaff').value = sh.staff_id || '';
    $('#shLabel').dispatchEvent(new Event('input'));
  }));
  // Color: el de la etiqueta escrita (se aplica a todos sus turnos). Si se elige uno, se queda aunque cambie la etiqueta.
  const keyNow = () => norm($('#shLabel').value.trim() || ($('#shStaff').value ? $('#shStaff').selectedOptions[0].textContent : '')).trim();
  let picked; // undefined = no se ha tocado la paleta
  const showColor = () => {
    const k = keyNow();
    const sel = picked !== undefined ? picked : (shiftColors()[k] || '');
    $$('#modal .swatch').forEach((x) => { x.classList.toggle('on', x.dataset.color === sel); x.setAttribute('aria-checked', String(x.dataset.color === sel)); });
    $('#shColorNote').textContent = k ? '· se aplica a todos los turnos con esta etiqueta' : '';
  };
  bindPalette($('#modal .sched-colors'), (c) => { picked = c; showColor(); });
  $('#shLabel').addEventListener('input', showColor);
  showColor();
  // Al elegir un usuario sin etiqueta, la etiqueta toma su nombre
  $('#shStaff').addEventListener('change', (e) => { if (e.target.value && !$('#shLabel').value.trim()) $('#shLabel').value = e.target.selectedOptions[0].textContent; showColor(); });
  if (!cur && matchMedia('(pointer:fine)').matches) $('#shLabel').focus();
  $('#shOk').addEventListener('click', async () => {
    const f = { label: $('#shLabel').value.trim(), start_time: $('#shStart').value, end_time: $('#shEnd').value, staff_id: $('#shStaff').value || null };
    if (!f.label && !f.staff_id) return toast('Escribe una etiqueta o elige un usuario', 'err');
    if (!f.start_time || !f.end_time) return toast('Escribe la hora de entrada y la de salida', 'err');
    if (schMin(f.end_time) <= schMin(f.start_time)) return toast('La salida debe ser después de la entrada', 'err');
    const pairs = cur ? [['work_shifts', shiftRec(cur, f)]]
      : [day, ...$$('.shAlso:checked').map((c) => c.value)].map((d) => ['work_shifts', shiftRec({ id: uuid(), day: d }, f)]);
    const colorPair = picked !== undefined && keyNow() ? shiftColorPair(keyNow(), picked) : null;
    if (colorPair) pairs.push(colorPair);
    closeModal();
    await saveMany(pairs);
    toast(cur ? 'Turno cambiado' : pairs.length > 1 ? `Turno agregado en ${pairs.length} días` : 'Turno agregado', 'ok');
  });
  $('#shDel')?.addEventListener('click', async () => {
    if (!(await ask(`¿Quitar el turno «${shiftTitle(cur)}» del ${schDayName(day)}?`, { yes: 'Quitar' }))) return;
    closeModal();
    await saveMany([['work_shifts', { ...cur, deleted: true, user_name: userName(), device_id: S.device.id }]]);
    toast('Turno quitado', 'ok');
  });
}

// El cajero cambia la entrada y la salida de un turno con permiso abierto. Necesita internet: la nube decide si se puede.
function shiftHoursModal(id) {
  const sh = shiftById(id);
  if (!sh || !shiftIsOpen(sh)) return toast('El administrador ya cerró el permiso para cambiar este horario', 'err');
  openModal(`<h2>Cambiar horas de «${esc(shiftTitle(sh))}»</h2>
    <p class="muted">${schDayName(sh.day)} · ahora ${shiftTime(sh)}</p>
    <div class="form-grid"><label>Entrada<input type="time" id="hrStart" value="${esc(sh.start_time)}"></label><label>Salida<input type="time" id="hrEnd" value="${esc(sh.end_time)}"></label></div>
    <p class="muted"><small>Se le avisa al administrador de este cambio.</small></p>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="hrOk" data-enter>Guardar</button></div>`);
  $('#hrOk').addEventListener('click', once(async () => {
    const start = $('#hrStart').value, end = $('#hrEnd').value;
    if (!start || !end) return toast('Escribe la hora de entrada y la de salida', 'err');
    if (schMin(end) <= schMin(start)) return toast('La salida debe ser después de la entrada', 'err');
    if (start === sh.start_time && end === sh.end_time) return closeModal();
    try {
      blockInPreview();
      const row = await sync.rpc('pos_shift_hours', { p_id: sh.id, p_start: start, p_end: end });
      await db.mergeRemote('work_shifts', [row], new Set());
      closeModal();
      await refresh();
      toast('Horas cambiadas. Se le avisó al administrador.', 'ok');
    } catch (e) {
      if (!(e instanceof PreviewBlocked)) toast(e.net || /internet/i.test(e.message) ? 'Se necesita internet para cambiar el horario' : e.message, 'err');
      sync.syncNow(); // si el permiso se cerró, que la pantalla se ponga al día
    }
  }));
}

// Color de una etiqueta y permiso para que el cajero cambie sus horas (desde la leyenda de la semana)
function shiftColorModal(key, name) {
  if (!isAdmin()) return toast('Solo el administrador cambia los horarios', 'err');
  let picked = shiftColors()[key] || '';
  openModal(`<h2>Etiqueta «${esc(name)}»</h2>
    <p class="muted"><small>Color: se aplica a todos los turnos con esta etiqueta, en todas las semanas.</small></p>
    ${paletteHtml(picked)}
    <label class="check"><input type="checkbox" id="scOpen" ${isOpenLabel(key) ? 'checked' : ''}> Permitir que el cajero en turno cambie las horas de «${esc(name)}»</label>
    <p class="muted"><small>Solo la entrada y la salida de sus turnos, no los días ni las demás etiquetas. Te llega un aviso con cada cambio y el permiso sigue abierto hasta que lo cierres.</small></p>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="scOk">Guardar</button></div>`);
  bindPalette($('#modal .sched-colors'), (c) => { picked = c; });
  $('#scOk').addEventListener('click', async () => {
    const pairs = [shiftColorPair(key, picked), shiftOpenPair(key, name, $('#scOpen').checked)].filter(Boolean);
    closeModal();
    if (!pairs.length) return;
    await saveMany(pairs);
    toast('Guardado', 'ok');
  });
}

// Arrastrar y soltar (solo administrador en computadora): un turno a otro día lo mueve; con Ctrl (o Alt) presionada, lo copia
afterRender.schedule = (main) => {
  $$('.sched-shift[role="button"]', main).forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } }));
  const grid = $('.sched-grid', main);
  if (!grid || !isAdmin() || !isDesktop()) return;
  let dragId = '';
  const clear = () => $$('.dragging, .drop-on', grid).forEach((x) => x.classList.remove('dragging', 'drop-on'));
  grid.addEventListener('dragstart', (e) => {
    const el = e.target.closest?.('.sched-shift[draggable="true"]');
    if (!el) return;
    dragId = el.dataset.id;
    e.dataTransfer.setData('text/plain', dragId);
    e.dataTransfer.effectAllowed = 'copyMove';
    el.classList.add('dragging');
  });
  grid.addEventListener('dragend', () => { dragId = ''; clear(); });
  grid.addEventListener('dragover', (e) => {
    const day = e.target.closest?.('.sched-day');
    if (!dragId || !day) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.ctrlKey || e.altKey ? 'copy' : 'move';
    $$('.drop-on', grid).forEach((x) => { if (x !== day) x.classList.remove('drop-on'); });
    day.classList.add('drop-on');
  });
  grid.addEventListener('dragleave', (e) => { const day = e.target.closest?.('.sched-day'); if (day && !day.contains(e.relatedTarget)) day.classList.remove('drop-on'); });
  grid.addEventListener('drop', async (e) => {
    const dayEl = e.target.closest?.('.sched-day');
    const sh = dragId ? shiftById(dragId) : null;
    if (!dayEl || !sh) return;
    e.preventDefault();
    const copy = e.ctrlKey || e.altKey;
    const target = dayEl.dataset.day;
    dragId = ''; clear();
    if (target === sh.day && !copy) return;
    const rec = copy ? shiftRec({ id: uuid(), day: target }, { label: sh.label, start_time: sh.start_time, end_time: sh.end_time, staff_id: sh.staff_id || null })
      : { ...sh, day: target, user_name: userName(), device_id: S.device.id };
    await saveMany([['work_shifts', rec]]);
    toast(`«${shiftTitle(sh)}» ${copy ? 'copiado' : 'movido'} al ${schDayName(target).toLowerCase()}`, 'ok');
  });
};

// El administrador copia los turnos de la semana anterior a la que está viendo (reemplaza los de esta semana)
async function copyPrevWeek() {
  if (!isAdmin()) return toast('Solo el administrador cambia los horarios', 'err');
  const week = S.schedWeek || schMonday();
  const prevWeek = schAdd(week, -7);
  const inWeek = (w) => { const d = schDays(w); return S.shifts.filter((x) => x.day >= d[0] && x.day <= d[6]); };
  const src = inWeek(prevWeek);
  if (!src.length) return toast('La semana anterior no tiene horarios', 'err');
  const cur = inWeek(week);
  if (!(await ask(`¿Copiar los ${src.length} turno(s) de la semana del ${schWeekTitle(prevWeek)}?${cur.length ? ` Se quitan los ${cur.length} turno(s) que ya tiene esta semana.` : ''}`, { yes: 'Copiar' }))) return;
  await saveMany([
    ...cur.map((sh) => ['work_shifts', { ...sh, deleted: true, user_name: userName(), device_id: S.device.id }]),
    ...src.map((sh) => ['work_shifts', shiftRec({ id: uuid(), day: schAdd(sh.day, 7) }, { label: sh.label, start_time: sh.start_time, end_time: sh.end_time, staff_id: sh.staff_id || null })]),
  ]);
  toast(`Se copiaron ${src.length} turno(s)`, 'ok');
}

// ---------- VISITAS DE PROVEEDORES ----------
// En el calendario de Horarios, para quien tiene permiso de Compras. Se juntan tres cosas por proveedor y día: lo registrado
// a mano (tabla supplier_visits), las compras recibidas o esperadas ese día, y las visitas probables (js/visits.js).
const VISIT_STATUS = { planned: 'Va a venir', done: 'Vino', skipped: 'No vino' };
const localDay = (iso) => ymd(new Date(iso));
const supplierOf = (rec) => S.suppliers.find((s) => supMatches(rec, s)) || null;
// La tortilla llega todos los días y tiene su propio botón: no cuenta como visita
const visitOrders = () => S.pos.filter((o) => o.source !== 'tortilla' && o.status !== 'cancelled');
let visitIdx = { pos: null, visits: null, sup: null, day: '', map: null };
// supplier_id → { sup, pattern, orders, visits }
function visitIndex() {
  const today = ymd(new Date());
  if (visitIdx.pos === S.pos && visitIdx.visits === S.visits && visitIdx.sup === S.suppliers && visitIdx.day === today) return visitIdx.map;
  const map = new Map(S.suppliers.map((sup) => [sup.id, { sup, orders: [], visits: [] }]));
  for (const o of visitOrders()) { const s = supplierOf(o); if (s) map.get(s.id).orders.push(o); }
  for (const v of S.visits) map.get(v.supplier_id)?.visits.push(v);
  for (const x of map.values()) {
    const days = [...x.orders.filter((o) => o.status === 'received' && o.received_at).map((o) => localDay(o.received_at)), ...x.visits.filter((v) => v.status === 'done').map((v) => v.day)];
    x.pattern = x.sup.no_visits === true ? null : visitPattern(days, today);
  }
  visitIdx = { pos: S.pos, visits: S.visits, sup: S.suppliers, day: today, map };
  return map;
}
// Todo lo que hay de un proveedor entre dos días, un elemento por día: { sup, day, visit, received, expected, guess }
function supplierDays(x, from, to) {
  const today = ymd(new Date());
  const days = new Map();
  const at = (d) => { if (!days.has(d)) days.set(d, { sup: x.sup, day: d, visit: null, received: [], expected: [], guess: null }); return days.get(d); };
  const inside = (d) => d && d >= from && d <= to;
  for (const v of x.visits) if (inside(v.day)) { const e = at(v.day); if (!e.visit || String(v.updated_at) > String(e.visit.updated_at)) e.visit = v; }
  for (const o of x.orders) {
    if (o.status === 'received') { const d = o.received_at && localDay(o.received_at); if (inside(d)) at(d).received.push(o); }
    else if (inside(o.expected_date)) at(o.expected_date).expected.push(o);
  }
  // Una visita ya anotada cerca reemplaza a la probable (si viene cada quincena, no se espera otra a los dos días)
  const near = x.pattern?.mode === 'gap' ? Math.floor(x.pattern.gap / 3) : 0;
  const known = [...x.visits.map((v) => v.day), ...x.orders.map((o) => (o.status === 'received' ? o.received_at && localDay(o.received_at) : o.expected_date)).filter(Boolean)];
  for (const g of forecast(x.pattern, today, to < addDays(today, 60) ? to : addDays(today, 60))) {
    if (inside(g.day) && !known.some((d) => Math.abs(daysBetween(d, g.day)) <= near)) at(g.day).guess = g;
  }
  return [...days.values()];
}
const visitsBetween = (from, to) => [...visitIndex().values()].flatMap((x) => supplierDays(x, from, to))
  .sort((a, b) => a.day.localeCompare(b.day) || String(a.visit?.visit_time || '99').localeCompare(String(b.visit?.visit_time || '99')) || a.sup.name.localeCompare(b.sup.name, 'es'));
const willCome = (e) => (e.visit ? e.visit.status === 'planned' : !e.received.length && (e.expected.length > 0 || !!e.guess));
// Próximas visitas (registradas, esperadas o probables) desde un día
const nextVisits = (supId, from) => { const x = visitIndex().get(supId); return x ? supplierDays(x, from, addDays(from, 60)).filter(willCome).sort((a, b) => a.day.localeCompare(b.day)) : []; };
function visitState(e) {
  const today = ymd(new Date());
  if (e.received.length || e.visit?.status === 'done') return { cls: 'done', text: `Vino${e.received.length ? ` · ${e.received.map((o) => o.folio).join(', ')}` : ''}` };
  if (e.visit?.status === 'skipped') return { cls: 'skipped', text: e.day < today ? 'No vino' : 'No viene' };
  if (e.visit || e.expected.length) return e.day < today ? { cls: 'ask', text: '¿Vino?' } : { cls: '', text: e.expected.length ? `Pedido ${e.expected.map((o) => o.folio).join(', ')}` : 'Va a venir' };
  return { cls: 'guess', text: e.guess.sure ? 'Probable' : 'Posible' };
}
function visitChip(e) {
  const st = visitState(e);
  return `<button type="button" class="sup-visit ${st.cls}" data-action="visit-open" data-day="${e.day}" data-sup="${e.sup.id}"${e.guess ? ` title="${esc(e.guess.why)}"` : ''}><b><i class="ic ic-truck"></i> ${esc(e.sup.name)}</b><small>${e.visit?.visit_time ? `${schHm(e.visit.visit_time)} · ` : ''}${esc(st.text)}</small></button>`;
}
const visitRec = (base, f) => ({ ...base, ...f, user_name: userName(), device_id: S.device.id });

// Registrar, confirmar o cambiar la visita de un proveedor
function visitModal({ day, supId = '' }) {
  if (!S.suppliers.length) return openModal('<h2>Visita de proveedor</h2><p>Primero da de alta a tus proveedores en <b>Compras y Gastos → Proveedores</b>.</p><div class="row end"><button class="btn primary" data-action="close">Entendido</button></div>');
  const x = supId ? visitIndex().get(supId) : null;
  if (supId && !x) return toast('Ese proveedor ya no existe', 'err');
  const e = x ? supplierDays(x, day, day)[0] || { sup: x.sup, day, visit: null, received: [], expected: [], guess: null } : null;
  const cur = e?.visit || null;
  const today = ymd(new Date());
  const status = cur?.status || (day < today || e?.received.length ? 'done' : 'planned');
  const orders = e ? [...e.received, ...e.expected] : [];
  openModal(`<h2><i class="ic ic-truck"></i> ${e ? esc(e.sup.name) : 'Registrar visita de proveedor'}</h2>
    <p class="muted">${schDayName(day)}</p>
    ${e?.guess ? `<div class="info"><i class="ic ic-calendar"></i> <span><b>Visita ${e.guess.sure ? 'probable' : 'posible'}.</b> ${esc(e.guess.why)}. Guárdala para confirmarla, o marca <i>${VISIT_STATUS.skipped}</i> si no vendrá.</span></div>` : ''}
    ${orders.map((o) => `<div class="row gap wrap"><span class="grow">Orden <b>${esc(o.folio)}</b> <span class="badge ${o.status}">${PO_STATUS[o.status]}</span></span><button type="button" class="btn sm" data-action="po-open" data-id="${o.id}">Ver orden</button></div>`).join('')}
    <div class="form-grid">
      ${e ? '' : `<label class="span2">Proveedor<select id="viSup"><option value="">— Elige proveedor —</option>${S.suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>`}
      <label>Día<input type="date" id="viDay" value="${esc(day)}"></label>
      <label>Hora <small class="muted">(opcional)</small><input type="time" id="viTime" value="${esc(cur?.visit_time || '')}"></label>
      <label class="span2">¿Qué pasó?<select id="viStatus">${Object.entries(VISIT_STATUS).map(([k, l]) => `<option value="${k}" ${k === status ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="span2">Notas<input id="viNotes" value="${esc(cur?.notes || '')}" maxlength="200" autocomplete="off"></label>
    </div>
    <div class="row gap end wrap">${cur ? '<button class="btn danger ghost" id="viDel">Quitar</button>' : ''}${e?.guess ? '<button class="btn ghost" id="viMute">No predecir sus visitas</button>' : ''}<span class="grow"></span>
      ${e ? '<button class="btn" id="viOrder"><i class="ic ic-box"></i> Pedido sugerido</button>' : ''}<button class="btn primary" id="viOk">Guardar visita</button></div>`);
  $('#viOrder')?.addEventListener('click', () => supplierOrderModal(e.sup.id, day));
  $('#viMute')?.addEventListener('click', async () => {
    if (!(await ask(`¿Dejar de predecir las visitas de ${e.sup.name}? Puedes volver a activarlo en Proveedores → Editar.`, { yes: 'No predecir' }))) return;
    closeModal();
    await saveMany([['suppliers', { ...e.sup, no_visits: true }]]);
    toast(`Ya no se predicen las visitas de ${e.sup.name}`, 'ok');
  });
  $('#viDel')?.addEventListener('click', async () => {
    if (!(await ask(`¿Quitar la visita registrada de ${e.sup.name}?`, { yes: 'Quitar' }))) return;
    closeModal();
    await saveMany([['supplier_visits', visitRec(cur, { deleted: true })]]);
    toast('Visita quitada', 'ok');
  });
  $('#viOk').addEventListener('click', async () => {
    const sup = e?.sup || S.suppliers.find((s) => s.id === $('#viSup').value);
    const to = $('#viDay').value;
    if (!sup) return toast('Elige el proveedor', 'err');
    if (!to) return toast('Elige el día', 'err');
    const st = $('#viStatus').value;
    if (st === 'done' && to > today) return toast('Ese día todavía no llega: elige «Va a venir»', 'err');
    const f = { supplier_id: sup.id, supplier_name: sup.name, day: to, visit_time: $('#viTime').value, status: st, notes: $('#viNotes').value.trim() };
    // Una sola visita por proveedor y día: si ya hay una registrada en ese día, se cambia esa
    const same = S.visits.find((v) => v.supplier_id === sup.id && v.day === to && v.id !== cur?.id);
    const pairs = [['supplier_visits', visitRec(cur || same || { id: uuid() }, f)]];
    if (cur && same) pairs.push(['supplier_visits', visitRec(same, { deleted: true })]);
    // Al pasar una visita probable a otro día, la de este día deja de esperarse
    if (e?.guess && to !== day) pairs.push(['supplier_visits', visitRec({ id: uuid() }, { supplier_id: sup.id, supplier_name: sup.name, day, visit_time: '', status: 'skipped', notes: `Cambió al ${schDayName(to).toLowerCase()}` })]);
    closeModal();
    await saveMany(pairs);
    toast('Visita guardada', 'ok');
  });
}

// Productos que se le compran a un proveedor (órdenes recibidas de los últimos 6 meses), con lo que conviene pedirle
function supplierOrderLines(supId, day, cover) {
  const today = ymd(new Date());
  const from = addDays(today, -180);
  const mine = visitIndex().get(supId)?.orders || [];
  const bought = new Map(); // product_id → cantidades compradas, de la más reciente a la más vieja
  for (const o of mine.filter((o) => o.status === 'received' && o.received_at && localDay(o.received_at) >= from).sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)))) {
    for (const i of o.items || []) {
      if (!i.product_id || isIgnoredLine(i) || !(num(i.qty) > 0)) continue;
      if (!bought.has(i.product_id)) bought.set(i.product_id, []);
      bought.get(i.product_id).push(num(i.qty));
    }
  }
  // Lo que ya viene en camino: órdenes de cualquier proveedor sin recibir de las últimas 3 semanas
  const coming = new Map();
  for (const o of visitOrders()) if (o.status !== 'received' && localDay(o.created_at) >= addDays(today, -21)) for (const i of o.items || []) if (i.product_id) coming.set(i.product_id, r2((coming.get(i.product_id) || 0) + num(i.qty)));
  const prods = [...bought.keys()].map(product).filter((p) => p && p.active !== false);
  const sales = dailySales(prods.map((p) => p.id), S.movements, stockOf, today, localDay);
  const wait = Math.max(0, daysBetween(today, day));
  return prods.map((p) => {
    const s = sales.get(p.id);
    const tracked = S.tracked.has(p.id);
    const last = productSupplierCosts(p.id)[0];
    // Si lo último se compró con otro proveedor que también viene, no se marca (se le pediría dos veces); si fue en una tienda, sí
    const other = last && last.supplier_id && last.supplier_id !== supId ? last.supplier_name : '';
    const pack = isBulk(p) ? 1 : packSize(bought.get(p.id));
    const on = coming.get(p.id) || 0;
    const qty = suggestQty({ stock: tracked ? stockOf(p.id) : 0, min: tracked ? p.min_stock : 0, rate: s.rate, wait, cover, coming: on, pack, bulk: isBulk(p) });
    return { p, s, tracked, other, pack, coming: on, qty, on: qty > 0 && tracked && !(other && visitIndex().get(last.supplier_id)?.pattern) };
  }).sort((a, b) => Number(b.on) - Number(a.on) || Number(b.qty > 0) - Number(a.qty > 0) || b.s.rate - a.s.rate || byName(a.p, b.p));
}
function supplierOrderModal(supId, day) {
  const x = visitIndex().get(supId);
  if (!x) return toast('Ese proveedor ya no existe', 'err');
  const today = ymd(new Date());
  const next = nextVisits(supId, today);
  day = day && day >= today ? day : next[0]?.day || today;
  const after = next.find((v) => v.day > day);
  let cover = after ? daysBetween(day, after.day) : x.pattern?.mode === 'gap' ? x.pattern.gap : 7;
  let known = !!after || x.pattern?.mode === 'gap';
  let all = false;
  let list = supplierOrderLines(supId, day, cover);
  const costOf = (l) => (isAdmin() && lastSupplierCost(l.p.id, supId)?.cost) || l.p.cost || 0;
  // Al redibujar, el campo que tenía el cursor puede volver a avisar que cambió: se atiende una sola vez
  let busy = false;
  const recalc = () => { if (busy) return; busy = true; try { list = supplierOrderLines(supId, day, cover); draw(); } finally { busy = false; } };
  const summary = () => { const c = list.filter((l) => l.on && l.qty > 0); return `${c.length} producto(s)${can('see_costs') ? ` · aprox. <b>${fmt(c.reduce((t, l) => t + l.qty * costOf(l), 0))}</b>` : ''}`; };
  const draw = () => {
    const shown = list.map((l, i) => ({ l, i })).filter(({ l }) => all || l.qty > 0);
    const rest = list.length - list.filter((l) => l.qty > 0).length;
    openModal(`<h2><i class="ic ic-truck"></i> Pedido sugerido · ${esc(x.sup.name)}</h2>
      <div class="sup-params"><label>Día en que llega<input type="date" id="soDay" min="${today}" value="${esc(day)}"></label>
        <label>Que alcance para (días)<input id="soCover" class="num" inputmode="numeric" value="${cover}"></label></div>
      <p class="muted"><small>${known ? 'Los días van de esa visita a la siguiente.' : 'Aún no se sabe cada cuánto viene: se usan 7 días; cámbialo si hace falta.'} Se calcula con lo vendido en las últimas 4 semanas (sin contar los días agotado), lo que hay, lo que ya está pedido y 3 días de colchón. Si siempre compras por paquete, se redondea al paquete.</small></p>
      ${list.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th></th><th>Producto</th><th class="r">Exist.</th><th class="r">Vende al día</th><th class="r">Pedir</th>${can('see_costs') ? '<th class="r">Costo</th>' : ''}</tr></thead>
        <tbody>${shown.map(({ l, i }) => { const st = stockOf(l.p.id); return `<tr class="${l.on ? '' : 'inactive'}">
          <td><input type="checkbox" class="soOn" data-i="${i}" aria-label="Pedir ${esc(l.p.name)}" ${l.on ? 'checked' : ''}></td>
          <td>${esc(l.p.name)}${[l.other ? `última compra con ${esc(l.other)}` : '', l.tracked ? '' : 'sin control de existencia: solo por ventas', l.tracked && st < 0 ? '<span class="neg">existencia negativa: cuéntalo antes de pedir</span>' : '', l.coming ? `ya pedido: ${l.coming}` : '', l.pack > 1 ? `paquete de ${l.pack}` : '', l.s.out ? `agotado ${l.s.out} día(s)` : ''].filter(Boolean).map((t) => `<br><small class="muted">${t}</small>`).join('')}</td>
          <td class="r ${l.tracked && isLow(l.p) ? 'low' : ''}">${l.tracked ? st : '—'}</td><td class="r">${r2(l.s.rate)}</td>
          <td class="r"><input class="soQty num" data-i="${i}" aria-label="Cantidad de ${esc(l.p.name)}" value="${l.qty}" inputmode="decimal"></td>
          ${can('see_costs') ? `<td class="r">${fmt(costOf(l))}</td>` : ''}</tr>`; }).join('') || `<tr><td colspan="6" class="muted">Con lo que hay alcanza: no hace falta pedir nada.</td></tr>`}</tbody></table></div>
        ${rest ? `<p><button type="button" class="btn sm ghost" id="soAll">${all ? 'Ocultar los que no hacen falta' : `Ver también ${rest} que no hacen falta`}</button></p>` : ''}`
    : '<p class="muted">Todavía no hay compras recibidas de este proveedor con productos del catálogo. Cuando recibas la primera, aquí saldrá su pedido sugerido.</p>'}
      <div class="row gap end wrap"><span class="grow" id="soSum">${summary()}</span><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="soGo" ${list.length ? '' : 'disabled'}>Crear orden</button></div>`, { wide: true });
    $('#soDay').addEventListener('change', (ev) => { if (ev.target.value && ev.target.value >= today) { day = ev.target.value; const a = nextVisits(supId, today).find((v) => v.day > day); if (a) { cover = daysBetween(day, a.day); known = true; } } recalc(); });
    $('#soCover').addEventListener('change', (ev) => { cover = Math.min(90, Math.max(1, Math.round(num(ev.target.value)) || 7)); recalc(); });
    $('#soAll')?.addEventListener('click', () => { all = !all; draw(); });
    $$('.soOn').forEach((el) => el.addEventListener('change', () => { list[el.dataset.i].on = el.checked; el.closest('tr').classList.toggle('inactive', !el.checked); $('#soSum').innerHTML = summary(); }));
    $$('.soQty').forEach((el) => el.addEventListener('input', () => {
      const l = list[el.dataset.i]; l.qty = num(el.value); l.on = l.qty > 0;
      const row = el.closest('tr'); row.classList.toggle('inactive', !l.on); $('.soOn', row).checked = l.on; $('#soSum').innerHTML = summary();
    }));
    $('#soGo').addEventListener('click', () => {
      const items = list.filter((l) => l.on && l.qty > 0).map((l) => ({ product_id: l.p.id, name: l.p.name, qty: l.qty, cost: costOf(l) }));
      if (!items.length) return toast('Elige al menos un producto con cantidad', 'err');
      poModal({ id: uuid(), folio: '', supplier_id: supId, supplier_name: x.sup.name, status: 'draft', source: 'manual', expected_date: day, notes: 'Pedido sugerido por ventas e inventario', total: 0, items });
    });
  };
  draw();
}
// Lista de proveedores con su próxima visita, para armar el pedido de cualquiera
function supplierOrdersModal() {
  const today = ymd(new Date());
  const rows = [...visitIndex().values()].filter((x) => x.orders.some((o) => o.status === 'received'))
    .map((x) => ({ sup: x.sup, next: nextVisits(x.sup.id, today)[0] || null }))
    .sort((a, b) => String(a.next?.day || '9').localeCompare(String(b.next?.day || '9')) || byName(a.sup, b.sup));
  const loose = S.pos.filter((o) => o.source !== 'tortilla' && o.status === 'received' && !supplierOf(o)).length;
  openModal(`<h2><i class="ic ic-truck"></i> Pedidos por proveedor</h2>
    <p class="muted">Elige un proveedor para ver qué conviene pedirle según tus ventas y tu inventario.</p>
    <div class="list">${rows.map((r) => `<div class="list-row"><div><b>${esc(r.sup.name)}</b><br><small class="muted">${r.next ? `${schDayName(r.next.day)} · ${esc(visitState(r.next).text)}` : 'Sin próxima visita'}</small></div><button class="btn sm" data-so="${r.sup.id}">Ver pedido</button></div>`).join('') || '<p class="muted">Aún no hay compras recibidas con proveedor.</p>'}</div>
    ${loose ? `<p class="muted"><small>${loose} compra(s) recibida(s) no tienen proveedor y no cuentan para las predicciones. <button type="button" class="btn sm" data-action="po-nosup">Ponerles proveedor</button></small></p>` : ''}
    <div class="row end"><button class="btn ghost" data-action="close">Cerrar</button></div>`);
  $$('[data-so]').forEach((b) => b.addEventListener('click', () => supplierOrderModal(b.dataset.so, '')));
}

// ---------- CLIENTES ----------
// Los clientes frecuentes (a quienes se les fía) los da de alta el administrador; cualquier cajero ve sus cuentas
// y les recibe abonos. Aquí también se ven las cuentas de deudas ocasionales.
// Tabla de Clientes. Al escribir en la búsqueda solo se cambia la tabla (redibujar todo cerraba el teclado del celular).
function custListHtml() {
  const admin = isAdmin();
  const q = norm(S.custSearch).trim();
  const f = S.custFilter;
  const last = new Map();
  for (const m of S.debtMoves) if (!last.has(m.customer_id)) last.set(m.customer_id, m.created_at);
  const list = S.customers.filter((c) => (f === 'all' || (f === 'frequent' ? c.frequent : !c.frequent))
    && (!q || norm(`${c.name} ${c.phone || ''} ${c.notes || ''}`).includes(q)));
  return `<div class="table-wrap"><table class="table">
      <thead><tr><th>Cliente</th><th>Teléfono</th><th class="r">Debe</th><th>Envases</th><th class="r">Límite</th><th>Último movimiento</th><th></th></tr></thead>
      <tbody>${list.map((c) => { const b = balanceOf(c.id); const lim = Number(c.credit_limit) || 0; return `<tr class="${c.active === false ? 'inactive' : ''}">
        <td><b>${esc(c.name)}</b> ${c.frequent ? '<span class="badge sent">Frecuente</span>' : '<span class="badge">Ocasional</span>'}${c.active === false ? ' <span class="badge cancelled">Inactivo</span>' : ''}${c.notes ? `<br><small class="muted">${esc(c.notes)}</small>` : ''}</td>
        <td><small>${esc(c.phone || '')}</small></td>
        <td class="r">${b.money > 0.009 ? `<b class="neg">${fmt(b.money)}</b>` : b.money < -0.009 ? `<small class="pos">A favor ${fmt(-b.money)}</small>` : '<small class="muted">—</small>'}</td>
        <td><small>${esc(bottleText(b)) || '<span class="muted">—</span>'}</small></td>
        <td class="r"><small>${c.frequent ? (lim ? fmt(lim) : 'Sin límite') : ''}</small></td>
        <td><small>${last.has(c.id) ? dateTime(last.get(c.id)) : '<span class="muted">Sin movimientos</span>'}</small></td>
        <td class="r nowrap"><button class="btn sm" data-action="acct-open" data-from="view" data-id="${c.id}">Ver cuenta</button>${canEditAccount(c) ? ` <button class="btn sm ghost" data-action="customer-edit" data-from="table" data-id="${c.id}">Editar</button>` : ''}</td></tr>`; }).join('')
      || `<tr><td colspan="7" class="muted">${q ? 'Sin resultados.' : f === 'frequent' ? `Aún no hay clientes frecuentes.${admin ? ' Dalos de alta con <b>Nuevo cliente frecuente</b>.' : ' Los da de alta el administrador.'}` : 'No hay cuentas.'}</td></tr>`}</tbody>
    </table></div>`;
}
function updateCustomerList() { const box = $('#cuList'); if (box) box.innerHTML = custListHtml(); else render(); }
function viewCustomers() {
  const admin = isAdmin();
  const f = S.custFilter;
  const owed = (arr) => r2(arr.reduce((t, c) => t + Math.max(0, balanceOf(c.id).money), 0));
  const freq = S.customers.filter((c) => c.frequent);
  const occ = S.customers.filter((c) => !c.frequent && hasPending(c));
  const filters = [['frequent', 'Clientes frecuentes'], ['occasional', 'Deudas ocasionales'], ['all', 'Todas las cuentas']];
  return `<div class="page">
    <div class="page-head"><h2>Clientes</h2>
      <div class="row gap wrap"><button class="btn" data-action="debts"><i class="ic ic-notebook debt-ink"></i> Deudas y envases</button>
      ${admin ? '<button class="btn primary" data-action="customer-new"><i class="ic ic-plus-circle"></i> Nuevo cliente frecuente</button>' : ''}</div></div>
    <div class="stats">
      <div class="stat"><span>Clientes frecuentes</span><b>${freq.filter((c) => c.active !== false).length}</b></div>
      <div class="stat"><span>Con deuda</span><b>${freq.filter((c) => balanceOf(c.id).money > 0.009).length}</b></div>
      <div class="stat"><span>Deben (frecuentes)</span><b class="${owed(freq) ? 'neg' : ''}">${fmt(owed(freq))}</b></div>
      <div class="stat"><span>Deudas ocasionales</span><b class="${owed(occ) ? 'neg' : ''}">${fmt(owed(occ))}</b><small class="muted">${occ.length} persona(s)</small></div>
    </div>
    <div class="cust-filters">
      <input id="cuSearch" type="search" placeholder="Buscar por nombre, teléfono o nota…" value="${esc(S.custSearch)}" autocomplete="off">
      <select id="cuFilter">${filters.map(([v, l]) => `<option value="${v}" ${f === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    </div>
    <div id="cuList">${custListHtml()}</div>
    <p class="muted"><small>${admin ? 'A un cliente frecuente se le puede fiar al cobrar con <b>A cuenta (fiado)</b>. Para convertir una deuda ocasional en cliente frecuente, ábrela con <b>Editar</b> y marca <i>Cliente frecuente</i>.' : 'Los clientes frecuentes los da de alta el administrador. Puedes ver sus cuentas, fiarles al cobrar con <b>A cuenta (fiado)</b> y recibir abonos.'}</small></p>
  </div>`;
}
afterRender.customers = (main) => {
  const inp = $('#cuSearch', main);
  inp.addEventListener('input', () => { S.custSearch = inp.value; updateCustomerList(); });
  $('#cuFilter', main).addEventListener('change', (e) => { S.custFilter = e.target.value; updateCustomerList(); });
};

// Venta a granel: por peso (kg), por importe ($) o leyendo la báscula
function bulkModal(p) {
  if (!p) return;
  const price = Number(p.price) || 0;
  const scfg = scaleCfg();
  openModal(`<h2>${esc(p.name)}</h2>
    <p class="muted">${fmt(price)} por kilo${S.tracked.has(p.id) ? ` · existencia ${kgFmt(stockOf(p.id))}` : ''}</p>
    ${scfg.enabled ? `<div class="scale-box"><div><small class="muted">Báscula</small><div class="scale-w" id="bkScale">—</div></div>
      <div class="row gap wrap"><button class="btn" id="bkUseScale">Usar peso</button><button class="btn ghost sm" id="bkConnect">Conectar</button></div></div>` : ''}
    <div class="form-grid">
      <label>Peso (kg)<input id="bkKg" inputmode="decimal" placeholder="0.000"></label>
      <label>o importe ($)<input id="bkAmt" inputmode="decimal" placeholder="0.00"></label>
    </div>
    <div class="row gap wrap">${[0.25, 0.5, 1, 2].map((k) => `<button class="btn sm" data-kg="${k}">${k === 0.25 ? '¼' : k === 0.5 ? '½' : k} kg</button>`).join('')}
      ${[10, 20, 50, 100].map((a) => `<button class="btn sm ghost" data-amt="${a}">${fmt(a).replace('.00', '')}</button>`).join('')}</div>
    <p class="change">Importe: <b id="bkTotal">${fmt(0)}</b></p>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar ${sc('Esc')}</button><button class="btn primary" id="bkOk" data-enter>Agregar a la venta ${sc('Enter')}</button></div>`);
  const kgIn = $('#bkKg');
  const amtIn = $('#bkAmt');
  const setKg = (kg, from = 'kg') => {
    kg = Math.max(0, Math.round(kg * 1000) / 1000);
    if (from !== 'kg') kgIn.value = kg ? kg.toFixed(3) : '';
    if (from !== 'amt') amtIn.value = kg ? (kg * price).toFixed(2) : '';
    $('#bkTotal').textContent = fmt(kg * price);
  };
  kgIn.addEventListener('input', () => setKg(num(kgIn.value), 'kg'));
  amtIn.addEventListener('input', () => { const a = num(amtIn.value); $('#bkTotal').textContent = fmt(a); kgIn.value = price ? (a / price).toFixed(3) : ''; });
  $$('[data-kg]').forEach((b) => b.addEventListener('click', () => setKg(Number(b.dataset.kg), 'btn')));
  $$('[data-amt]').forEach((b) => b.addEventListener('click', () => { amtIn.value = b.dataset.amt; amtIn.dispatchEvent(new Event('input')); }));
  // Báscula: muestra el peso en vivo mientras la ventana está abierta
  let stop = null;
  if (scfg.enabled) {
    const show = (w) => { const el = $('#bkScale'); if (el) el.textContent = w == null ? '—' : kgFmt(w); };
    const start = async (ask) => {
      try { await scaleConnect(ask); stop = scaleWatch((w) => show(w)); } catch (e) { $('#bkScale').textContent = 'Sin conectar'; if (ask) toast(e.message, 'err'); }
    };
    $('#bkConnect').addEventListener('click', () => start(true));
    $('#bkUseScale').addEventListener('click', () => { const w = scale.last?.kg; if (!w || w <= 0) return toast('La báscula no marca peso', 'err'); setKg(w, 'btn'); });
    start(false);
    modalClose = () => stop?.();
  }
  kgIn.focus();
  $('#bkOk').addEventListener('click', () => {
    const kg = Math.round(num(kgIn.value) * 1000) / 1000;
    if (kg <= 0) return toast('Escribe el peso o el importe', 'err');
    S.cart.push({ product_id: p.id, name: p.name, price, qty: kg, unit: 'kg' });
    stop?.();
    closeModal();
    if (navigator.vibrate) navigator.vibrate(15);
    toast(`${kgFmt(kg)} de ${p.name} · ${fmt(kg * price)}`, 'ok');
    render();
  });
}

// ---------- báscula (Web Serial: Chrome/Edge con báscula USB o serial) ----------
// Configuración por dispositivo. La mayoría de las básculas comerciales mandan el peso como texto
// ("  1.235 kg") ya sea continuamente o cuando se les envía un comando (por ejemplo "P").
const SCALE_PRESETS = {
  continuous: { label: 'Manda el peso continuamente', mode: 'continuous', command: '' },
  torrey: { label: 'Torrey / Rhino / similares (piden el peso con "P")', mode: 'request', command: 'P' },
  custom: { label: 'Personalizada', mode: 'request', command: 'P' },
};
const scaleCfg = () => ({ enabled: false, preset: 'continuous', mode: 'continuous', command: '', baud: 9600, parity: 'none', ...(S.settings.scale || {}) });
const scale = { port: null, last: null, listeners: new Set(), buf: '', poll: null };
const serialSupported = () => 'serial' in navigator;
function parseWeight(line) {
  const m = String(line).replace(',', '.').match(/(-?\d+(?:\.\d+)?)\s*(kg|g|lb)?/i);
  if (!m) return null;
  let v = Number(m[1]);
  const unit = (m[2] || 'kg').toLowerCase();
  if (unit === 'g') v /= 1000;
  if (unit === 'lb') v *= 0.45359237;
  return Math.round(v * 1000) / 1000;
}
async function scaleConnect(ask = false) {
  if (!serialSupported()) throw new Error('Este navegador no puede conectarse a la báscula. Usa Chrome o Edge en una computadora.');
  if (scale.port?.readable) return;
  const cfg = scaleCfg();
  let port = (await navigator.serial.getPorts())[0];
  if (!port || ask) port = await navigator.serial.requestPort();
  if (!port.readable) await port.open({ baudRate: Number(cfg.baud) || 9600, dataBits: 8, stopBits: 1, parity: cfg.parity || 'none' });
  scale.port = port;
  (async () => {
    const dec = new TextDecoder();
    while (port.readable) {
      const reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          scale.buf += dec.decode(value);
          const parts = scale.buf.split(/[\r\n\x02\x03]+/);
          scale.buf = parts.pop();
          if (scale.buf.length > 64) { parts.push(scale.buf); scale.buf = ''; }
          for (const ln of parts) {
            const w = parseWeight(ln);
            if (w != null) { scale.last = { kg: w, at: Date.now(), raw: ln.trim() }; scale.listeners.forEach((f) => f(w, ln)); }
          }
        }
      } catch { break; } finally { reader.releaseLock(); }
    }
    scale.port = null;
  })();
}
async function scaleRequest() {
  const cfg = scaleCfg();
  if (cfg.mode !== 'request' || !scale.port?.writable) return;
  const w = scale.port.writable.getWriter();
  try { await w.write(new TextEncoder().encode(`${cfg.command || 'P'}\r\n`)); } finally { w.releaseLock(); }
}
// Avisa cada lectura; si la báscula necesita comando, lo pide cada medio segundo. Devuelve la función para detener.
function scaleWatch(fn) {
  scale.listeners.add(fn);
  if (scale.last && Date.now() - scale.last.at < 3000) fn(scale.last.kg);
  const t = setInterval(() => scaleRequest().catch(() => {}), 500);
  return () => { scale.listeners.delete(fn); clearInterval(t); };
}
function viewScaleSection() {
  if (!can('settings')) return '';
  const c = scaleCfg();
  return `<section class="card"><h3>Báscula (este dispositivo)</h3>
    ${serialSupported() ? '' : '<p class="warn">Este navegador no puede conectarse a básculas. Funciona con <b>Chrome o Edge en una computadora</b> (Windows, Mac o Linux) y una báscula con cable USB o serial. Sin báscula, el peso se escribe a mano.</p>'}
    <label class="check"><input type="checkbox" id="scEnabled" ${c.enabled ? 'checked' : ''}> Usar báscula al vender productos por kilo</label>
    <div class="form-grid">
      <label class="span2">Tipo<select id="scPreset">${Object.entries(SCALE_PRESETS).map(([k, v]) => `<option value="${k}" ${c.preset === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
      <label>Velocidad (baudios)<select id="scBaud">${[1200, 2400, 4800, 9600, 19200, 38400, 115200].map((b) => `<option ${Number(c.baud) === b ? 'selected' : ''}>${b}</option>`).join('')}</select></label>
      <label>Paridad<select id="scParity">${[['none', 'Ninguna'], ['even', 'Par'], ['odd', 'Impar']].map(([v, l]) => `<option value="${v}" ${c.parity === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Comando para pedir el peso<input id="scCmd" value="${esc(c.mode === 'request' ? c.command : '')}" placeholder="(vacío si manda el peso solo)"></label>
    </div>
    <div class="scale-box"><div><small class="muted">Lectura</small><div class="scale-w" id="scRead">—</div><small class="muted" id="scRaw"></small></div>
      <div class="row gap wrap"><button class="btn" data-action="scale-test">Conectar y probar</button><button class="btn primary" data-action="scale-save">Guardar</button></div></div>
    <p class="muted"><small>Conecta la báscula, presiona <b>Conectar y probar</b> y elige su puerto. Pon algo encima: si la lectura no cambia, prueba otra velocidad (la más común es 9600) o el tipo "Torrey". La configuración de la báscula está en su manual.</small></p>
  </section>`;
}
function readScaleForm() {
  const preset = $('#scPreset').value;
  const cmd = $('#scCmd').value.trim();
  const mode = preset === 'continuous' ? 'continuous' : (cmd || preset === 'torrey' ? 'request' : 'continuous');
  return { enabled: $('#scEnabled').checked, preset, mode, command: mode === 'request' ? (cmd || SCALE_PRESETS[preset].command || 'P') : '', baud: Number($('#scBaud').value), parity: $('#scParity').value };
}
let scaleTestStop = null;

// ---------- PRODUCTOS ----------
// Filtros de existencia en Productos
const STOCK_FILTERS = [
  ['all', 'Toda la existencia'],
  ['in', 'Con existencia'],
  ['low', 'Existencia baja'],
  ['out', 'Agotados (0 o menos)'],
  ['neg', 'En negativo'],
  ['untracked', 'Sin control de existencia'],
  ['nostock', 'No maneja inventario'],
];
const stockFilter = (p, f) => {
  if (f === 'all') return true;
  const tr = S.tracked.has(p.id);
  if (f === 'untracked') return !tr;
  if (f === 'nostock') return noStock(p);
  if (!tr) return false;
  const st = stockOf(p.id);
  if (f === 'in') return st > 0;
  if (f === 'out') return st <= 0;
  if (f === 'neg') return st < 0;
  if (f === 'low') return isLow(p);
  return true;
};
// Filtro por costo (pide "Ver costos"): para completar los que faltan y corregir los equivocados, del más vendido al menos
// vendido. Con permiso de editar productos, el costo se escribe en la misma lista.
const COST_FILTERS = [['all', 'Todos los costos'], ['none', 'Sin costo declarado'], ['loss', 'Costo mayor al precio'], ['low', 'Margen menor a 35%']];
const costF = () => (can('see_costs') ? S.prodCost || 'all' : 'all');
const costFilter = (p, f) => {
  if (f === 'all') return true;
  if (p.active === false) return false;
  if (f === 'none') return !(Number(p.cost) > 0);
  const m = marginOf(p.price, p.cost);
  return m !== null && (f === 'loss' ? m < 0 : m < MIN_MARGIN);
};
const costNote = (p, cost) => { const m = marginOf(p.price, cost); return m === null ? '' : `<span class="${m < MIN_MARGIN ? 'neg' : ''}">${m < 0 ? 'Pierdes' : 'Ganas'} ${fmt(Math.abs(p.price - cost))} · ${pctFmt(m)}</span>`; };
const costCell = (p, edit) => (edit ? `<td class="r"><input class="cost-in" data-cost="${p.id}" inputmode="decimal" autocomplete="off" aria-label="Costo de ${esc(p.name)}" placeholder="Costo" value="${Number(p.cost) > 0 ? p.cost : ''}"><small class="cost-note">${costNote(p, p.cost)}</small></td>` : `<td class="r">${fmt(p.cost)}</td>`);
const costLeft = () => { const f = costF(); const n = S.products.filter((p) => costFilter(p, f)).length; return n ? `Quedan ${n} en total.` : '¡Listo! Ya no queda ninguno.'; };
// Guarda el costo sin redibujar la lista: la fila se queda a la vista con su margen y se puede seguir con la siguiente
async function saveCost(el) {
  const p = product(el.dataset.cost);
  if (!p) return;
  const cost = r2(num(el.value));
  const back = () => { el.value = Number(p.cost) > 0 ? p.cost : ''; el.nextElementSibling.innerHTML = costNote(p, p.cost); };
  if (cost === r2(p.cost)) return back();
  if (!(cost > 0)) { toast('Escribe un costo mayor a cero', 'err'); return back(); }
  // Si el costo anterior era mayor al precio y el nuevo ya no, es justo la corrección esperada: no se pregunta
  const fixing = Number(p.cost) > Number(p.price) && cost <= Number(p.price);
  if (!await sensible([oddCost(fixing ? { ...p, cost: 0 } : p, cost)])) { back(); el.focus(); el.select(); return; }
  const pairs = [['products', { ...(product(p.id) || p), cost }]];
  try { blockInPreview(); blockHugeNumbers(pairs); } catch (e) { back(); throw e; }
  await db.saveMany(withHistory(pairs));
  sync.schedule();
  await loadAll();
  el.value = cost;
  el.nextElementSibling.innerHTML = `${costNote(p, cost)} <i class="ic ic-check" title="Guardado"></i>`;
  const left = $('#costLeft');
  if (left) left.textContent = costLeft();
}
// La lista se dibuja por partes (PROD_PAGE filas y "Mostrar más") y, al escribir en la búsqueda, solo se cambia la lista:
// redibujar toda la pantalla reemplazaba el cuadro de búsqueda y en el celular se cerraba el teclado.
const PROD_PAGE = 200;
const prodFiltered = () => !!(norm(S.prodSearch) || S.prodCat || (S.prodStock || 'all') !== 'all' || costF() !== 'all');
function prodListHtml() {
  const t = norm(S.prodSearch);
  const cat = S.prodCat || '';
  const sf = S.prodStock || 'all';
  const cf = costF();
  const list = (t ? rankProducts(S.products, S.prodSearch, { partialCode: true }) : S.products).filter((p) => (cat === '' || (cat === '__none' ? !p.category : p.category === cat)) && stockFilter(p, sf) && costFilter(p, cf));
  const edit = cf !== 'all' && can('products_edit');
  const sold = cf !== 'all' ? salesByProduct(30) : null;
  if (sold) list.sort((a, b) => (sold.get(b.id) || 0) - (sold.get(a.id) || 0) || byName(a, b));
  const limit = S.prodLimit || PROD_PAGE;
  const shown = list.slice(0, limit);
  const rest = list.length - shown.length;
  return `${prodFiltered() ? `<p class="muted"><small>Mostrando ${list.length} de ${S.products.length} productos${cf !== 'all' ? ' · los más vendidos primero' : ''}</small></p>` : ''}
    ${edit && list.length ? `<p class="cost-help">Escribe el costo <b>por pieza o por kilo</b>, no el de la caja, y presiona <kbd>Enter</kbd> para pasar al siguiente. Se guarda solo. <b id="costLeft">${costLeft()}</b></p>` : ''}
    <div class="table-wrap"><table class="table ${edit ? 'cost-edit' : ''}">
      <thead><tr><th></th><th>Producto</th><th>Código</th><th class="r">Precio</th>${can('see_costs') ? '<th class="r">Costo</th>' : ''}<th class="r">Existencia</th><th></th></tr></thead>
      <tbody>${shown.map((p) => { const st = stockOf(p.id); return `<tr class="${p.active === false ? 'inactive' : ''}">
        <td><button class="star ${p.is_favorite ? 'on' : ''}" ${can('products_edit') ? `data-action="toggle-fav" data-id="${p.id}"` : 'disabled'} title="Favorito"><i class="ic ic-star-fill"></i></button></td>
        <td><div class="pcell">${p.image_path ? imgTag(p, 'thumb') : '<span class="thumb empty"></span>'}<div><a href="#" class="plink" data-action="product-card" data-id="${p.id}"><b>${esc(p.name)}</b></a><br><small class="muted">${esc(p.category || '')}${sold ? `${p.category ? ' · ' : ''}${sold.get(p.id) > 0 ? `${qtyFmt(sold.get(p.id), p.unit)} vendidos en 30 días` : 'sin ventas en 30 días'}` : ''}</small></div></div></td>
        <td><small>${esc(p.sku || '')}<br>${esc(p.barcode || '')}${altCodes(p).length ? ` <span class="muted" title="${esc(altCodes(p).join(', '))}">+${altCodes(p).length}</span>` : ''}</small></td>
        <td class="r">${fmt(p.price)}</td>${can('see_costs') ? costCell(p, edit) : ''}
        <td class="r ${isLow(p) ? 'low' : ''}">${S.tracked.has(p.id) ? `${st} ${esc(p.unit || 'pz')}` : `<small class="muted">${noStock(p) ? 'no maneja' : 'sin control'}</small>`}</td>
        <td class="r nowrap">${can('stock_adjust') && !noStock(p) ? `<button class="btn sm" data-action="stock-adjust" data-id="${p.id}">Ajustar</button>` : ''} ${can('products_edit') ? `<button class="btn sm" data-action="product-edit" data-id="${p.id}">Editar</button>` : ''}</td>
      </tr>`; }).join('') || `<tr><td colspan="7" class="muted">${S.products.length ? 'Ningún producto coincide.' : 'Aún no hay productos.'}</td></tr>`}</tbody>
    </table></div>
    ${rest > 0 ? `<p class="center"><button class="btn" data-action="prod-more">Mostrar ${Math.min(rest, PROD_PAGE)} más (faltan ${rest})</button></p>` : ''}`;
}
// Actualiza solo la lista de Productos (sin tocar el cuadro de búsqueda ni los filtros)
function updateProductList() {
  const box = $('#prodList');
  if (!box) return render();
  box.innerHTML = prodListHtml();
  $('#prodClear')?.classList.toggle('hidden', !prodFiltered());
}
function viewProducts() {
  const cat = S.prodCat || '';
  const sf = S.prodStock || 'all';
  const cats = [...new Set(S.products.map((p) => p.category || ''))].sort((a, b) => (a ? (b ? a.localeCompare(b, 'es') : -1) : 1));
  const low = S.products.filter(isLow).length;
  const neg = negatives().length;
  return `<div class="page">
    <div class="page-head"><h2>Productos <small class="muted">(${S.products.length})</small></h2>
      <div class="row gap wrap">
        ${can('import_products') ? '<button class="btn" data-action="import-products"><i class="ic ic-import"></i> Importar desde Excel</button>' : ''}
        ${can('products_edit') && S.products.some((p) => !p.image_path && p.active !== false) ? '<button class="btn" data-action="bulk-images"><i class="ic ic-camera"></i> Fotos desde internet</button>' : ''}
        ${isAdmin() ? '<button class="btn" data-action="categories"><i class="ic ic-tag"></i> Categorías</button>' : ''}
        ${!low && !missingSaved().length && can('stock_adjust') ? '<button class="btn" data-action="missing-list"><i class="ic ic-clipboard"></i> Lista de faltantes</button>' : ''}
        ${can('products_edit') ? '<button class="btn primary" data-action="product-new">+ Nuevo producto</button>' : ''}</div></div>
    ${neg ? `<div class="warn neg-warn row gap wrap"><span class="grow"><i class="ic ic-alert"></i> <b>${neg} producto${neg === 1 ? '' : 's'} en negativo.</b> Se vendió más de lo que estaba registrado; cuéntalos para corregirlos.</span><button class="btn sm" data-action="negatives">Revisar</button></div>` : ''}
    ${low || missingSaved().length ? `<div class="warn row gap wrap"><span class="grow"><i class="ic ic-alert"></i> ${low ? `${low} producto(s) con existencia baja.` : `${missingSaved().length} producto(s) en la lista de faltantes.`}</span><button class="btn sm" data-action="missing-list"><i class="ic ic-clipboard"></i> Lista de faltantes (${missingRows().length})</button></div>` : ''}
    ${!S.products.length && can('import_products') ? '<p class="warn">¿Ya tienes tu inventario en Excel (por ejemplo, exportado de Mercado Pago)? Usa <b><i class="ic ic-import"></i> Importar desde Excel</b>.</p>' : ''}
    <div class="prod-filters ${can('see_costs') ? 'has-cost' : ''}">
      <div class="prod-search"><input id="prodSearch" type="search" placeholder="Buscar…" value="${esc(S.prodSearch)}">${hasScanner() ? '<button class="btn icon" data-action="prod-scan" title="Escanear con cámara" aria-label="Escanear con cámara"><i class="ic ic-scan"></i></button>' : ''}</div>
      <select id="prodCat" aria-label="Categoría"><option value="">Todas las categorías</option>${cats.map((c) => `<option value="${c ? esc(c) : '__none'}" ${(c || '__none') === cat ? 'selected' : ''}>${c ? esc(c) : '(Sin categoría)'} (${S.products.filter((p) => (p.category || '') === c).length})</option>`).join('')}</select>
      <select id="prodStock" aria-label="Existencia">${STOCK_FILTERS.map(([v, l]) => `<option value="${v}" ${sf === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${can('see_costs') ? `<select id="prodCost" aria-label="Costo">${COST_FILTERS.map(([v, l]) => `<option value="${v}" ${costF() === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}
      <button id="prodClear" class="btn ghost ${prodFiltered() ? '' : 'hidden'}" data-action="prod-filters-clear">Quitar filtros</button>
    </div>
    <div id="prodList">${prodListHtml()}</div></div>`;
}
afterRender.products = (main) => {
  const inp = $('#prodSearch', main);
  let timer;
  inp.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (S.prodSearch === inp.value) return; S.prodSearch = inp.value; S.prodLimit = 0; updateProductList(); }, 150);
  });
  $('#prodCat', main).addEventListener('change', (e) => { S.prodCat = e.target.value; S.prodLimit = 0; updateProductList(); });
  $('#prodStock', main).addEventListener('change', (e) => { S.prodStock = e.target.value; S.prodLimit = 0; updateProductList(); });
  $('#prodCost', main)?.addEventListener('change', (e) => { S.prodCost = e.target.value; S.prodLimit = 0; updateProductList(); });
  // Costo en la lista: al escribir se ve el margen; al salir del cuadro se guarda; Enter pasa al siguiente
  const box = $('#prodList', main);
  box.addEventListener('input', (e) => { const p = e.target.dataset.cost && product(e.target.dataset.cost); if (p) e.target.nextElementSibling.innerHTML = costNote(p, r2(num(e.target.value))); });
  box.addEventListener('change', (e) => { if (e.target.dataset.cost) saveCost(e.target); });
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.dataset.cost) return;
    e.preventDefault();
    const all = $$('[data-cost]', box), next = all[all.indexOf(e.target) + 1];
    e.target.blur(); // aquí se guarda; si hay que confirmar algo, el cuadro de confirmación se queda con el teclado
    if (next && !$('.dialog-msg')) { next.focus(); next.select(); }
  });
};

// ---------- LISTA DE FALTANTES (Productos) ----------
// Los productos en su existencia mínima o por debajo aparecen solos; además se agregan otros a mano (búsqueda, lector o
// cámara), que se guardan en app_settings 'missing_list' = { items: [{ id, at, by }] } (compartida; la escriben el
// administrador y quien tiene permiso de ajustar existencia). Ahí mismo se ajusta la existencia con un conteo físico.
const missingSaved = () => { const v = S.appSettings.get('missing_list')?.value?.items; return Array.isArray(v) ? v.filter((x) => x && product(x.id) && !noStock(product(x.id))) : []; };
function missingListPair(items) {
  const prev = S.appSettings.get('missing_list');
  return ['app_settings', { ...(prev || {}), id: 'missing_list', value: { items }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }];
}
// Primero los agregados a mano (el más reciente arriba) y luego los de existencia baja
function missingRows() {
  const saved = missingSaved();
  const ids = new Set(saved.map((x) => x.id));
  return [...saved.map((x) => ({ p: product(x.id), added: x })), ...S.products.filter((p) => isLow(p) && !ids.has(p.id)).sort(byName).map((p) => ({ p, added: null }))];
}
function missingModal({ focusId = '' } = {}) {
  const canAdj = can('stock_adjust');
  const rows = missingRows();
  openModal(`<h2><i class="ic ic-clipboard"></i> Lista de faltantes <small class="muted">(${rows.length})</small></h2>
    <p class="muted"><small>Aquí aparecen solos los productos en su existencia mínima o por debajo.${canAdj ? ' Agrega otros con la búsqueda o el lector, escribe la <b>existencia real</b> y presiona <b>Ajustar</b>.' : ' Para agregar productos o ajustar la existencia se necesita el permiso de ajustar existencia.'}</small></p>
    ${canAdj ? `<div class="qc-search ms-search">${catalogSearchBox(0, 'msSearch', 'Agregar producto: nombre, código de barras o SKU…')}${hasScanner() ? '<button class="btn icon" id="msScan" title="Escanear con cámara" aria-label="Escanear con cámara"><i class="ic ic-scan"></i></button>' : ''}</div>` : ''}
    ${rows.length ? `<div class="ms-grid">${rows.map(({ p, added }) => { const tr = S.tracked.has(p.id); const st = stockOf(p.id); const src = imgSrc(p); return `<div class="ms-card ${isLow(p) ? 'is-low' : ''}" data-id="${p.id}">
        <span class="tile-media ${src ? 'has-photo' : ''}" style="--h:${hueOf(p.name)}">
          <span class="tile-initials">${esc(initials(p.name))}</span>
          ${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-onerr="tile">` : ''}
          <span class="ms-flag ${added ? 'added' : 'low'}">${added ? 'Agregado' : 'Existencia baja'}</span>
          ${canAdj && added ? `<button class="ms-del" data-ms-del="${p.id}" title="Quitar de la lista" aria-label="Quitar ${esc(p.name)} de la lista"><i class="ic ic-x"></i></button>` : ''}
        </span>
        <span class="tile-name" title="${esc(p.name)}">${esc(p.name)}${p.priority === true ? ' <i class="ic ic-flag" title="Prioritario"></i>' : ''}</span>
        <span class="ms-stock"><span class="tile-stock ${isLow(p) ? 'low' : ''}">${tr ? `Exist. ${st} ${esc(p.unit || 'pz')}` : 'Sin control'}</span><small class="muted">Mín. ${Number(p.min_stock) || 0}</small></span>
        ${added ? `<small class="muted ms-by">Agregó ${esc(added.by || '—')} · ${dateTime(added.at)}</small>` : ''}
        ${canAdj ? `<span class="ms-adj"><input class="num msQty" data-id="${p.id}" inputmode="decimal" placeholder="Real: ${tr ? st : 0}" aria-label="Existencia real de ${esc(p.name)}"><button class="btn sm primary" data-ms-adj="${p.id}">Ajustar</button></span>` : ''}
      </div>`; }).join('')}</div>` : '<p class="muted">No hay faltantes: ningún producto está en su existencia mínima y no se ha agregado ninguno.</p>'}
    <div class="row gap end wrap">${can('purchases') && rows.length ? '<button class="btn" id="msPo"><i class="ic ic-receipt"></i> Orden de compra sugerida</button>' : ''}<button class="btn ghost" data-action="close">Cerrar</button></div>`, { wide: true });
  const reopen = (id = '') => missingModal({ focusId: id });
  const add = async (p) => {
    if (!p) return;
    if (noStock(p)) { noStockToast(p); return reopen(); }
    if (missingRows().some((r) => r.p.id === p.id)) { toast(`${p.name} ya está en la lista`, ''); return reopen(p.id); }
    await saveMany([missingListPair([{ id: p.id, at: new Date().toISOString(), by: userName() }, ...missingSaved()])]);
    toast(`${p.name} agregado a la lista`, 'ok');
    reopen(p.id);
  };
  bindCatalogSearch($('#modal'), 'msSearch', (_, p) => add(p));
  $('#msScan')?.addEventListener('click', () => scanCamera((code) => { const p = productByScan(code); if (p) add(p); else { toast(`No hay ningún producto con el código ${code}`, 'err'); reopen(); } }, { onCancel: () => reopen() }));
  $('#msPo')?.addEventListener('click', () => suggestModal());
  const adjust = async (id) => {
    const p = product(id);
    const inp = $(`.msQty[data-id="${id}"]`);
    if (!p || !inp) return;
    if (inp.value.trim() === '') { inp.focus(); return toast('Escribe la existencia real', 'err'); }
    const q = num(inp.value);
    const st = stockOf(p.id);
    if (q < 0) return toast('La existencia no puede ser negativa', 'err');
    if (q === st && S.tracked.has(p.id)) { inp.value = ''; return toast(`${p.name}: la existencia ya es ${st}`, ''); }
    if (!await sensible([oddStock(p, q)])) { inp.select(); return; }
    await saveMany([movement(p.id, r2(q - st), 'adjust', null, 'Lista de faltantes')]);
    toast(`${p.name}: existencia ${q} ${p.unit || 'pz'}`, 'ok');
    reopen();
  };
  $$('[data-ms-adj]').forEach((b) => b.addEventListener('click', () => adjust(b.dataset.msAdj)));
  $$('.msQty').forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); adjust(el.dataset.id); } }));
  $$('[data-ms-del]').forEach((b) => b.addEventListener('click', async () => {
    await saveMany([missingListPair(missingSaved().filter((x) => x.id !== b.dataset.msDel))]);
    reopen();
  }));
  if (focusId) { const el = $(`.msQty[data-id="${focusId}"]`); el?.scrollIntoView({ block: 'nearest' }); el?.focus(); } else if (isDesktop()) $('.msSearch')?.focus();
}

// ---------- CALCULADORA (Vender, en computadora) ----------
// Sin eval: la expresión se guarda como números y operadores y se resuelve con precedencia (× ÷ antes que + −).
const CALC_OPS = { '+': '+', '-': '−', '*': '×', '/': '÷' };
function calcEval(tokens) {
  const t = [...tokens];
  for (let i = 1; i < t.length; i += 2) {
    if (t[i] === '*' || t[i] === '/') {
      const a = Number(t[i - 1]), b = Number(t[i + 1]);
      if (t[i] === '/' && b === 0) return NaN;
      t.splice(i - 1, 3, String(t[i] === '*' ? a * b : a / b));
      i -= 2;
    }
  }
  let r = Number(t[0]);
  for (let i = 1; i < t.length; i += 2) r = t[i] === '+' ? r + Number(t[i + 1]) : r - Number(t[i + 1]);
  return Math.round(r * 1e10) / 1e10;
}
function calculatorModal() {
  let tokens = [], cur = '0', done = false, last = '';
  const show = (n) => { const [i, d] = String(n).split('.'); return (i === '-0' ? '-0' : Number(i).toLocaleString('es-MX')) + (d !== undefined ? `.${d}` : ''); };
  openModal(`<h2>Calculadora</h2>
    <div class="calc" tabindex="-1">
      <div class="calc-screen"><small id="calcExpr">&nbsp;</small><b id="calcCur">0</b></div>
      <div class="calc-keys">
        <button type="button" data-k="c" class="calc-fn" title="Borrar todo (Supr)">C</button><button type="button" data-k="back" class="calc-fn" title="Borrar (Retroceso)">⌫</button><button type="button" data-k="%" class="calc-fn">%</button><button type="button" data-k="/" class="calc-op">÷</button>
        <button type="button" data-k="7">7</button><button type="button" data-k="8">8</button><button type="button" data-k="9">9</button><button type="button" data-k="*" class="calc-op">×</button>
        <button type="button" data-k="4">4</button><button type="button" data-k="5">5</button><button type="button" data-k="6">6</button><button type="button" data-k="-" class="calc-op">−</button>
        <button type="button" data-k="1">1</button><button type="button" data-k="2">2</button><button type="button" data-k="3">3</button><button type="button" data-k="+" class="calc-op">+</button>
        <button type="button" data-k="0" class="calc-zero">0</button><button type="button" data-k=".">.</button><button type="button" data-k="=" class="calc-eq">=</button>
      </div>
    </div>
    <p class="muted"><small>También con el teclado: números, + − * /, Enter para el resultado, Retroceso para borrar y Supr para empezar de nuevo.</small></p>
    <div class="row end"><button class="btn ghost" data-action="close">Cerrar ${sc('Esc')}</button></div>`);
  const draw = () => {
    $('#calcExpr').textContent = tokens.length ? tokens.map((x) => CALC_OPS[x] || show(x)).join(' ') : (last || '\u00a0');
    $('#calcCur').textContent = cur === 'Error' ? 'Error' : cur === '' ? '' : show(cur);
  };
  const press = (k) => {
    if (cur === 'Error' && k !== 'c') { cur = '0'; tokens = []; }
    if (/^[0-9]$/.test(k)) {
      if (done) { tokens = []; cur = '0'; last = ''; done = false; }
      if (cur.replace(/[-.]/g, '').length >= 15) return;
      cur = cur === '0' ? k : cur === '-0' ? `-${k}` : cur + k;
    } else if (k === '.') {
      if (done) { tokens = []; cur = '0'; last = ''; done = false; }
      if (cur === '') cur = '0';
      if (!cur.includes('.')) cur += '.';
    } else if (CALC_OPS[k]) {
      done = false; last = '';
      if (cur === '' && tokens.length) tokens[tokens.length - 1] = k; // cambiar de operador
      else { tokens.push(String(Number(cur || '0'))); tokens.push(k); }
      cur = '';
    } else if (k === '=') {
      if (!tokens.length) return;
      const all = [...tokens, String(Number(cur || tokens[tokens.length - 2]))];
      const r = calcEval(all);
      last = `${all.map((x) => CALC_OPS[x] || show(x)).join(' ')} =`;
      tokens = []; cur = Number.isFinite(r) ? String(r) : 'Error'; done = true;
    } else if (k === '%') {
      // Como en una calculadora normal: 200 + 15% = 230 (el 15% de lo anterior); 200 × 15% = 30
      if (cur && cur !== 'Error') {
        const op = tokens[tokens.length - 1];
        const base = (op === '+' || op === '-') && tokens.length >= 2 ? calcEval(tokens.slice(0, -1)) : 1;
        cur = String(Math.round(((base * Number(cur)) / 100) * 1e10) / 1e10);
      }
    } else if (k === 'back') {
      if (done) { last = ''; done = false; return draw(); }
      if (cur === '' && tokens.length) { tokens.pop(); cur = tokens.pop() || '0'; } else cur = cur.length > 1 ? cur.slice(0, -1) : '0';
      if (cur === '-') cur = '0';
    } else if (k === 'c') { tokens = []; cur = '0'; last = ''; done = false; }
    draw();
  };
  const box = $('#modal .calc');
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) { press(b.dataset.k); box.focus(); } });
  const KEYS = { Enter: '=', '=': '=', Backspace: 'back', Delete: 'c', ',': '.', x: '*', X: '*' };
  // En la ventana misma (se crea de nuevo cada vez que se abre), para no acumular detectores de teclas
  $('#modal .modal-box').addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = KEYS[e.key] || e.key;
    if (!/^[0-9]$/.test(k) && !['.', '+', '-', '*', '/', '%', '=', 'back', 'c'].includes(k)) return;
    e.preventDefault(); e.stopPropagation();
    press(k);
    const b = $(`#modal [data-k="${CSS.escape(k)}"]`);
    if (b) { b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 120); }
  });
  box.focus();
  draw();
}

// ---------- CATEGORÍAS ----------
// El administrador mantiene la lista (app_settings 'categories'). En la lista siempre aparecen también las que ya usa
// algún producto (de importaciones o de versiones anteriores de la app), para que ninguna se pierda al editar.
const savedCategories = () => { const v = S.appSettings.get('categories')?.value?.names; return Array.isArray(v) ? v.map((c) => String(c).trim()).filter(Boolean) : []; };
const usedCategories = () => S.products.map((p) => String(p.category || '').trim()).filter(Boolean);
const categoryList = () => [...new Set([...savedCategories(), ...usedCategories()])].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
const catCount = (c) => S.products.filter((p) => String(p.category || '').trim() === c).length;
async function saveCategories(names, extra = []) {
  const prev = S.appSettings.get('categories');
  const list = [...new Set(names.map((c) => String(c).trim()).filter(Boolean))];
  await saveMany([...extra, ['app_settings', { ...(prev || {}), id: 'categories', value: { names: list }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }]]);
}
// Cambia la categoría de varios productos (renombrar, juntar o quitar una categoría)
const recategorize = (from, to) => S.products.filter((p) => String(p.category || '').trim() === from).map((p) => ['products', { ...p, category: to }]);
function categoriesModal() {
  if (!isAdmin()) return toast('Solo el administrador cambia las categorías', 'err');
  const list = categoryList();
  const none = S.products.filter((p) => !String(p.category || '').trim()).length;
  openModal(`<h2>Categorías de productos</h2>
    <p class="muted"><small>Al crear o editar un producto solo se elige una de estas. Renombrar o eliminar una categoría cambia también sus productos.</small></p>
    <div class="row gap"><input id="catNew" class="grow" placeholder="Nueva categoría" autocomplete="off" maxlength="60"><button class="btn primary" id="catAdd">Agregar</button></div>
    <div class="list cat-list">${list.map((c) => `<div class="list-row"><div><b>${esc(c)}</b><br><small class="muted">${catCount(c)} producto(s)</small></div>
      <div class="row gap"><button class="btn sm" data-cat-ren="${esc(c)}">Renombrar</button><button class="btn sm danger ghost" data-cat-del="${esc(c)}">Eliminar</button></div></div>`).join('') || '<p class="muted">Aún no hay categorías.</p>'}</div>
    ${none ? `<p class="muted"><small>${none} producto(s) sin categoría.</small></p>` : ''}
    <div class="row end"><button class="btn ghost" data-action="close">Cerrar</button></div>`);
  const add = async () => {
    const name = $('#catNew').value.trim().replace(/\s+/g, ' ');
    if (!name) return toast('Escribe el nombre de la categoría', 'err');
    const same = list.find((c) => norm(c) === norm(name));
    if (same) return toast(`Ya existe la categoría «${same}»`, 'err');
    await saveCategories([...list, name]);
    toast(`Categoría «${name}» agregada`, 'ok');
    categoriesModal();
  };
  $('#catAdd').addEventListener('click', add);
  $('#catNew').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(); } });
  $('#catNew').focus();
  $$('[data-cat-ren]').forEach((b) => b.addEventListener('click', () => categoryRenameModal(b.dataset.catRen)));
  $$('[data-cat-del]').forEach((b) => b.addEventListener('click', () => categoryDeleteModal(b.dataset.catDel)));
}
function categoryRenameModal(c) {
  openModal(`<h2>Renombrar categoría</h2>
    <label>Nombre<input id="catName" value="${esc(c)}" maxlength="60" autocomplete="off"></label>
    <p class="muted"><small>${catCount(c)} producto(s) cambiarán a la categoría nueva.</small></p>
    <div class="row gap end"><button class="btn ghost" id="catBack">Cancelar</button><button class="btn primary" id="catOk">Guardar</button></div>`);
  const ok = async () => {
    const name = $('#catName').value.trim().replace(/\s+/g, ' ');
    if (!name) return toast('Escribe el nombre de la categoría', 'err');
    if (name === c) return categoriesModal();
    // Si ya existe otra con ese nombre, se juntan
    const other = categoryList().find((x) => x !== c && norm(x) === norm(name));
    if (other && !await ask(`Ya existe la categoría «${other}». ¿Juntar los ${catCount(c)} producto(s) de «${c}» en «${other}»?`, { yes: 'Juntar' })) return;
    const to = other || name;
    await saveCategories(categoryList().filter((x) => x !== c).concat(to), recategorize(c, to));
    toast(other ? `«${c}» se juntó con «${to}»` : `Categoría renombrada: ${to}`, 'ok');
    categoriesModal();
  };
  $('#catOk').addEventListener('click', ok);
  $('#catName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); ok(); } });
  $('#catBack').addEventListener('click', categoriesModal);
  $('#catName').focus(); $('#catName').select();
}
function categoryDeleteModal(c) {
  const n = catCount(c);
  const others = categoryList().filter((x) => x !== c);
  openModal(`<h2>Eliminar categoría «${esc(c)}»</h2>
    ${n ? `<p>${n} producto(s) usan esta categoría. Pásalos a:</p>
      <label><select id="catTo"><option value="">— Sin categoría —</option>${others.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join('')}</select></label>` : '<p>Ningún producto la usa.</p>'}
    <div class="row gap end"><button class="btn ghost" id="catBack">Cancelar</button><button class="btn danger" id="catOk">Eliminar</button></div>`);
  $('#catBack').addEventListener('click', categoriesModal);
  $('#catOk').addEventListener('click', async () => {
    const to = n ? $('#catTo').value : '';
    await saveCategories(categoryList().filter((x) => x !== c), n ? recategorize(c, to) : []);
    toast(`Categoría «${c}» eliminada${n ? ` · ${n} producto(s) ${to ? `pasaron a «${to}»` : 'quedaron sin categoría'}` : ''}`, 'ok');
    categoriesModal();
  });
}

function productModal(p, { onSaved, preset, onCancel } = {}) {
  const isNew = !p;
  p = p || { id: uuid(), name: '', sku: '', barcode: '', category: '', price: 0, cost: 0, unit: 'pz', min_stock: 0, is_favorite: false, active: true, ...(preset || {}) };
  // Solo se elige una categoría ya creada (las crea el administrador en Productos → Categorías).
  // Si el producto trae una que no está en la lista (p. ej. de un ticket), se conserva como opción.
  const curCat = String(p.category || '').trim();
  const cats = [...new Set([...categoryList(), curCat].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  openModal(`<h2>${isNew ? 'Nuevo producto' : 'Editar producto'}</h2>
    <div class="img-edit">
      <div class="img-box" id="imgBox">${imgTag(p, '') || '<i class="ic ic-camera"></i>'}</div>
      <div><div class="row gap wrap"><label class="btn"><i class="ic ic-camera"></i> ${p.image_path ? 'Cambiar foto' : 'Agregar foto'}<input type="file" id="pImg" accept="image/*" hidden></label>
        <button type="button" class="btn" id="pImgWeb">Buscar en internet</button>
        <button type="button" class="btn ghost ${p.image_path ? '' : 'hidden'}" id="pImgDel">Quitar</button></div>
        <p class="muted" id="imgInfo"><small>Se optimiza sola: máx. 480 px y ~50 KB.</small></p></div>
    </div>
    <div id="pImgWebBox"></div>
    <form id="pForm" class="form-grid">
      <label class="span2">Nombre<input name="name" required value="${esc(p.name)}"></label>
      <label>Precio de venta<input name="price" inputmode="decimal" value="${p.price}"></label>
      <label>Costo<input name="cost" inputmode="decimal" value="${p.cost}"></label>
      <label>SKU / clave<input name="sku" value="${esc(p.sku)}"></label>
      <label>Código de barras${scanField(`<input name="barcode" id="pBarcode" value="${esc(p.barcode)}">`, 'barcode')}</label>
      <label class="span2">Otros códigos de barras <small class="muted">(p. ej. de la caja o de otra presentación; sepáralos con coma)</small>${scanField(`<input name="alt_barcodes" id="pAltCodes" value="${esc(altCodes(p).join(', '))}" placeholder="Escanea o escribe; con el lector se agregan solos" autocomplete="off">`, 'alt')}</label>
      <div class="span2 hidden" id="pScanBox"></div>
      <label>Categoría<select name="category"><option value="">— Sin categoría —</option>${cats.map((c) => `<option value="${esc(c)}" ${c === curCat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>${isAdmin() ? '<small class="muted">Se crean en Productos → Categorías</small>' : ''}</label>
      <label>Unidad<select name="unit" id="pUnit">${[...new Set(['pz', 'kg', p.unit || 'pz'])].map((u) => `<option value="${esc(u)}" ${u === (p.unit || 'pz') ? 'selected' : ''}>${u === 'pz' ? 'pz (pieza)' : u === 'kg' ? 'kg (kilo)' : esc(u)}</option>`).join('')}</select></label>
      <label class="stock-f">Existencia mínima<input name="min_stock" inputmode="decimal" value="${p.min_stock || 0}"></label>
      ${isNew ? '<label class="stock-f">Existencia inicial<input name="initial" inputmode="decimal" value="0"></label>' : ''}
      ${isAdmin() ? `<label class="check span2"><input type="checkbox" name="perishable" id="pPerish" ${isPerishable(p) ? 'checked' : ''}> <i class="ic ic-leaf"></i> Perecedero <small class="muted" id="pPerishNote"></small></label>` : ''}
      ${isAdmin() ? `<label class="check span2" id="pNoStockRow"><input type="checkbox" name="no_stock" id="pNoStock" ${noStock(p) ? 'checked' : ''}> <i class="ic ic-box"></i> No maneja inventario <small class="muted">· se vende igual, sin existencia ni avisos</small></label>
      ${!isNew && noStock(p) ? '<label class="span2 hidden" id="pNowRow">¿Cuánto hay ahora en la tienda?<input name="stock_now" id="pNow" inputmode="decimal" placeholder="Con esto empieza su inventario"></label>' : ''}` : ''}
      ${isAdmin() ? `<label class="check span2"><input type="checkbox" name="priority" ${p.priority === true ? 'checked' : ''}> <i class="ic ic-flag"></i> Prioritario <small class="muted">· se resalta en Compras → Existencia baja</small></label>` : ''}
      <label class="check"><input type="checkbox" name="is_favorite" ${p.is_favorite ? 'checked' : ''}> <i class="ic ic-star-fill"></i> Favorito (acceso rápido)</label>
      <label class="check"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''}> Activo</label>
    </form>
    ${!isNew && isAdmin() ? `<details class="sc-box"><summary><i class="ic ic-store"></i> Últimos costos por proveedor${productSupplierCosts(p.id).length ? ` <small class="muted">(${productSupplierCosts(p.id).length})</small>` : ''}</summary>${supplierCostsHtml(productSupplierCosts(p.id))}</details>` : ''}
    <div class="row gap end">
      ${!isNew ? '<button class="btn danger ghost" id="pDel">Eliminar</button><span class="grow"></span>' : ''}
      <button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="pSave">Guardar</button></div>`, { onClose: () => onCancel?.() });
  if (!isNew) bindSupplierCosts($('#modal'), () => productModal(product(p.id) || p, { onSaved, onCancel }));
  // Otros códigos: el lector teclea el código y Enter; el Enter separa con coma para escanear el siguiente
  $('#pAltCodes').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const el = e.target;
    if (el.value.trim() && !/[,;\s]$/.test(el.value)) el.value += ', ';
  });
  // Escanear con la cámara sin salir de la ventana (así no se pierde lo que ya se escribió)
  $$('[data-scan]', $('#modal')).forEach((btn) => btn.addEventListener('click', () => inlineScan($('#pScanBox'), (code) => {
    const other = S.products.find((x) => x.id !== p.id && hasCode(x, code));
    if (other) return toast(`El código ${code} ya es de «${other.name}»`, 'err');
    const main = $('#pBarcode');
    const alt = $('#pAltCodes');
    const alts = String(alt.value).split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean);
    if (btn.dataset.scan === 'barcode') {
      main.value = code;
      if (alts.includes(code)) alt.value = alts.filter((c) => c !== code).join(', '); // no lo deja repetido en los otros
    } else {
      if (code === main.value.trim() || alts.includes(code)) return toast(`El código ${code} ya está en este producto`, '');
      alt.value = [...alts, code].join(', ');
    }
    toast(`Código ${code} agregado`, 'ok');
  })));
  // Perecedero: aparece en Perecederos y no lleva existencia. Los productos por kilo siempre lo son.
  const syncPerish = () => {
    const kg = isBulk({ unit: $('#pUnit').value });
    const chk = $('#pPerish');
    if (chk) { if (kg) chk.checked = true; chk.disabled = kg; }
    const per = kg || (chk ? chk.checked : isPerishable(p));
    if ($('#pPerishNote')) $('#pPerishNote').textContent = kg ? '· los productos por kilo siempre son perecederos' : '· aparece en Perecederos y no lleva existencia';
    const none = $('#pNoStock') ? $('#pNoStock').checked : noStock(p);
    $('#pNoStockRow')?.classList.toggle('hidden', per); // un perecedero de por sí no lleva existencia
    $('#pNowRow')?.classList.toggle('hidden', per || none);
    $$('.stock-f').forEach((el) => el.classList.toggle('hidden', per || none));
  };
  $('#pUnit').addEventListener('change', syncPerish);
  $('#pPerish')?.addEventListener('change', syncPerish);
  $('#pNoStock')?.addEventListener('change', syncPerish);
  syncPerish();
  let newImg = null;
  let removeImg = false;
  $('#pImg').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('#imgInfo').innerHTML = '<small><span class="spinner"></span> Optimizando…</small>';
    try {
      newImg = await compressImage(file);
      removeImg = false;
      $('#imgBox').innerHTML = `<img src="${URL.createObjectURL(newImg.blob)}" alt="">`;
      $('#imgInfo').innerHTML = `<small><i class="ic ic-check"></i> ${newImg.w}×${newImg.h} px · <b>${kb(newImg.blob.size)}</b> (original ${kb(file.size)})</small>`;
      $('#pImgDel').classList.remove('hidden');
    } catch { newImg = null; $('#imgInfo').innerHTML = '<small class="low">No se pudo leer la imagen</small>'; }
  });
  $('#pImgWeb').addEventListener('click', () => {
    const box = $('#pImgWebBox');
    if (box.innerHTML) { box.innerHTML = ''; return; }
    const f = new FormData($('#pForm'));
    webImagePanel(box, { name: String(f.get('name') || '').trim(), barcode: String(f.get('barcode') || '').trim(), onPick: async (url) => {
      $('#imgInfo').innerHTML = '<small><span class="spinner"></span> Descargando y optimizando…</small>';
      try {
        newImg = await downloadImage(url);
        removeImg = false;
        $('#imgBox').innerHTML = `<img src="${URL.createObjectURL(newImg.blob)}" alt="">`;
        $('#imgInfo').innerHTML = `<small><i class="ic ic-check"></i> ${newImg.w}×${newImg.h} px · <b>${kb(newImg.blob.size)}</b> · se guarda al presionar Guardar</small>`;
        $('#pImgDel').classList.remove('hidden');
        box.innerHTML = '';
      } catch (e) { $('#imgInfo').innerHTML = `<small class="low">${esc(e.message || 'No se pudo descargar la imagen')}</small>`; }
    } });
  });
  $('#pImgDel').addEventListener('click', () => {
    newImg = null;
    removeImg = true;
    $('#imgBox').innerHTML = '<i class="ic ic-camera"></i>';
    $('#imgInfo').innerHTML = '<small>La foto se quitará al guardar.</small>';
    $('#pImgDel').classList.add('hidden');
  });
  $('#pSave').addEventListener('click', async () => {
    const f = new FormData($('#pForm'));
    const name = String(f.get('name') || '').trim();
    if (!name) return toast('El nombre es obligatorio', 'err');
    const bc = String(f.get('barcode') || '').trim();
    // Otros códigos: sin repetir y sin el principal. Ningún código puede ser de otro producto.
    const alts = [...new Set(String(f.get('alt_barcodes') || '').split(/[\s,;]+/).map((c) => c.trim()).filter((c) => c && c !== bc))];
    for (const c of [bc, ...alts].filter(Boolean)) {
      const other = S.products.find((x) => x.id !== p.id && hasCode(x, c));
      if (other) return toast(`El código de barras ${c} ya es de «${other.name}»`, 'err');
    }
    const rec = { ...p, name, price: r2(num(f.get('price'))), cost: r2(num(f.get('cost'))), sku: String(f.get('sku') || '').trim(), barcode: bc, alt_barcodes: alts, category: String(f.get('category') || '').trim(), unit: String(f.get('unit') || 'pz').trim(), min_stock: num(f.get('min_stock')), is_favorite: f.get('is_favorite') === 'on', active: f.get('active') === 'on' };
    rec.perishable = isBulk(rec) || (isAdmin() ? f.get('perishable') === 'on' : p.perishable === true);
    rec.priority = isAdmin() ? f.get('priority') === 'on' : p.priority === true; // solo el administrador lo cambia
    if (isAdmin()) rec.no_stock = f.get('no_stock') === 'on'; // igual; si no es administrador queda como estaba
    // Al volver a manejar inventario se parte de lo que hay: lo acumulado mientras no se llevaba no sirve
    const restart = !isNew && noStock(p) && !noStock(rec) && !rec.perishable;
    const now = String(f.get('stock_now') || '').trim();
    if (restart && !/^(\d+[.,]?\d*|[.,]\d+)$/.test(now)) { $('#pNow').focus(); return toast('Escribe cuánto hay ahora en la tienda (0 si no hay)', 'err'); }
    const ini = rec.perishable || noStock(rec) || !isNew ? 0 : num(f.get('initial'));
    const moved = isNew || rec.price !== r2(p.price) || rec.cost !== r2(p.cost); // si no cambió precio ni costo, no se vuelve a preguntar
    if (!await sensible([moved && oddPrice(isNew ? null : p, rec), moved && rec.cost > 0 && oddCost({ name, cost: isNew ? 0 : p.cost, price: rec.price }, rec.cost),
      ini && oddStock(rec, ini), restart && oddStock(rec, num(now))])) return;
    if (newImg) await attachImage(rec, newImg);
    else if (removeImg && rec.image_path) { await db.queueImage({ op: 'delete', path: rec.image_path }); rec.image_path = ''; }
    const pairs = [['products', rec]];
    if (isNew && ini) pairs.push(movement(rec.id, ini, 'initial', null, 'Existencia inicial'));
    if (restart) { const d = r2(num(now) - stockOf(p.id)); if (d) pairs.push(movement(p.id, d, 'adjust', null, `Vuelve a manejar inventario: hay ${num(now)}`)); }
    modalClose = null; // guardar no es cancelar: no se llama onCancel
    closeModal();
    await saveMany(pairs);
    toast('Producto guardado', 'ok');
    onSaved?.(rec);
  });
  $('#pDel')?.addEventListener('click', async () => {
    if (!await ask(`¿Eliminar "${p.name}"?`)) return;
    closeModal();
    if (p.image_path) await db.queueImage({ op: 'delete', path: p.image_path });
    await saveMany([['products', { ...p, deleted: true }]]);
  });
}

function stockAdjustModal(p, onDone) {
  if (noStock(p)) return noStockToast(p);
  const st = stockOf(p.id);
  openModal(`<h2>Ajustar existencia</h2><p><b>${esc(p.name)}</b> · actual: <b>${st} ${esc(p.unit || 'pz')}</b></p>
    <div class="form-grid">
      <label>Tipo<select id="adjMode"><option value="set">Conteo físico (nueva existencia)</option><option value="add">Entrada (+)</option><option value="sub">Salida / merma (−)</option></select></label>
      <label>Cantidad<input id="adjQty" inputmode="decimal" value="${st}"></label>
      <label class="span2">Motivo<input id="adjNote" placeholder="Inventario, merma, caducado…"></label>
    </div>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="adjOk">Guardar</button></div>`);
  $('#adjMode').addEventListener('change', (e) => { $('#adjQty').value = e.target.value === 'set' ? st : ''; });
  $('#adjOk').addEventListener('click', async () => {
    const mode = $('#adjMode').value;
    const q = num($('#adjQty').value);
    const delta = mode === 'set' ? q - st : mode === 'add' ? q : -q;
    const note = $('#adjNote').value.trim() || { set: 'Conteo físico', add: 'Entrada', sub: 'Salida' }[mode];
    if (!delta) return closeModal();
    if (!await sensible([oddStock(p, r2(st + delta)), oddPiece(p, q), r2(st + delta) < 0 && delta < 0 && `${p.name}: la existencia quedaría en ${qtyFmt(st + delta, p.unit)}`])) return;
    closeModal();
    await saveMany([movement(p.id, delta, 'adjust', null, note)]);
    toast('Existencia actualizada', 'ok');
    onDone?.();
  });
}

// ---------- FABRICAR ----------
// Obtener un producto a partir de otros (p. ej. 4 rollos de Papel Unitario de un paquete de 4). Todo son movimientos de
// existencia de tipo 'make' con el mismo ref_id: lo que se usa sale y lo que se obtiene entra. No hay otra tabla: el
// registro y las recetas usadas antes salen de esos movimientos. Deshacer agrega los movimientos contrarios.
function makeBatches() {
  const m = new Map();
  for (const x of S.movements) {
    if (x.type !== 'make' || !x.ref_id) continue;
    if (!m.has(x.ref_id)) m.set(x.ref_id, []);
    m.get(x.ref_id).push(x);
  }
  return [...m].map(([id, moves]) => {
    moves.sort(byDate);
    // Lo que se hizo al principio: el primer movimiento de cada producto (los de deshacer son posteriores y con signo contrario)
    const first = new Map(), net = new Map();
    for (const x of moves) {
      if (!first.has(x.product_id)) first.set(x.product_id, Number(x.qty));
      net.set(x.product_id, r2((net.get(x.product_id) || 0) + Number(x.qty)));
    }
    return {
      id, at: moves[0].created_at, by: moves[0].user_name, undone: [...net.values()].every((q) => !q),
      used: [...first].filter(([, q]) => q < 0).map(([pid, q]) => ({ id: pid, qty: -q })),
      made: [...first].filter(([, q]) => q > 0).map(([pid, q]) => ({ id: pid, qty: q })),
    };
  }).sort((a, b) => b.at.localeCompare(a.at));
}
// Recetas: lo que ya se ha fabricado, en su proporción más chica (3 paquetes → 12 rollos queda como 1 → 4)
function makeRecipes() {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const out = new Map();
  for (const b of makeBatches()) {
    const made = b.made[0];
    if (b.undone || !made || !b.used.length || [made, ...b.used].some((x) => !product(x.id) || product(x.id).active === false)) continue;
    const key = [made.id, ...b.used.map((x) => x.id).sort()].join('|');
    if (out.has(key)) continue;
    const all = [made, ...b.used].map((x) => x.qty);
    const g = all.every(Number.isInteger) ? all.reduce(gcd) : 1;
    out.set(key, { key, out: { id: made.id, qty: r2(made.qty / g) }, used: b.used.map((x) => ({ id: x.id, qty: r2(x.qty / g) })) });
  }
  return [...out.values()];
}
const makeQty = (x) => `${qtyFmt(x.qty, product(x.id)?.unit)} de ${product(x.id)?.name || 'Producto eliminado'}`;
const MAKE_LIST = 60;
function viewMake() {
  const recipes = makeRecipes(), all = makeBatches();
  return `<div class="page">
    <div class="page-head"><h2>Fabricar</h2><button class="btn primary" data-action="make-new">+ Fabricar producto</button></div>
    <p class="muted">Obtén un producto a partir de otros: por ejemplo, abre un paquete de papel y conviértelo en 4 rollos sueltos. Baja la existencia de lo que usas y sube la de lo que obtienes.</p>
    ${recipes.length ? `<h3>Usados antes</h3><div class="make-recipes">${recipes.slice(0, 24).map((x) => `<button class="make-card" data-action="make-again" data-key="${esc(x.key)}">
        <span class="make-from">${x.used.map((u) => esc(makeQty(u))).join('<br>')}</span><i class="ic ic-arrow-down"></i><b>${esc(makeQty(x.out))}</b></button>`).join('')}</div>` : ''}
    <h3>Registro</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>Fecha</th><th>Se usó</th><th>Se obtuvo</th><th>Usuario</th><th></th></tr></thead>
      <tbody>${all.slice(0, MAKE_LIST).map((b) => `<tr class="${b.undone ? 'inactive' : ''}"><td><small>${dateTime(b.at)}</small></td>
        <td>${b.used.map((x) => esc(makeQty(x))).join('<br>')}</td><td><b>${b.made.map((x) => esc(makeQty(x))).join('<br>')}</b></td>
        <td><small>${esc(b.by || '')}</small></td><td class="r">${b.undone ? '<span class="badge cancelled">Deshecho</span>' : `<button class="btn sm" data-action="make-undo" data-id="${b.id}">Deshacer</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Todavía no se ha fabricado nada.</td></tr>'}</tbody></table></div>
    ${all.length > MAKE_LIST ? `<p class="muted"><small>Se muestran los ${MAKE_LIST} más recientes.</small></p>` : ''}</div>`;
}
function makeModal(recipe) {
  const st = { used: (recipe?.used || []).map((x) => ({ ...x })), out: recipe ? { ...recipe.out } : null, times: 1, setCost: null };
  openModal(`<h2>Fabricar producto</h2><div id="mkBody"></div>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="mkOk">Fabricar</button></div>`, { wide: true });
  const body = $('#mkBody');
  const line = (x, k, extra) => { const p = product(x.id); return `<div class="make-line"><span class="grow"><b>${esc(p.name)}</b><br><small class="muted mkStock" data-k="${k}"></small></span>
      <input class="num mkQty" data-k="${k}" inputmode="decimal" autocomplete="off" aria-label="Cantidad de ${esc(p.name)}" value="${x.qty}"><small>${esc(p.unit || 'pz')}</small>${extra}</div>`; };
  // Costo de una pieza de lo que se obtiene: lo que cuestan los productos usados entre lo que rinde. Sin costo de alguno no se calcula.
  const unitCost = () => (st.out?.qty > 0 && st.used.length && st.used.every((x) => Number(product(x.id)?.cost) > 0)
    ? r2(st.used.reduce((t, x) => t + x.qty * Number(product(x.id).cost), 0) / st.out.qty) : 0);
  const update = () => {
    $$('.mkStock', body).forEach((el) => {
      const out = el.dataset.k === 'out', x = out ? st.out : st.used[el.dataset.k];
      if (!S.tracked.has(x.id)) { el.textContent = 'No lleva control de existencia'; return; }
      const now = stockOf(x.id), after = r2(now + (out ? 1 : -1) * x.qty * st.times);
      el.textContent = `Existencia: ${r2(now)} → ${after}`;
      el.classList.toggle('low', after < 0);
    });
    const c = can('see_costs') ? unitCost() : 0, p = st.out && product(st.out.id), cur = Number(p?.cost) || 0;
    if (p && st.setCost === null) st.setCost = !cur; // sin costo declarado se propone guardarlo; si ya tiene, se deja como está
    $('#mkCost', body).innerHTML = c && p ? `<p>Costo de ${esc(p.name)}: <b>${fmt(c)}</b> <small class="muted">(${cur ? `ahora tiene ${fmt(cur)}` : 'ahora no tiene costo'})</small></p>
      ${can('products_edit') && c !== r2(cur) ? `<label class="check"><input type="checkbox" id="mkSet" ${st.setCost ? 'checked' : ''}> Guardar ${fmt(c)} como su costo</label>` : ''}` : '';
    $('#mkSet', body)?.addEventListener('change', (e) => { st.setCost = e.target.checked; });
    $('#mkSum', body).textContent = st.out && st.used.length && st.times > 1 ? `En total: ${st.used.map((x) => makeQty({ ...x, qty: x.qty * st.times })).join(' + ')} → ${makeQty({ ...st.out, qty: st.out.qty * st.times })}` : '';
  };
  const draw = (focus) => {
    body.innerHTML = `<h3>Se usa</h3>${st.used.map((x, i) => line(x, i, `<button type="button" class="btn sm ghost mkDel" data-i="${i}" title="Quitar" aria-label="Quitar">✕</button>`)).join('')}
      ${catalogSearchBox(0, 'mkFrom', st.used.length ? 'Agregar otro producto que se usa…' : 'Busca el producto que se usa (ej. paquete de papel)…')}
      <h3>Se obtiene</h3>${st.out ? line(st.out, 'out', '<button type="button" class="btn sm ghost" id="mkOutDel" title="Cambiar" aria-label="Cambiar">✕</button>') : catalogSearchBox(0, 'mkTo', 'Busca el producto que se obtiene (ej. papel unitario)…')}
      <label class="make-times">¿Cuántas veces?<input class="num" id="mkTimes" inputmode="numeric" autocomplete="off" value="${st.times}"></label>
      <p class="muted" id="mkSum"></p><div id="mkCost"></div>`;
    $$('.mkQty', body).forEach((el) => el.addEventListener('input', () => { (el.dataset.k === 'out' ? st.out : st.used[el.dataset.k]).qty = num(el.value); update(); }));
    $$('.mkDel', body).forEach((b) => b.addEventListener('click', () => { st.used.splice(b.dataset.i, 1); draw(); }));
    $('#mkOutDel', body)?.addEventListener('click', () => { st.out = null; st.setCost = null; draw('.mkTo'); });
    $('#mkTimes', body).addEventListener('input', (e) => { st.times = num(e.target.value); update(); });
    const taken = (p) => { const t = st.out?.id === p.id || st.used.some((x) => x.id === p.id); if (t) toast(`${p.name} ya está en la lista`, 'err'); return t; };
    bindCatalogSearch(body, 'mkFrom', (_, p) => { if (taken(p)) return; st.used.push({ id: p.id, qty: 1 }); draw(`.mkQty[data-k="${st.used.length - 1}"]`); });
    bindCatalogSearch(body, 'mkTo', (_, p) => { if (taken(p)) return; st.out = { id: p.id, qty: 1 }; draw('.mkQty[data-k="out"]'); });
    update();
    const f = focus && $(focus, body);
    if (f) { f.focus(); f.select?.(); }
  };
  draw(recipe ? '#mkTimes' : '.mkFrom');
  $('#mkOk').addEventListener('click', once(async () => {
    if (!st.used.length) return toast('Elige qué producto se usa', 'err');
    if (!st.out) return toast('Elige qué producto se obtiene', 'err');
    if (!(st.times > 0) || !Number.isInteger(st.times)) return toast('Escribe cuántas veces (un número entero)', 'err');
    if ([...st.used, st.out].some((x) => !(r2(x.qty) > 0))) return toast('Escribe la cantidad de cada producto', 'err');
    const used = st.used.map((x) => ({ p: product(x.id), q: r2(x.qty * st.times) }));
    const made = { p: product(st.out.id), q: r2(st.out.qty * st.times) };
    if (!made.p || used.some((x) => !x.p)) return toast('Uno de los productos ya no existe', 'err');
    const cost = $('#mkSet') && st.setCost ? unitCost() : 0;
    if (!await sensible([
      ...[...used, made].map((x) => oddPiece(x.p, x.q)),
      ...used.map((x) => S.tracked.has(x.p.id) && stockOf(x.p.id) < x.q && `${x.p.name}: el sistema solo tiene ${qtyFmt(stockOf(x.p.id), x.p.unit)} y se usarían ${qtyFmt(x.q, x.p.unit)}`),
      made.q > 500 && `${made.p.name}: ${qtyFmt(made.q, made.p.unit)} es una cantidad muy alta`, cost && oddCost(made.p, cost)])) return;
    const ref = uuid();
    const pairs = used.map((x) => movement(x.p.id, -x.q, 'make', ref, `Se usó para ${qtyFmt(made.q, made.p.unit)} de ${made.p.name}`));
    pairs.push(movement(made.p.id, made.q, 'make', ref, `Se obtuvo de ${used.map((x) => `${qtyFmt(x.q, x.p.unit)} de ${x.p.name}`).join(' + ')}`));
    if (cost) pairs.push(['products', { ...made.p, cost }]);
    closeModal();
    await saveMany(pairs, { ref_id: ref, note: 'Fabricar' });
    toast(`Listo: ${qtyFmt(made.q, made.p.unit)} de ${made.p.name}`, 'ok');
  }));
}
async function undoMake(id) {
  const find = () => makeBatches().find((x) => x.id === id && !x.undone);
  const b = find();
  if (!b) return;
  if (!await ask(`¿Deshacer? Regresa ${b.used.map(makeQty).join(' + ')} y se quita ${b.made.map(makeQty).join(' + ')} de la existencia.`, { yes: 'Deshacer', danger: true })) return;
  if (!find()) return toast('Ya estaba deshecho', 'err'); // en otro equipo, mientras se preguntaba
  await saveMany([...b.used.map((x) => movement(x.id, x.qty, 'make', id, 'Se deshizo Fabricar')), ...b.made.map((x) => movement(x.id, -x.qty, 'make', id, 'Se deshizo Fabricar'))]);
  toast('Se deshizo: la existencia quedó como antes', 'ok');
}

// ---------- CAJA (fondo, ingresos/egresos y corte) ----------
// Cada dispositivo es una caja: se abre con un fondo, se registran entradas y salidas de
// efectivo y al cerrar se cuenta el dinero contra lo que el sistema espera.
const DENOMS = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 0.5];

function sessionSummary(sess) {
  const sales = S.sales.filter((s) => s.session_id === sess.id);
  const moves = S.cashMoves.filter((m) => m.session_id === sess.id).sort(byDate);
  const by = {};
  let cancelled = 0;
  for (const s of sales) {
    if (s.status === 'cancelled') cancelled++;
    // Un cobro dividido suma cada parte a su método (la venta cuenta en cada uno)
    for (const { method: k, amount } of salePays(s)) {
      by[k] = by[k] || { n: 0, total: 0 };
      // El efectivo de una venta entró a la caja aunque después se cancele (la devolución es un egreso);
      // para tarjeta y transferencia solo cuentan las ventas vigentes.
      if (k === 'cash' || s.status === 'completed') { by[k].n++; by[k].total = r2(by[k].total + amount); }
    }
  }
  const sum = (arr) => r2(arr.reduce((t, m) => t + Number(m.amount), 0));
  const ins = sum(moves.filter((m) => m.type === 'in' && m.kind !== 'debt'));
  const debtIns = sum(moves.filter((m) => m.type === 'in' && m.kind === 'debt')); // abonos de deudas en efectivo
  const outs = sum(moves.filter((m) => m.type === 'out' && m.kind !== 'refund'));
  const refunds = sum(moves.filter((m) => m.type === 'out' && m.kind === 'refund'));
  const cashSales = by.cash?.total || 0;
  const expected = r2(Number(sess.opening_amount) + cashSales + ins + debtIns - outs - refunds);
  // Devoluciones registradas en esta caja: las de efectivo ya están en "refunds" (salieron de la caja);
  // las de tarjeta/transferencia solo se informan. El total vendido queda neto de devoluciones.
  const rets = S.returns.filter((r) => r.session_id === sess.id);
  const returnsAmt = r2(rets.reduce((t, r) => t + Number(r.amount), 0));
  const returnsOther = r2(rets.filter((r) => r.refund_method !== 'cash').reduce((t, r) => t + Number(r.amount), 0));
  const totalSales = r2(sales.filter((s) => s.status === 'completed').reduce((t, s) => t + Number(s.total), 0) - returnsAmt);
  return { by, moves, ins, debtIns, outs, refunds, cashSales, expected, totalSales, returnsAmt, returnsOther, returnsN: rets.length, count: sales.filter((s) => s.status === 'completed').length, cancelled };
}

// Ingresos/egresos de una caja agrupados como en el corte, para desglosarlos renglón por renglón
function cutGroups(sum) {
  const of = (f) => sum.moves.filter(f);
  return {
    in: of((m) => m.type === 'in' && m.kind !== 'debt'),
    debt: of((m) => m.type === 'in' && m.kind === 'debt'),
    out: of((m) => m.type === 'out' && m.kind !== 'refund'),
    refund: of((m) => m.type === 'out' && m.kind === 'refund'),
  };
}
const moveText = (m) => m.reason || '(sin motivo)';

function corteHtml(sess, sum, { partial = false } = {}) {
  const line = (l, v, cls = '') => `<tr class="${cls}"><td>${l}</td><td class="r">${v}</td></tr>`;
  // Cada ingreso/egreso debajo de su total, con quién lo registró
  const items = (list) => list.map((m) => `<tr class="cut-sub"><td>&nbsp;&nbsp;· ${esc(moveText(m))} <small>(${esc(m.user_name || '')})</small></td><td class="r">${fmt(m.amount)}</td></tr>`).join('');
  const g = cutGroups(sum);
  const closed = sess.status === 'closed';
  return `<div class="ticket">
    <h3>${esc(S.settings.business_name)}</h3>
    <h4>${partial ? 'CORTE PARCIAL (X)' : 'CORTE DE CAJA'} · ${esc(sess.folio)}</h4>
    <p>Abrió: ${esc(sess.opened_by || '')} · ${dateTime(sess.opened_at)}${closed ? `<br>Cerró: ${esc(sess.closed_by || '')} · ${dateTime(sess.closed_at)}` : `<br>Impreso: ${dateTime(new Date().toISOString())}`}</p>
    <table>
      ${line('Fondo inicial', fmt(sess.opening_amount))}
      ${line(`+ Ventas en efectivo (${sum.by.cash?.n || 0})`, fmt(sum.cashSales))}
      ${line(`+ Ingresos (${g.in.length})`, fmt(sum.ins))}${items(g.in)}
      ${g.debt.length ? line(`+ Abonos de deudas (${g.debt.length})`, fmt(sum.debtIns)) + items(g.debt) : ''}
      ${line(`− Egresos (${g.out.length})`, fmt(sum.outs))}${items(g.out)}
      ${g.refund.length ? line(`− Devoluciones (${g.refund.length})`, fmt(sum.refunds)) + items(g.refund) : ''}
      ${line('<b>= Efectivo esperado</b>', `<b>${fmt(sum.expected)}</b>`)}
      ${closed ? line('Efectivo contado', fmt(sess.counted_amount)) + line(`<b>${sess.difference < 0 ? 'Faltante' : sess.difference > 0 ? 'Sobrante' : 'Diferencia'}</b>`, `<b>${fmt(Math.abs(sess.difference))}</b>`) : ''}
    </table>
    <p><b>Otros cobros</b></p>
    <table>${['mp_point', 'card_other', 'transfer'].map((k) => line(`${PAY[k]} (${sum.by[k]?.n || 0})`, fmt(sum.by[k]?.total || 0))).join('')}
      ${sum.by.credit ? line(`${PAY.credit} (${sum.by.credit.n})`, fmt(sum.by.credit.total)) : ''}
      ${sum.returnsOther ? line('− Devoluciones con tarjeta/transferencia', fmt(sum.returnsOther)) : ''}</table>
    <p class="r"><b>Total vendido ${fmt(sum.totalSales)}</b> · ${sum.count} ventas${sum.returnsN ? ` · ${sum.returnsN} devoluciones (${fmt(sum.returnsAmt)})` : ''}${sum.cancelled ? ` · ${sum.cancelled} canceladas` : ''}</p>
    ${sess.notes ? `<p>Notas: ${esc(sess.notes)}</p>` : ''}
  </div>`;
}
function printHtml(html) { $('#printArea').innerHTML = html; window.print(); }

async function openCashModal(then) {
  // Antes de abrir otra, se revisa en la nube si ya hay una caja abierta en otro dispositivo
  if (navigator.onLine && sync.status.loggedIn) {
    toast('Revisando si ya hay una caja abierta…');
    // (a lo más 8 segundos: con internet lento o caído se sigue con lo que hay en este equipo)
    await Promise.race([sync.syncNow(), new Promise((res) => setTimeout(res, 8000))]);
    await loadAll();
    if (S.session) {
      render();
      toast(`Ya hay una caja abierta (${S.session.folio}, por ${S.session.opened_by}). Se usará esa.`, 'ok');
      return then?.();
    }
  }
  const last = S.cashSessions.filter((x) => x.status === 'closed').sort((a, b) => String(a.closed_at).localeCompare(String(b.closed_at))).pop();
  openModal(`<h2><i class="ic ic-wallet"></i> Abrir caja</h2>
    <p>Cuenta el efectivo con el que empiezas (fondo para dar cambio).</p>
    <label>Fondo inicial<input id="openAmt" inputmode="decimal" value="0"></label>
    ${last ? `<p class="muted"><small>Último corte: ${dateTime(last.closed_at)} · contado ${fmt(last.counted_amount)}</small></p>` : ''}
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar ${sc('Esc')}</button><button class="btn primary" id="openOk" data-enter>Abrir caja ${sc('Enter')}</button></div>`);
  $('#openAmt').select();
  $('#openOk').addEventListener('click', once(async () => {
    const amount = r2(num($('#openAmt').value));
    if (amount < 0) return toast('El fondo no puede ser negativo', 'err');
    if (!await sensible([oddMoney('Fondo inicial', amount, 30000)])) return;
    const sess = {
      id: uuid(), folio: await nextFolio('C'), device_id: S.device.id, status: 'open',
      opened_by: userName(), opened_at: new Date().toISOString(), opening_amount: amount,
      closed_by: null, closed_at: null, counted_amount: null, expected_amount: null, difference: null, summary: null, notes: '',
    };
    closeModal();
    await saveMany([['cash_sessions', sess]]);
    toast(`Caja abierta con ${fmt(amount)}`, 'ok');
    then?.();
  }));
}

function cashMoveModal(type) {
  if (!S.session) return toast('Primero abre la caja', 'err');
  openModal(`<h2>${type === 'in' ? '<i class="ic ic-plus-circle"></i> Ingreso de efectivo' : '<i class="ic ic-minus-circle"></i> Egreso de efectivo'}</h2>
    <label>Monto<input id="mvAmt" inputmode="decimal" placeholder="0.00"></label>
    <label>Motivo<input id="mvReason" autocomplete="off" placeholder="${type === 'in' ? 'Escribe de dónde viene el dinero' : 'Escribe en qué se usó el dinero'}"></label>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="mvOk">Registrar</button></div>`);
  $('#mvAmt').focus();
  $('#mvOk').addEventListener('click', async () => {
    const amount = r2(num($('#mvAmt').value));
    const reason = $('#mvReason').value.trim();
    if (amount <= 0) return toast('Escribe el monto', 'err');
    if (!reason) return toast('Escribe el motivo', 'err');
    if (!await sensible([oddMoney(type === 'in' ? 'Ingreso' : 'Egreso', amount, 20000)])) return;
    if (type === 'out' && amount > sessionSummary(S.session).expected && !await ask('El egreso es mayor al efectivo que debería haber en caja. ¿Registrarlo de todos modos?')) return;
    closeModal();
    await saveMany([['cash_movements', { id: uuid(), session_id: S.session.id, type, kind: 'manual', amount, reason, user_name: userName(), device_id: S.device.id }]]);
    toast(`${type === 'in' ? 'Ingreso' : 'Egreso'} de ${fmt(amount)} registrado`, 'ok');
  });
}

// Detalle de cada renglón del corte (se abre al hacer clic): qué ventas, ingresos o egresos lo forman
const CASH_DETAIL = {
  sales: { title: 'Ventas en efectivo', sign: '+' },
  in: { title: 'Ingresos', sign: '+' },
  debt: { title: 'Abonos de deudas', sign: '+' },
  out: { title: 'Egresos', sign: '−' },
  refund: { title: 'Devoluciones en efectivo', sign: '−' },
  'in+': { title: 'Ingresos y abonos de deudas', sign: '+' },
  'out+': { title: 'Egresos y devoluciones', sign: '−' },
};
function cashDetailRows(sess, sum, key) {
  if (key === 'sales') {
    return S.sales.filter((s) => s.session_id === sess.id && usesMethod(s, 'cash')).sort(byDate)
      .map((s) => ({ at: s.created_at, what: `Venta ${s.folio}${s.payment_method === 'split' ? ` (pago dividido, total ${fmt(s.total)})` : ''}${s.status === 'cancelled' ? ' (cancelada después; su devolución está en egresos)' : ''}`, detail: s.items.slice(0, 3).map((i) => `${qtyLabel(i)} × ${i.name}`).join(', ') + (s.items.length > 3 ? ` y ${s.items.length - 3} más` : ''), who: s.seller, amount: paidWith(s, 'cash') }));
  }
  if (key === 'in+' || key === 'out+') {
    const t = key === 'in+' ? 'in' : 'out';
    return sum.moves.filter((m) => m.type === t).map((m) => ({ at: m.created_at, what: m.reason || '(sin concepto)', detail: { debt: 'Abono de deuda', refund: 'Devolución', purchase: 'Pago de compra', tortilla: 'Pago de tortilla' }[m.kind] || '', who: m.user_name, amount: m.amount }));
  }
  const pick = { in: (m) => m.type === 'in' && m.kind !== 'debt', debt: (m) => m.type === 'in' && m.kind === 'debt', out: (m) => m.type === 'out' && m.kind !== 'refund', refund: (m) => m.type === 'out' && m.kind === 'refund' }[key];
  return sum.moves.filter(pick).map((m) => ({ at: m.created_at, what: m.reason || '(sin concepto)', detail: { purchase: 'Pago de compra', tortilla: 'Pago de tortilla' }[m.kind] || '', who: m.user_name, amount: m.amount }));
}
function cashDetailHtml(sess, sum, key) {
  const d = CASH_DETAIL[key];
  const rows = cashDetailRows(sess, sum, key);
  const total = r2(rows.reduce((t, r) => t + Number(r.amount), 0));
  return `<div class="cut-detail-head"><b>${d.title}</b><span class="muted">${rows.length} movimiento${rows.length === 1 ? '' : 's'} · ${d.sign}${fmt(total)}</span><button class="btn sm ghost" data-cut-close>Ocultar</button></div>
    ${rows.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Hora</th><th>Concepto</th><th>Usuario</th><th class="r">Monto</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td><small>${dateTime(r.at)}</small></td><td>${esc(r.what)}${r.detail ? `<br><small class="muted">${esc(r.detail)}</small>` : ''}</td><td><small>${esc(r.who || '')}</small></td><td class="r ${d.sign === '+' ? 'pos' : 'neg'}">${d.sign}${fmt(r.amount)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">No hay movimientos.</p>'}`;
}
// Desglose de ingresos y egresos (uno por renglón) para la ventana de cierre
function cutBreakdownHtml(sum) {
  const g = cutGroups(sum);
  const groups = [['in', 'Ingresos', '+', sum.ins], ['debt', 'Abonos de deudas', '+', sum.debtIns], ['out', 'Egresos', '−', sum.outs], ['refund', 'Devoluciones', '−', sum.refunds]]
    .filter(([k]) => g[k].length || k === 'in' || k === 'out');
  return `<h3>Desglose de ingresos y egresos</h3>
    <div class="table-wrap"><table class="table compact"><thead><tr><th>Hora</th><th>Motivo</th><th>Usuario</th><th class="r">Monto</th></tr></thead>
    <tbody>${groups.map(([k, title, sign, total]) => `<tr class="cut-group"><td colspan="3"><b>${sign} ${title} (${g[k].length})</b></td><td class="r ${sign === '+' ? 'pos' : 'neg'}"><b>${sign}${fmt(total)}</b></td></tr>
      ${g[k].map((m) => `<tr><td><small>${dateTime(m.created_at)}</small></td><td>${esc(moveText(m))}</td><td><small>${esc(m.user_name || '')}</small></td><td class="r ${sign === '+' ? 'pos' : 'neg'}">${sign}${fmt(m.amount)}</td></tr>`).join('')
        || `<tr><td></td><td colspan="3" class="muted">Sin ${title.toLowerCase()}.</td></tr>`}`).join('')}</tbody></table></div>`;
}
// Renglones del corte que se pueden abrir para ver el detalle
function cutFact(key, label, amount, extra = '') {
  return `<button type="button" class="fact fact-link" data-cut="${key}" aria-expanded="false"><span>${label}</span><b>${fmt(amount)}</b><small class="muted">${extra || 'Ver detalle'} <i class="ic ic-arrow-down"></i></small></button>`;
}
function bindCutFacts(sess, sum, box) {
  const panel = $('[data-cut-panel]', box);
  const close = () => { panel.classList.add('hidden'); panel.innerHTML = ''; $$('[data-cut]', box).forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-expanded', 'false'); }); };
  $$('[data-cut]', box).forEach((b) => b.addEventListener('click', () => {
    const was = b.classList.contains('active');
    close();
    if (was) return;
    b.classList.add('active'); b.setAttribute('aria-expanded', 'true');
    panel.innerHTML = cashDetailHtml(sess, sum, b.dataset.cut);
    panel.classList.remove('hidden');
    $('[data-cut-close]', panel).addEventListener('click', () => { close(); b.focus(); });
  }));
}

function closeCashModal(sess = S.session) {
  if (!sess) return;
  const sum = sessionSummary(sess);
  openModal(`<h2><i class="ic ic-lock"></i> Corte y cierre de caja ${esc(sess.folio)}</h2>
    <div class="facts">
      <div class="fact"><span>Fondo inicial</span><b>${fmt(sess.opening_amount)}</b></div>
      ${cutFact('sales', '+ Ventas en efectivo', sum.cashSales, `${sum.by.cash?.n || 0} venta${(sum.by.cash?.n || 0) === 1 ? '' : 's'} · ver`)}
      ${cutFact('in', '+ Ingresos', sum.ins)}
      ${sum.debtIns ? cutFact('debt', '+ Abonos de deudas', sum.debtIns) : ''}
      ${cutFact('out', '− Egresos', sum.outs)}
      ${sum.refunds ? cutFact('refund', '− Devoluciones', sum.refunds) : ''}
      <div class="fact big"><span>= Efectivo esperado</span><b>${fmt(sum.expected)}</b></div>
    </div>
    <div class="cut-detail hidden" data-cut-panel></div>
    <p class="muted"><small>Haz clic en ventas, ingresos o egresos para ver de qué se forman.</small></p>
    ${cutBreakdownHtml(sum)}
    <details open><summary><b>Contar billetes y monedas</b> <small class="muted">(opcional)</small></summary>
      <div class="denoms">${DENOMS.map((d) => `<label><span class="row gap">${d >= 20 ? '<i class="ic ic-banknote"></i>' : '<i class="ic ic-coins"></i>'} ${fmt(d).replace('.00', '')}</span><input class="den num" data-d="${d}" inputmode="numeric" placeholder="0"></label>`).join('')}</div>
    </details>
    <label>Efectivo contado<input id="countAmt" inputmode="decimal" placeholder="0.00"></label>
    <p class="change" id="diffBox"></p>
    <label>Notas<input id="cutNotes" placeholder="Ej. se retiró efectivo para depósito"></label>
    <div class="row gap end wrap"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn danger" id="cutOk">Cerrar caja</button></div>`, { wide: true });
  bindCutFacts(sess, sum, $('#modal'));
  const upd = () => {
    const counted = num($('#countAmt').value);
    const diff = r2(counted - sum.expected);
    $('#diffBox').innerHTML = $('#countAmt').value === '' ? '' : diff === 0 ? '<span class="pos"><i class="ic ic-check"></i></span> <b>La caja cuadra</b>'
      : diff < 0 ? `<span class="neg"><i class="ic ic-arrow-down"></i></span> Faltante: <b class="neg">${fmt(-diff)}</b>` : `<span class="pos"><i class="ic ic-arrow-up"></i></span> Sobrante: <b class="pos">${fmt(diff)}</b>`;
  };
  $$('.den').forEach((el) => el.addEventListener('input', () => {
    $('#countAmt').value = r2($$('.den').reduce((t, x) => t + num(x.value) * Number(x.dataset.d), 0));
    upd();
  }));
  $('#countAmt').addEventListener('input', upd);
  $('#cutOk').addEventListener('click', async () => {
    if ($('#countAmt').value === '') return toast('Escribe el efectivo contado', 'err');
    const counted = r2(num($('#countAmt').value));
    const diff = r2(counted - sum.expected);
    if (diff !== 0 && !await ask(`Hay un ${diff < 0 ? 'faltante' : 'sobrante'} de ${fmt(Math.abs(diff))}. ¿Cerrar la caja así?`)) return;
    const closed = {
      ...sess, status: 'closed', closed_by: userName(), closed_at: new Date().toISOString(),
      counted_amount: counted, expected_amount: sum.expected, difference: diff, notes: $('#cutNotes').value.trim(),
      summary: { cash_sales: sum.cashSales, ins: sum.ins, debt_ins: sum.debtIns, outs: sum.outs, refunds: sum.refunds, by_method: sum.by, total_sales: sum.totalSales, count: sum.count, cancelled: sum.cancelled },
    };
    closeModal();
    await saveMany([['cash_sessions', closed]]);
    // Se muestra el corte; imprimirlo es opcional
    const html = corteHtml(closed, sessionSummary(closed));
    openModal(`<div class="center">${doneArt()}<h2>Caja cerrada</h2>
      <p class="change">${diff === 0 ? 'La caja cuadró' : `${diff < 0 ? 'Faltante' : 'Sobrante'}: <b>${fmt(Math.abs(diff))}</b>`}</p></div>
      ${html}
      <div class="row gap end"><button class="btn" id="cutPrint"><i class="ic ic-printer"></i> Imprimir corte</button><button class="btn primary" data-action="close">Listo</button></div>`);
    $('#cutPrint').addEventListener('click', () => printHtml(html));
  });
}

function viewCash() {
  const sess = S.session;
  const mineOnly = !can('reports');
  const mine = (x) => x.device_id === S.device.id || x.opened_by === userName() || x.closed_by === userName();
  const history = S.cashSessions.filter((x) => x.status === 'closed' && (!mineOnly || mine(x)))
    .sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at))).slice(0, 30);
  let body;
  if (!sess) {
    body = `<section class="card center"><div class="big-icon muted"><i class="ic ic-lock"></i></div><h3>La caja está cerrada</h3>
      <p class="muted">Ábrela con el fondo inicial para empezar a vender.</p>
      <button class="btn primary big" data-action="cash-open"><i class="ic ic-wallet"></i> Abrir caja</button></section>`;
  } else {
    const sum = sessionSummary(sess);
    const others = (S.otherOpen || []).map((o) => `<div class="warn row gap wrap"><span class="grow"><i class="ic ic-lock"></i> También quedó abierta la caja <b>${esc(o.folio)}</b> (por ${esc(o.opened_by)} · ${dateTime(o.opened_at)}), probablemente porque se abrió sin internet en otro dispositivo. Las ventas nuevas van a ${esc(sess.folio)}.</span>
      <button class="btn sm" data-action="cash-view" data-id="${o.id}">Ver</button>${can('cash_cut') ? `<button class="btn sm danger" data-action="cash-close-other" data-id="${o.id}">Hacer su corte</button>` : ''}</div>`).join('');
    body = `${others}<section class="card">
      <div class="page-head"><div><h3 style="margin:0">Caja ${esc(sess.folio)} abierta</h3><small class="muted">por ${esc(sess.opened_by)} · ${dateTime(sess.opened_at)}${sess.device_id !== S.device.id ? ' · abierta en otro dispositivo' : ''}</small></div>
        <div class="row gap wrap">
          ${can('cash_moves') ? '<button class="btn" data-action="cash-in"><i class="ic ic-plus-circle"></i> Ingreso</button><button class="btn" data-action="cash-out"><i class="ic ic-minus-circle"></i> Egreso</button>' : ''}
          ${can('cash_cut') ? '<button class="btn" data-action="cash-x"><i class="ic ic-receipt"></i> Corte parcial</button><button class="btn danger" data-action="cash-close"><i class="ic ic-lock"></i> Corte y cierre</button>' : ''}
        </div></div>
      <div class="stats">
        <div class="stat"><span>Efectivo esperado en caja</span><b>${fmt(sum.expected)}</b></div>
        <div class="stat"><span>Fondo inicial</span><b>${fmt(sess.opening_amount)}</b></div>
        <button type="button" class="stat stat-link" data-cut="sales"><span>Ventas en efectivo</span><b>${fmt(sum.cashSales)}</b><small class="muted">${sum.by.cash?.n || 0} ventas · ver detalle</small></button>
        <button type="button" class="stat stat-link" data-cut="in+"><span>Ingresos${sum.debtIns ? ' y abonos' : ''}</span><b class="pos">+${fmt(sum.ins + sum.debtIns)}</b><small class="muted">ver detalle</small></button>
        <button type="button" class="stat stat-link" data-cut="out+"><span>Egresos${sum.refunds ? ' y devoluciones' : ''}</span><b class="neg">−${fmt(sum.outs + sum.refunds)}</b><small class="muted">ver detalle</small></button>
        <div class="stat"><span>Tarjeta y transferencia</span><b>${fmt((sum.by.mp_point?.total || 0) + (sum.by.card_other?.total || 0) + (sum.by.transfer?.total || 0))}</b></div>
      </div>
      <div class="cut-detail hidden" data-cut-panel></div>
      <h3>Movimientos de efectivo</h3>
      <div class="table-wrap"><table class="table compact"><thead><tr><th>Hora</th><th>Tipo</th><th>Motivo</th><th>Usuario</th><th class="r">Monto</th></tr></thead>
      <tbody>${sum.moves.slice().reverse().map((m) => `<tr><td><small>${dateTime(m.created_at)}</small></td>
        <td>${m.type === 'in' ? (m.kind === 'debt' ? '<span class="mv mv-sale_return">Abono de deuda</span>' : '<span class="mv mv-purchase">Ingreso</span>') : m.kind === 'refund' ? '<span class="mv mv-sale_cancel">Devolución</span>' : m.kind === 'purchase' ? '<span class="mv mv-adjust">Pago de compra</span>' : m.kind === 'tortilla' ? '<span class="mv mv-adjust">Pago de tortilla</span>' : m.kind === 'expense' ? '<span class="mv mv-adjust">Gasto</span>' : '<span class="mv mv-sale">Egreso</span>'}</td>
        <td>${esc(m.reason)}</td><td><small>${esc(m.user_name || '')}</small></td>
        <td class="r ${m.type === 'in' ? 'pos' : 'neg'}">${m.type === 'in' ? '+' : '−'}${fmt(m.amount)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Sin ingresos ni egresos.</td></tr>'}</tbody></table></div>
    </section>`;
  }
  return `<div class="page"><div class="page-head"><h2>Caja</h2>${isAdmin() ? '<button class="btn" data-action="day-go"><i class="ic ic-calendar"></i> Resumen por día</button>' : ''}</div>${body}
    <section class="card"><h3>Cortes anteriores${mineOnly ? ' (tuyos)' : ''}</h3>
    <div class="table-wrap"><table class="table compact"><thead><tr><th>Corte</th><th>Cierre</th><th>Cerró</th><th class="r">Esperado</th><th class="r">Contado</th><th class="r">Diferencia</th><th></th></tr></thead>
    <tbody>${history.map((x) => `<tr><td>${esc(x.folio)}</td><td><small>${dateTime(x.closed_at)}</small></td><td><small>${esc(x.closed_by || '')}</small></td>
      <td class="r">${fmt(x.expected_amount)}</td><td class="r">${fmt(x.counted_amount)}</td>
      <td class="r ${x.difference < 0 ? 'neg' : x.difference > 0 ? 'pos' : ''}">${x.difference > 0 ? '+' : ''}${fmt(x.difference)}</td>
      <td class="r"><button class="btn sm" data-action="cash-view" data-id="${x.id}">Ver</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Aún no hay cortes.</td></tr>'}</tbody></table></div></section></div>`;
}

afterRender.cash = (main) => { if (S.session) bindCutFacts(S.session, sessionSummary(S.session), main); };
function cashViewModal(sess) {
  if (!sess) return;
  const html = corteHtml(sess, sessionSummary(sess));
  openModal(`${html}<div class="row gap end"><button class="btn ghost" data-action="close">Cerrar</button><button class="btn" id="cvPrint"><i class="ic ic-printer"></i> Reimprimir</button></div>`);
  $('#cvPrint').addEventListener('click', () => printHtml(html));
}

// ---------- FICHA DEL PRODUCTO ----------
const MOV_TYPE = { make: 'Fabricar', count: 'Conteo rápido', tortilla: 'Tortilla recibida', sale: 'Venta', sale_cancel: 'Cancelación de venta', sale_return: 'Devolución', purchase: 'Compra', adjust: 'Ajuste', import: 'Importación', initial: 'Existencia inicial' };
const CHANGE_SOURCE = { manual: 'Edición manual', purchase: 'Compra', ai_ticket: 'Ticket con IA', import: 'Importación', baseline: 'Valor al iniciar el historial' };
const FIELD_LABEL = { price: 'Precio de venta', cost: 'Costo' };
const byDate = (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

function productHistory(p) {
  let bal = 0;
  const moves = S.movements.filter((m) => m.product_id === p.id).sort(byDate)
    .map((m) => { bal = r2(bal + Number(m.qty)); return { ...m, balance: bal }; }).reverse();
  const showCost = can('see_costs');
  const changes = S.changes.filter((c) => c.product_id === p.id && (showCost || c.field === 'price')).sort(byDate).reverse();
  return { moves, changes, showCost };
}

function productCard(p, tab = 'stock', limit = 100) {
  if (!p) return;
  const { moves, changes, showCost } = productHistory(p);
  const st = stockOf(p.id);
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const sold30 = r2(-moves.filter((m) => m.created_at >= since && (m.type === 'sale' || m.type === 'sale_cancel' || m.type === 'sale_return')).reduce((s, m) => s + Number(m.qty), 0));
  const lastSale = moves.find((m) => m.type === 'sale');
  const lastBuy = moves.find((m) => m.type === 'purchase');
  // Margen sobre el costo: (precio − costo) ÷ costo
  const margin = Number(p.price) > 0 && Number(p.cost) > 0 ? ((p.price - p.cost) / p.cost) * 100 : null;
  const pct = (a, b) => (a ? `${b >= a ? '+' : ''}${(((b - a) / a) * 100).toFixed(1)}%` : '');
  const fact = (label, value, cls = '') => `<div class="fact"><span>${label}</span><b class="${cls}">${value}</b></div>`;

  const stockTable = `<div class="table-wrap"><table class="table compact">
    <thead><tr><th>Fecha</th><th>Movimiento</th><th class="r">Cantidad</th><th class="r">Existencia</th><th>Usuario</th><th>Detalle</th></tr></thead>
    <tbody>${moves.slice(0, limit).map((m) => `<tr>
      <td><small>${dateTime(m.created_at)}</small></td>
      <td><span class="mv mv-${m.type}">${MOV_TYPE[m.type] || esc(m.type)}</span></td>
      <td class="r ${m.qty < 0 ? 'neg' : 'pos'}">${m.qty > 0 ? '+' : ''}${m.qty}</td>
      <td class="r"><b>${m.balance}</b></td>
      <td><small>${esc(m.user_name || '—')}</small></td>
      <td><small>${esc(m.note || '')}</small>${(m.type === 'sale' || m.type === 'sale_cancel' || m.type === 'sale_return') && m.ref_id && (can('reports') || canReturn()) ? ` <button class="btn sm ghost" data-action="sale-open" data-id="${m.ref_id}">Ver venta</button>` : ''}${m.type === 'purchase' && m.ref_id && can('purchases') ? ` <button class="btn sm ghost" data-po="${m.ref_id}">Ver orden</button>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">Sin movimientos de existencia.</td></tr>'}</tbody></table></div>
    ${moves.length > limit ? `<button class="btn sm" id="pcMore">Ver más (${moves.length - limit} restantes)</button>` : ''}`;

  // Órdenes de compra donde aparece este producto
  const buys = S.pos.filter((o) => o.status !== 'cancelled' && (o.items || []).some((i) => i.product_id === p.id)).map((o) => {
    const lines = o.items.filter((i) => i.product_id === p.id);
    const qty = r2(lines.reduce((t, i) => t + num(i.qty), 0));
    const amount = r2(lines.reduce((t, i) => t + num(i.qty) * netCost(o, i), 0));
    return { o, qty, cost: qty ? r2(amount / qty) : 0, amount, date: o.received_at || o.created_at };
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const buysTable = `<div class="table-wrap"><table class="table compact">
    <thead><tr><th>Fecha</th><th>Orden</th><th>Proveedor</th><th>Estado</th><th class="r">Cantidad</th>${showCost ? '<th class="r">Costo unit.</th><th class="r">Importe</th>' : ''}<th></th></tr></thead>
    <tbody>${buys.slice(0, limit).map((b) => `<tr>
      <td><small>${dateTime(b.date)}</small></td>
      <td>${esc(b.o.folio)}${b.o.source === 'ai_ticket' ? ' <span title="Desde ticket con IA"><i class="ic ic-sparkles"></i></span>' : ''}${num(b.o.discount_amount) && b.o.discount_prorate !== false ? ` <small class="badge sent" title="El costo ya incluye el descuento global de la orden">desc. ${esc(discLabel(b.o))}</small>` : ''}${num(b.o.tax_amount) && b.o.tax_prorate !== false ? ` <small class="badge sent" title="El costo ya incluye los impuestos de la orden">imp. ${esc(taxLabel(b.o))}</small>` : ''}</td>
      <td>${esc(b.o.supplier_name || '—')}</td>
      <td><span class="badge ${b.o.status}">${PO_STATUS[b.o.status]}</span></td>
      <td class="r">${b.qty}</td>${showCost ? `<td class="r">${fmt(b.cost)}</td><td class="r">${fmt(b.amount)}</td>` : ''}
      <td class="r">${can('purchases') ? `<button class="btn sm" data-po="${b.o.id}">Ver orden</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="${showCost ? 8 : 6}" class="muted">Este producto no aparece en ninguna orden de compra.</td></tr>`}</tbody></table></div>`;

  const priceTable = `<div class="table-wrap"><table class="table compact">
    <thead><tr><th>Fecha</th><th>Dato</th><th class="r">Antes</th><th class="r">Después</th><th class="r">Cambio</th><th>Origen</th><th>Usuario</th></tr></thead>
    <tbody>${changes.slice(0, limit).map((c) => `<tr>
      <td><small>${dateTime(c.created_at)}</small></td>
      <td>${FIELD_LABEL[c.field] || esc(c.field)}</td>
      <td class="r">${c.old_value === null ? '—' : fmt(c.old_value)}</td>
      <td class="r"><b>${fmt(c.new_value)}</b></td>
      <td class="r ${c.old_value !== null && c.new_value > c.old_value ? 'pos' : c.old_value !== null && c.new_value < c.old_value ? 'neg' : ''}">${c.old_value === null ? '' : pct(Number(c.old_value), Number(c.new_value))}</td>
      <td><small>${CHANGE_SOURCE[c.source] || esc(c.source)}${c.note && c.source !== 'baseline' ? ` · ${esc(c.note)}` : ''}</small>${(c.source === 'purchase' || c.source === 'ai_ticket') && c.ref_id && can('purchases') ? ` <button class="btn sm ghost" data-po="${c.ref_id}">Ver orden</button>` : ''}</td>
      <td><small>${esc(c.user_name || '—')}</small></td>
    </tr>`).join('') || '<tr><td colspan="7" class="muted">Sin cambios registrados.</td></tr>'}</tbody></table></div>
    ${changes.length > limit ? `<button class="btn sm" id="pcMore">Ver más (${changes.length - limit} restantes)</button>` : ''}`;

  openModal(`<div class="row gap wrap">${imgTag(p, 'card-img')}<h2 class="grow">${esc(p.name)} ${p.is_favorite ? '<span class="pin-inline"><i class="ic ic-star-fill"></i></span>' : ''} ${p.active === false ? '<span class="badge cancelled">Inactivo</span>' : ''}</h2></div>
    <p class="muted">${[p.category, p.sku && `SKU ${p.sku}`, p.barcode && `Código ${p.barcode}`, altCodes(p).length && `Otros códigos ${altCodes(p).join(', ')}`, p.ext_code && `MP ${p.ext_code}`].filter(Boolean).map(esc).join(' · ') || 'Sin categoría ni códigos'}</p>
    <div class="facts">
      ${fact('Existencia', S.tracked.has(p.id) ? `${st} ${esc(p.unit || 'pz')}` : noStock(p) ? 'No maneja' : 'Sin control', isLow(p) ? 'low' : '')}
      ${noStock(p) ? '' : fact('Mínimo', `${p.min_stock || 0} ${esc(p.unit || 'pz')}`)}
      ${fact('Precio de venta', fmt(p.price))}
      ${showCost ? fact('Costo', fmt(p.cost)) : ''}
      ${showCost ? fact('Margen', margin === null ? '—' : `${margin.toFixed(1)}%`, margin !== null && margin < 30 ? 'low' : '') : ''}
      ${fact('Vendidos (30 días)', `${sold30} ${esc(p.unit || 'pz')}`)}
      ${fact('Última venta', lastSale ? dateTime(lastSale.created_at) : '—')}
      ${fact('Última compra', lastBuy ? dateTime(lastBuy.created_at) : '—')}
    </div>
    <div class="tabs">
      <button class="tab ${tab === 'stock' ? 'active' : ''}" data-tab="stock"><i class="ic ic-box"></i> Existencias <small>(${moves.length})</small></button>
      <button class="tab ${tab === 'buys' ? 'active' : ''}" data-tab="buys"><i class="ic ic-receipt"></i> Compras <small>(${buys.length})</small></button>
      <button class="tab ${tab === 'price' ? 'active' : ''}" data-tab="price"><i class="ic ic-tag"></i> ${showCost ? 'Precio y costo' : 'Precio'} <small>(${changes.length})</small></button>
    </div>
    ${tab === 'stock' ? stockTable : tab === 'buys' ? buysTable : priceTable}
    <div class="row gap end wrap">
      <button class="btn" id="pcCsv"><i class="ic ic-download"></i> Exportar historial</button>
      ${can('stock_adjust') && !noStock(p) ? '<button class="btn" id="pcAdjust">Ajustar existencia</button>' : ''}
      ${can('products_edit') ? '<button class="btn primary" id="pcEdit">Editar producto</button>' : ''}
    </div>`, { wide: true });
  $$('.tab').forEach((b) => b.addEventListener('click', () => productCard(p, b.dataset.tab)));
  $$('[data-po]').forEach((b) => b.addEventListener('click', () => {
    const o = S.pos.find((x) => x.id === b.dataset.po);
    if (!o) return toast('Esa orden de compra ya no existe', 'err');
    poModal(o, { back: () => productCard(product(p.id) || p, tab), highlight: p.id });
  }));
  $('#pcMore')?.addEventListener('click', () => productCard(p, tab, limit + 300));
  const back = () => productCard(product(p.id) || p, tab);
  $('#pcEdit')?.addEventListener('click', () => productModal(p, { onSaved: back }));
  $('#pcAdjust')?.addEventListener('click', () => stockAdjustModal(p, back));
  $('#pcCsv').addEventListener('click', () => {
    const rows = [['fecha', 'tipo', 'dato', 'cantidad', 'existencia_resultante', 'antes', 'despues', 'usuario', 'detalle']];
    for (const m of [...moves].reverse()) rows.push([m.created_at, MOV_TYPE[m.type] || m.type, 'Existencia', m.qty, m.balance, '', '', m.user_name || '', m.note || '']);
    for (const c of [...changes].reverse()) rows.push([c.created_at, CHANGE_SOURCE[c.source] || c.source, FIELD_LABEL[c.field] || c.field, '', '', c.old_value ?? '', c.new_value, c.user_name || '', c.note || '']);
    const body = [rows[0], ...rows.slice(1).sort((a, b) => String(a[0]).localeCompare(String(b[0])))];
    const csv = body.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    download(`historial-${p.name.replace(/[^\w-]+/g, '_').slice(0, 40)}.csv`, `﻿${csv}`, 'text/csv');
  });
}

// ---------- COMPRAS ----------
// Tickets que llegaron por Telegram (tabla purchase_inbox, foto en el bucket privado ticket-photos).
// Se analizan con la IA igual que una foto tomada aquí; la orden que se crea guarda la foto (ticket_photo).
// Las fotos se borran solas en el servidor: 30 días si no se usan, 90 días si ya son de una orden.
const TICKET_BUCKET = 'ticket-photos';
const inboxNew = () => (S.inbox || []).filter((t) => t.status === 'new' && t.photo_path);
// Ticket en PDF (llega por Telegram como archivo o se elige en la app)
const isPdfPath = (path) => /\.pdf$/i.test(String(path || ''));
const ticketBlobs = new Map(); // ruta → Blob ya descargado
async function ticketBlob(path) {
  if (!ticketBlobs.has(path)) ticketBlobs.set(path, await sync.privateFile(TICKET_BUCKET, path));
  return ticketBlobs.get(path);
}
function viewInbox() {
  if (!(can('purchases') || can('ai_tickets'))) return '';
  const list = inboxNew();
  if (!list.length) return '';
  return `<section class="card inbox"><h3><i class="ic ic-camera"></i> Tickets recibidos por Telegram <span class="badge sent">${list.length}</span></h3>
    <div class="inbox-list">${list.map((t) => `<div class="inbox-item">
      ${isPdfPath(t.photo_path) ? `<button class="inbox-thumb ok inbox-pdf" data-tk-view="${t.id}" title="Ver el PDF"><i class="ic ic-file"></i><small>PDF</small></button>`
        : `<button class="inbox-thumb" data-tk-view="${t.id}" title="Ver la foto"><img data-tk-img="${esc(t.photo_path)}" alt=""><span class="spinner"></span></button>`}
      <div class="grow"><b>${esc(t.sender_name || 'Telegram')}</b><br><small class="muted">${dateTime(t.created_at)}</small>${t.caption ? `<br><small>${esc(t.caption)}</small>` : ''}</div>
      <div class="row gap wrap">${can('ai_tickets') ? `<button class="btn sm accent" data-tk-ai="${t.id}"><i class="ic ic-sparkles"></i> Analizar</button>` : ''}<button class="btn sm ghost" data-tk-drop="${t.id}">Descartar</button></div>
    </div>`).join('')}</div>
    <p class="muted"><small>Las fotos que no se usen se borran solas a los 30 días; las de una orden, a los 90.</small></p>
  </section>`;
}
function fillInboxThumbs(main) {
  $$('[data-tk-img]', main).forEach(async (img) => {
    try { img.src = URL.createObjectURL(await ticketBlob(img.dataset.tkImg)); img.parentElement.classList.add('ok'); } catch { img.parentElement.classList.add('err'); img.parentElement.title = 'No se pudo cargar la foto'; }
  });
  const item = (id) => (S.inbox || []).find((t) => t.id === id);
  $$('[data-tk-view]', main).forEach((b) => b.addEventListener('click', async () => {
    const t = item(b.dataset.tkView);
    try { window.open(URL.createObjectURL(await ticketBlob(t.photo_path)), '_blank'); } catch (e) { toast(e.message, 'err'); }
  }));
  $$('[data-tk-ai]', main).forEach((b) => b.addEventListener('click', () => { const t = item(b.dataset.tkAi); if (t) ticketAIModal({ inbox: t }); }));
  $$('[data-tk-drop]', main).forEach((b) => b.addEventListener('click', async () => {
    const t = item(b.dataset.tkDrop);
    if (!t || !await ask('¿Descartar este ticket? Su foto se borrará automáticamente más adelante.')) return;
    try { await saveMany([['purchase_inbox', { ...t, status: 'discarded' }]]); toast('Ticket descartado', 'ok'); } catch (e) { if (!(e instanceof PreviewBlocked)) toast(e.message, 'err'); }
  }));
}
// ---------- lista de Compras y Gastos ----------
// Órdenes de compra y gastos en una sola lista, del más reciente al más viejo. Se filtra por tipo, por proveedor
// y por producto (nombre, clave o código; en los gastos busca en la categoría, el concepto y las notas).
const EXP_PAY = { cash_box: 'Efectivo de la caja', cash: 'Efectivo (fuera de la caja)', transfer: 'Transferencia', card: 'Tarjeta', other: 'Otro' };
const EXP_CATS = ['Renta', 'Luz', 'Agua', 'Gas', 'Teléfono e internet', 'Sueldos', 'Limpieza', 'Bolsas y empaque', 'Mantenimiento y reparaciones', 'Transporte y gasolina', 'Impuestos y trámites', 'Comisiones bancarias', 'Otros'];
const expCats = () => [...new Set([...EXP_CATS, ...S.expenses.map((e) => e.category).filter(Boolean)])];
const dayFmt = (ds) => { const [y, m, d] = String(ds || '').split('-').map(Number); return y ? new Date(y, m - 1, d).toLocaleDateString('es-MX', { dateStyle: 'short' }) : ''; };
// Para ordenar: el gasto se ubica en su fecha (a la hora en que se capturó si fue el mismo día)
function expenseTime(e) {
  const [y, m, d] = String(e.expense_date || '').split('-').map(Number);
  const at = Date.parse(e.created_at || '') || 0;
  if (!y) return at;
  return ymd(new Date(at)) === e.expense_date ? at : new Date(y, m - 1, d, 12).getTime();
}
// Renglones de una orden que coinciden con lo buscado (q ya normalizado)
function poMatchLines(o, q) {
  if (!q) return [];
  return (o.items || []).filter((i) => {
    if (isIgnoredLine(i)) return false;
    const p = product(i.product_id);
    return [p?.name, p?.sku, ...codesOf(p), i.name, i.ticket_name].some((v) => v && norm(v).includes(q));
  });
}
const matchLinesHtml = (o, q) => {
  const lines = poMatchLines(o, q);
  return lines.length ? `<br><small class="muted">${lines.slice(0, 4).map((i) => `${esc(String(r2(num(i.qty))))} × ${esc(product(i.product_id)?.name || i.name || '')} a ${fmt(i.cost)}`).join('<br>')}${lines.length > 4 ? `<br>y ${lines.length - 4} más` : ''}</small>` : '';
};
const supMatches = (rec, sup) => rec.supplier_id === sup.id || (!rec.supplier_id && !!rec.supplier_name && norm(rec.supplier_name) === norm(sup.name));
function purchaseRows() {
  const f = S.purchFilter;
  const q = norm(f.q.trim());
  const sup = f.sup ? S.suppliers.find((x) => x.id === f.sup) : null;
  const rows = [];
  if (f.type !== 'exp') {
    for (const o of S.pos) {
      if (sup && !supMatches(o, sup)) continue;
      if (q && !norm(o.folio).includes(q) && !poMatchLines(o, q).length) continue;
      rows.push({ kind: 'po', rec: o, t: Date.parse(o.created_at || '') || 0 });
    }
  }
  if (f.type !== 'po' && can('purchases')) {
    for (const e of S.expenses) {
      if (sup && !supMatches(e, sup)) continue;
      if (q && ![e.folio, e.category, e.description, e.notes, e.supplier_name].some((v) => v && norm(v).includes(q))) continue;
      rows.push({ kind: 'exp', rec: e, t: expenseTime(e) });
    }
  }
  return rows.sort((a, b) => b.t - a.t);
}
function viewPurchases() {
  const f = S.purchFilter;
  const q = norm(f.q.trim());
  const filtered = !!(q || f.sup || f.type !== 'all');
  const rows = purchaseRows();
  const shown = rows.slice(0, S.purchLimit);
  const poTotal = r2(rows.filter((r) => r.kind === 'po' && r.rec.status !== 'cancelled').reduce((t, r) => t + num(r.rec.total), 0));
  const expTotal = r2(rows.filter((r) => r.kind === 'exp').reduce((t, r) => t + num(r.rec.amount), 0));
  const nPo = rows.filter((r) => r.kind === 'po').length;
  const nExp = rows.length - nPo;
  const empty = filtered ? 'Nada coincide con la búsqueda.' : 'Aún no hay órdenes de compra ni gastos.';
  return `<div class="page">
    <div class="page-head"><h2>Compras y Gastos</h2>
      <div class="row gap wrap">
        ${can('purchases') ? '<button class="btn primary" data-action="po-new">+ Nueva orden</button><button class="btn primary" data-action="exp-new"><i class="ic ic-wallet"></i> + Gasto</button>' : ''}
        ${can('ai_tickets') ? '<button class="btn accent" data-action="ticket-ai"><i class="ic ic-sparkles"></i> Analizar ticket con IA</button>' : ''}
        ${can('purchases') ? '<button class="btn" data-action="visit-orders"><i class="ic ic-truck"></i> Pedidos por proveedor</button><button class="btn" data-action="po-suggest">Existencia baja</button><button class="btn" data-action="suppliers">Proveedores</button>' : ''}
      </div></div>
    ${viewInbox()}
    ${ordersNoSupplier().length ? `<div class="warn row gap wrap"><span class="grow"><i class="ic ic-alert"></i> <b>${ordersNoSupplier().length} orden(es) sin proveedor.</b></span><button class="btn sm" data-action="po-nosup">Ponerles proveedor</button></div>` : ''}
    ${pendingCount() && seesPending() ? `<div class="warn row gap wrap"><span class="grow"><i class="ic ic-alert"></i> <b>${pendingCount()} producto(s) pendiente(s) de dar de alta</b> en ${pendingOrders().length} orden(es) creada(s) desde tickets: ${pendingOrders().map((o) => esc(o.folio)).join(', ')}.</span>${pendingOrders().length === 1 ? `<button class="btn sm primary" data-action="po-open" data-id="${pendingOrders()[0].id}">Resolver</button>` : ''}</div>` : ''}
    <div class="row gap wrap purch-filters">
      ${can('purchases') ? `<select id="pfType" title="Qué mostrar">${[['all', 'Compras y gastos'], ['po', 'Solo órdenes de compra'], ['exp', 'Solo gastos']].map(([v, l]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}
      <select id="pfSup" title="Proveedor"><option value="">Todos los proveedores</option>${S.suppliers.map((s) => `<option value="${s.id}" ${s.id === f.sup ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      <input id="pfSearch" class="grow" type="search" placeholder="Buscar producto, código, folio o concepto…" title="Producto (nombre, clave o código de barras), folio, o categoría y concepto del gasto" value="${esc(f.q)}">
      ${filtered ? '<button class="btn ghost" id="pfClear">Quitar filtros</button>' : ''}
    </div>
    ${filtered && rows.length ? `<p class="muted"><small>${nPo ? `${nPo} orden${nPo === 1 ? '' : 'es'} de compra (${fmt(poTotal)}${S.pos.some((o) => o.status === 'cancelled') ? ', sin contar canceladas' : ''})` : ''}${nPo && nExp ? ' · ' : ''}${nExp ? `${nExp} gasto${nExp === 1 ? '' : 's'} (${fmt(expTotal)})` : ''}${q && nPo ? ' · bajo el proveedor se ven los productos que coinciden' : ''}</small></p>` : ''}
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Folio</th><th>Proveedor / concepto</th><th>Fecha</th><th>Estado</th><th class="r">Total</th><th></th></tr></thead>
      <tbody>${shown.map(({ kind, rec }) => (kind === 'po' ? ((o) => `<tr>
        <td>${esc(o.folio)}${o.source === 'ai_ticket' ? ' <span title="Creada desde ticket con IA"><i class="ic ic-sparkles"></i></span>' : ''}${o.edited_at ? ` <span class="badge" title="Editada el ${esc(dateTime(o.edited_at))}${o.edited_by ? ` por ${esc(o.edited_by)}` : ''}">Editada</span>` : ''}${pendingLines(o).length && (o.status === 'draft' || o.status === 'sent') ? ` <span class="badge pend">${pendingLines(o).length} pendiente(s)</span>` : ''}</td>
        <td>${o.supplier_name ? esc(o.supplier_name) : '<span class="badge pend">Sin proveedor</span>'}${matchLinesHtml(o, q)}</td><td>${dateTime(o.created_at)}</td>
        <td><span class="badge ${o.status}">${PO_STATUS[o.status]}</span>${isAdmin() && o.status === 'received' ? marginSummaryBtn(o) : ''}</td>
        <td class="r">${fmt(o.total)}${num(o.discount_amount) ? `<br><small class="muted">desc. ${esc(discLabel(o))}</small>` : ''}${num(o.tax_amount) ? `<br><small class="muted">imp. ${esc(taxLabel(o))}</small>` : ''}</td>
        <td class="r">${can('purchases') ? `<button class="btn sm" data-action="po-open" data-id="${o.id}">Abrir</button>` : ''}</td></tr>`)(rec) : expenseRow(rec))).join('') || `<tr><td colspan="6" class="muted">${empty}</td></tr>`}</tbody>
    </table></div>
    ${rows.length > shown.length ? `<div class="row center"><button class="btn" id="pfMore">Mostrar más (${rows.length - shown.length})</button></div>` : ''}
  </div>`;
}
function expenseRow(e) {
  return `<tr>
    <td>${esc(e.folio)} <span class="badge exp">Gasto</span>${e.edited_at ? ` <span class="badge" title="Editado el ${esc(dateTime(e.edited_at))}${e.edited_by ? ` por ${esc(e.edited_by)}` : ''}">Editado</span>` : ''}</td>
    <td>${esc(e.category || 'Gasto')}${e.description ? ` · ${esc(e.description)}` : ''}${e.supplier_name ? `<br><small class="muted">${esc(e.supplier_name)}</small>` : ''}</td>
    <td>${esc(dayFmt(e.expense_date))}</td>
    <td><small>${esc(EXP_PAY[e.payment_method] || e.payment_method || '')}</small></td>
    <td class="r">${fmt(e.amount)}</td>
    <td class="r"><button class="btn sm" data-action="exp-open" data-id="${e.id}">Abrir</button></td></tr>`;
}

afterRender.purchases = (main) => {
  fillInboxThumbs(main);
  $$('[data-lm]', main).forEach((b) => b.addEventListener('click', () => { const o = S.pos.find((x) => x.id === b.dataset.lm); if (o) lowMarginModal(o); }));
  const set = (k, v) => { S.purchFilter[k] = v; S.purchLimit = 100; render(); };
  $('#pfType', main)?.addEventListener('change', (e) => set('type', e.target.value));
  $('#pfSup', main).addEventListener('change', (e) => set('sup', e.target.value));
  $('#pfClear', main)?.addEventListener('click', () => { S.purchFilter = { q: '', sup: '', type: 'all' }; S.purchLimit = 100; render(); });
  $('#pfMore', main)?.addEventListener('click', () => { S.purchLimit += 100; render(); });
  const inp = $('#pfSearch', main);
  inp.addEventListener('input', () => { S.purchFilter.q = inp.value; S.purchLimit = 100; const pos = inp.selectionStart; render(); const n = $('#pfSearch'); n.focus(); n.setSelectionRange(pos, pos); });
};

// ---------- GASTOS ----------
// Lo que no es mercancía (renta, luz, sueldos…). No toca el inventario. Si se paga con efectivo de la caja se
// registra el egreso (cash_movements kind 'expense'). Lo registra quien tiene permiso de Compras; corregirlo:
// el administrador siempre y los demás solo el mismo día; eliminarlo, solo el administrador.
const canEditExpense = (e) => isAdmin() || (can('purchases') && !!e.created_at && ymd(new Date(e.created_at)) === ymd(new Date()));
function expenseModal(exp, draft) {
  const isNew = !exp;
  const e = draft || (exp ? { ...exp } : { id: uuid(), folio: '', expense_date: ymd(new Date()), category: '', description: '', amount: '', supplier_id: '', supplier_name: '', payment_method: '', cash_paid: 0, cash_session_id: null, notes: '' });
  const locked = !isNew && !canEditExpense(exp);
  const oldCash = isNew ? 0 : num(exp.cash_paid);
  // El pago de caja solo se puede cambiar si salió de la caja que sigue abierta
  const paidSess = oldCash > 0 ? S.cashSessions.find((x) => x.id === exp.cash_session_id) : null;
  const cashFixed = oldCash > 0 && exp.cash_session_id !== S.session?.id;
  const dis = locked ? 'disabled' : '';
  openModal(`<h2><i class="ic ic-wallet"></i> ${isNew ? 'Nuevo gasto' : `Gasto ${esc(exp.folio)}`}</h2>
    ${isNew ? '<p class="muted"><small>Para lo que no es mercancía: renta, luz, sueldos, limpieza… No suma nada al inventario.</small></p>' : `<p class="muted"><small>Registrado el ${esc(dateTime(exp.created_at))}${exp.user_name ? ` por ${esc(exp.user_name)}` : ''}${exp.edited_at ? ` · editado el ${esc(dateTime(exp.edited_at))}${exp.edited_by ? ` por ${esc(exp.edited_by)}` : ''}` : ''}</small></p>`}
    <form id="exForm" class="form-grid">
      <label>Categoría<input name="category" list="exCats" value="${esc(e.category)}" autocomplete="off" placeholder="Renta, luz, sueldos…" ${dis}></label>
      <datalist id="exCats">${expCats().map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <label>Fecha<input name="expense_date" type="date" value="${esc(e.expense_date)}" max="${ymd(new Date())}" ${dis}></label>
      <label class="span2">Concepto<input name="description" value="${esc(e.description)}" autocomplete="off" placeholder="p. ej. Recibo de luz de noviembre" ${dis}></label>
      <label>Monto<input name="amount" class="num" inputmode="decimal" value="${e.amount === '' ? '' : esc(String(e.amount))}" placeholder="0.00" ${dis}></label>
      <label>Proveedor<select name="supplier_id" ${dis}>${supplierOptions(e.supplier_id, e.supplier_name)}</select></label>
      <label class="span2">Forma de pago<select name="payment_method" ${dis || (cashFixed ? 'disabled' : '')}><option value="">— Elige —</option>${Object.entries(EXP_PAY).map(([k, l]) => `<option value="${k}" ${e.payment_method === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="span2">Notas<input name="notes" value="${esc(e.notes || '')}" ${dis}></label>
    </form>
    <p class="muted" id="exCashInfo"></p>
    ${locked ? '<p class="muted"><small><i class="ic ic-lock"></i> Ya pasó el día en que se registró: solo el administrador puede corregirlo.</small></p>' : ''}
    <div class="row gap end wrap">${!isNew && isAdmin() ? '<button class="btn danger ghost" id="exDel">Eliminar</button><span class="grow"></span>' : ''}<button class="btn ghost" data-action="close">${locked ? 'Cerrar' : 'Cancelar'}</button>${locked ? '' : `<button class="btn primary" id="exSave">${isNew ? 'Registrar gasto' : 'Guardar cambios'}</button>`}</div>`);
  const form = $('#exForm');
  const read = () => { const f = Object.fromEntries(new FormData(form)); if (cashFixed) f.payment_method = exp.payment_method; return Object.assign(e, f); };
  const info = () => {
    const box = $('#exCashInfo');
    const m = cashFixed ? exp.payment_method : form.payment_method.value;
    if (cashFixed) box.innerHTML = `<small><i class="ic ic-lock"></i> Se pagaron ${fmt(oldCash)} con efectivo de la caja ${esc(paidSess?.folio || '')}, que ya se cerró: el monto y la forma de pago ya no se pueden cambiar.</small>`;
    else if (m === 'cash_box') box.innerHTML = S.session ? `<small>Se registra un egreso en la caja ${esc(S.session.folio)} · efectivo esperado ${fmt(sessionSummary(S.session).expected)}</small>` : '<small class="low"><i class="ic ic-lock"></i> La caja está cerrada: para pagar con efectivo de la caja primero hay que abrirla.</small>';
    else box.innerHTML = '';
  };
  info();
  form.payment_method.addEventListener('change', info);
  if (cashFixed) form.amount.disabled = true;
  form.supplier_id.addEventListener('change', (ev) => {
    if (ev.target.value !== '__new') return;
    read(); e.supplier_id = '';
    supplierModal(null, (s) => { e.supplier_id = s.id; e.supplier_name = s.name; expenseModal(exp, e); }, () => expenseModal(exp, e));
  });
  if (isNew) form.category.focus();

  $('#exSave')?.addEventListener('click', once(async () => {
    read();
    const amount = cashFixed ? num(exp.amount) : r2(num(e.amount));
    if (!String(e.category || '').trim()) return toast('Escribe o elige la categoría del gasto', 'err');
    if (!e.expense_date) return toast('Elige la fecha del gasto', 'err');
    if (!(amount > 0)) return toast('Escribe el monto del gasto', 'err');
    if (!e.payment_method) return toast('Elige la forma de pago', 'err');
    if (!await sensible([oddMoney('Gasto', amount, 20000)])) return;
    const newCash = e.payment_method === 'cash_box' ? amount : 0;
    const d = r2(newCash - oldCash);
    if (d && !S.session) return toast('La caja está cerrada. Ábrela para registrar el pago con efectivo.', 'err');
    if (d > 0 && d > sessionSummary(S.session).expected && !await ask('El pago es mayor al efectivo que debería haber en caja. ¿Registrarlo de todos modos?')) return;
    const sup = S.suppliers.find((x) => x.id === e.supplier_id);
    const rec = {
      ...(exp || {}), id: e.id, expense_date: e.expense_date, category: e.category.trim(), description: String(e.description || '').trim(), amount,
      supplier_id: e.supplier_id || null, supplier_name: sup?.name || (e.supplier_id ? exp?.supplier_name || '' : ''),
      payment_method: e.payment_method, cash_paid: newCash, cash_session_id: newCash ? (d ? S.session.id : exp?.cash_session_id || S.session?.id) : null,
      notes: String(e.notes || '').trim(),
    };
    try {
      if (isNew) { rec.folio = await nextFolio('G'); rec.user_name = userName(); rec.device_id = S.device.id; } else { rec.edited_at = new Date().toISOString(); rec.edited_by = userName(); }
      const what = `${rec.folio} · ${rec.category}${rec.description ? ` · ${rec.description}` : ''}`;
      const pairs = [['expenses', rec]];
      if (d) pairs.push(['cash_movements', { id: uuid(), session_id: S.session.id, type: d > 0 ? 'out' : 'in', kind: 'expense', amount: Math.abs(d), reason: `${isNew ? 'Gasto' : d > 0 ? 'Pago adicional de gasto' : 'Reembolso de gasto'} ${what}`, user_name: userName(), device_id: S.device.id }]);
      closeModal();
      await saveMany(pairs);
      toast(`${isNew ? 'Gasto registrado' : 'Gasto actualizado'}: ${rec.folio} por ${fmt(amount)}${d > 0 ? ` · egreso de caja ${fmt(d)}` : d < 0 ? ` · regresan ${fmt(-d)} a la caja` : ''}`, 'ok');
    } catch (err) { if (!(err instanceof PreviewBlocked)) toast(err.message, 'err'); }
  }));

  $('#exDel')?.addEventListener('click', async () => {
    if (!isAdmin()) return toast('Solo el administrador puede eliminar gastos', 'err');
    const back = oldCash > 0 && !cashFixed && S.session;
    const msg = `¿Eliminar el gasto ${exp.folio} por ${fmt(exp.amount)}?${oldCash > 0 ? (back ? `\n\nSe pagaron ${fmt(oldCash)} con efectivo de esta caja: se registra un ingreso para regresarlos.` : `\n\nSe pagaron ${fmt(oldCash)} con efectivo de la caja ${paidSess?.folio || ''}, que ya se cerró: ese corte no cambia.`) : ''}`;
    if (!await ask(msg)) return;
    const pairs = [['expenses', { ...exp, deleted: true, edited_at: new Date().toISOString(), edited_by: userName() }]];
    if (back) pairs.push(['cash_movements', { id: uuid(), session_id: S.session.id, type: 'in', kind: 'expense', amount: oldCash, reason: `Gasto eliminado ${exp.folio} · ${exp.category || ''}`, user_name: userName(), device_id: S.device.id }]);
    try { closeModal(); await saveMany(pairs); toast(`Gasto ${exp.folio} eliminado`, 'ok'); } catch (err) { if (!(err instanceof PreviewBlocked)) toast(err.message, 'err'); }
  });
}

// fallbackName: nombre guardado en la orden, por si su proveedor ya se eliminó (así no se pierde al editarla)
function supplierOptions(selected, fallbackName = '') {
  const gone = selected && !S.suppliers.some((s) => s.id === selected) ? `<option value="${esc(selected)}" selected>${esc(fallbackName || 'Proveedor')} (eliminado)</option>` : '';
  return `<option value="">— Sin proveedor —</option>${gone}${S.suppliers.map((s) => `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}<option value="__new">+ Nuevo proveedor…</option>`;
}
// Códigos de barras de un producto: el principal y los otros (p. ej. pieza y caja). Los productos viejos no traen alt_barcodes.
const altCodes = (p) => (Array.isArray(p?.alt_barcodes) ? p.alt_barcodes.map((c) => String(c).trim()).filter(Boolean) : []);
const codesOf = (p) => [p?.barcode, ...altCodes(p)].filter(Boolean);
const hasCode = (p, c) => !!c && codesOf(p).includes(c);
const productLabel = (p) => `${p.name}${p.sku ? ` · ${p.sku}` : ''}${p.barcode ? ` · ${p.barcode}` : ''}`;
function findProduct(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  return S.products.find((p) => productLabel(p) === t) || S.products.find((p) => p.barcode && p.barcode === t) || S.products.find((p) => hasCode(p, t))
    || S.products.find((p) => p.sku && norm(p.sku) === norm(t)) || S.products.find((p) => norm(p.name) === norm(t)) || null;
}
function productOptions(selected, { allowNew = false, allowIgnore = false } = {}) {
  return `${allowIgnore ? '<option value="__ignore">— Ignorar esta línea —</option>' : '<option value="">— Elige producto —</option>'}
    ${allowNew ? '<option value="__new">+ Crear producto nuevo</option>' : ''}
    ${S.products.map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}${p.sku ? ` (${esc(p.sku)})` : ''}</option>`).join('')}`;
}

// Subtotal, descuento global, impuestos (porcentaje o monto, sobre el subtotal ya con descuento) y total de una orden de compra.
// factor: cuánto cuesta en realidad cada peso del subtotal, con el descuento y los impuestos que se reparten en los costos.
function poTotals(o) {
  const subtotal = r2((o.items || []).reduce((t, i) => (isIgnoredLine(i) ? t : t + num(i.qty) * num(i.cost)), 0));
  const v = Math.max(0, num(o.discount_value));
  const discount = o.discount_type === 'amount' ? r2(Math.min(subtotal, v)) : r2((subtotal * Math.min(100, v)) / 100);
  const tv = Math.max(0, num(o.tax_value));
  const tax = o.tax_type === 'amount' ? r2(tv) : r2(((subtotal - discount) * tv) / 100);
  const total = r2(subtotal - discount + tax);
  const spread = subtotal - (o.discount_prorate !== false ? discount : 0) + (o.tax_prorate !== false ? tax : 0);
  return { subtotal, discount, tax, total, factor: subtotal ? spread / subtotal : 1 };
}
const discLabel = (o) => (num(o.discount_amount ?? o.discount_value) ? (o.discount_type === 'amount' ? fmt(o.discount_value) : `${num(o.discount_value)}%`) : '');
const taxLabel = (o) => (num(o.tax_value) ? (o.tax_type === 'amount' ? fmt(o.tax_value) : `${num(o.tax_value)}%`) : '');
// ¿El costo guardado de los renglones ya trae repartido el descuento o los impuestos?
const poSpreads = (o, t = poTotals(o)) => (t.discount > 0 && o.discount_prorate !== false) || (t.tax > 0 && o.tax_prorate !== false);
// Costo real por pieza de un renglón: con el descuento y los impuestos repartidos si así se eligió
const netCost = (o, i) => ((o.discount_prorate !== false || (num(o.tax_amount) && o.tax_prorate !== false)) && i.net_cost != null ? Number(i.net_cost) : num(i.cost));
// Margen mínimo esperado sobre el costo: (precio − costo) / costo. Si una compra lo deja más bajo, se avisa al administrador.
const MIN_MARGIN = 0.35;
const marginOf = (price, cost) => (Number(price) > 0 && Number(cost) > 0 ? (Number(price) - Number(cost)) / Number(cost) : null);
const pctFmt = (m) => `${(Math.round(m * 1000) / 10).toLocaleString('es-MX')}%`;
// Colores del margen: rojo menos de 30 %, amarillo de 30 a 34.9 %, verde 35 % o más
const MARGIN_BAD = 0.30;
const marginTone = (m) => (m === null ? '' : m < MARGIN_BAD ? 'bad' : m < MIN_MARGIN ? 'mid' : 'good');
const marginPill = (m) => (m === null ? '<small class="muted">sin costo</small>' : `<span class="mg mg-${marginTone(m)}">${pctFmt(m)}</span>`);
// Margen de un renglón de compra con el precio de venta actual del producto
const lineMarginHtml = (i, cost) => { const p = product(i.product_id); return !p || isIgnoredLine(i) ? '' : marginPill(cost > 0 ? marginOf(p.price, cost) : null); };
// Margen de cada producto de la orden con su precio de venta actual (todos, no solo los bajos)
function marginLines(o) {
  const out = [];
  for (const i of o.items || []) {
    const p = product(i.product_id);
    if (!p || isIgnoredLine(i)) continue;
    const cost = r2(netCost(o, i));
    const m = marginOf(p.price, cost);
    if (m != null && cost > 0) out.push({ p, cost, margin: m });
  }
  return out;
}
const lowMarginLines = (o) => marginLines(o).filter((l) => l.margin < MIN_MARGIN);
const marginCounts = (lines) => ({ bad: lines.filter((l) => marginTone(l.margin) === 'bad').length, mid: lines.filter((l) => marginTone(l.margin) === 'mid').length, good: lines.filter((l) => marginTone(l.margin) === 'good').length });
// Resumen para la lista de compras: cuántos productos en rojo, amarillo y verde
function marginSummaryBtn(o) {
  const lines = marginLines(o);
  if (!lines.length) return '';
  const c = marginCounts(lines);
  return ` <button class="mg-sum" data-lm="${o.id}" title="Márgenes de esta compra: ${c.bad} menos de ${pctFmt(MARGIN_BAD)}, ${c.mid} de ${pctFmt(MARGIN_BAD)} a ${pctFmt(MIN_MARGIN)}, ${c.good} de ${pctFmt(MIN_MARGIN)} o más">${c.bad ? `<span class="mg-dot bad">${c.bad}</span>` : ''}${c.mid ? `<span class="mg-dot mid">${c.mid}</span>` : ''}${c.good ? `<span class="mg-dot good">${c.good}</span>` : ''}<span>Márgenes</span></button>`;
}
function lowMarginModal(o) {
  const lines = marginLines(o).sort((a, b) => a.margin - b.margin);
  const c = marginCounts(lines);
  openModal(`<h2><i class="ic ic-trending"></i> Márgenes de la compra ${esc(o.folio)}</h2>
    <p class="muted">${o.supplier_name ? `${esc(o.supplier_name)} · ` : ''}${lines.length} producto${lines.length === 1 ? '' : 's'} con su precio de venta actual. Primero los de menor margen.</p>
    <div class="mg-legend">
      <span class="mg-chip bad"><b>${c.bad}</b> menos de ${pctFmt(MARGIN_BAD)}</span>
      <span class="mg-chip mid"><b>${c.mid}</b> de ${pctFmt(MARGIN_BAD)} a ${pctFmt(MIN_MARGIN)}</span>
      <span class="mg-chip good"><b>${c.good}</b> ${pctFmt(MIN_MARGIN)} o más</span>
    </div>
    <div class="table-wrap"><table class="table compact"><thead><tr><th>Producto</th><th class="r">Costo</th><th class="r">Precio</th><th class="r">Margen</th><th class="r">Precio para ${pctFmt(MIN_MARGIN)}</th><th></th></tr></thead>
    <tbody>${lines.map((l) => `<tr><td>${esc(l.p.name)}</td><td class="r">${fmt(l.cost)}</td><td class="r">${fmt(l.p.price)}</td><td class="r">${marginPill(l.margin)}</td>
      <td class="r">${l.margin < MIN_MARGIN ? fmt(Math.ceil(l.cost * (1 + MIN_MARGIN) * 2) / 2) : '<small class="muted">—</small>'}</td>
      <td class="r">${can('products_edit') && l.margin < MIN_MARGIN ? `<button class="btn sm" data-lm-edit="${l.p.id}">Cambiar precio</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted"><small>Margen sobre el costo = (precio − costo) ÷ costo. El precio sugerido redondea a 50 centavos hacia arriba.</small></p>
    <div class="row end"><button class="btn primary" data-action="close">Entendido</button></div>`, { wide: true });
  $$('[data-lm-edit]').forEach((b) => b.addEventListener('click', () => {
    productModal(product(b.dataset.lmEdit), { onSaved: () => lowMarginModal(o), onCancel: () => lowMarginModal(o) });
  }));
}

// Últimos costos de cada producto por proveedor. Salen de las órdenes recibidas (también de las editadas):
// por cada producto y proveedor queda la compra más reciente. Solo los ve el administrador.
let costIdx = { pos: null, map: null };
function supplierCostIndex() {
  if (costIdx.pos === S.pos) return costIdx.map;
  const map = new Map(); // product_id → Map(proveedor → { supplier_id, supplier_name, cost, net, at, folio, po_id, qty })
  const recv = S.pos.filter((o) => o.status === 'received' && o.received_at).sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)));
  for (const o of recv) {
    const sup = o.supplier_id || (o.supplier_name ? `n:${o.supplier_name}` : '');
    for (const i of o.items || []) {
      if (!i.product_id || isIgnoredLine(i) || !(num(i.cost) > 0)) continue;
      if (!map.has(i.product_id)) map.set(i.product_id, new Map());
      const bySup = map.get(i.product_id);
      if (bySup.has(sup)) continue; // ya está la compra más reciente de este proveedor
      bySup.set(sup, { product_id: i.product_id, supplier_id: o.supplier_id || '', supplier_name: S.suppliers.find((x) => x.id === o.supplier_id)?.name || o.supplier_name || '', cost: num(i.cost), net: r2(netCost(o, i)), at: o.received_at, folio: o.folio, po_id: o.id, qty: num(i.qty) });
    }
  }
  costIdx = { pos: S.pos, map };
  return map;
}
// Del más reciente al más viejo
const productSupplierCosts = (pid) => [...(supplierCostIndex().get(pid)?.values() || [])].sort((a, b) => String(b.at).localeCompare(String(a.at)));
const supplierProductCosts = (supplierId) => [...supplierCostIndex().values()].map((m) => m.get(supplierId)).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)));
const lastSupplierCost = (pid, supplierId) => (supplierId ? supplierCostIndex().get(pid)?.get(supplierId) || null : null);
function supplierCostsHtml(rows, { by = 'supplier' } = {}) {
  if (!rows.length) return `<p class="muted"><small>${by === 'supplier' ? 'Aún no hay compras recibidas de este producto.' : 'Aún no hay compras recibidas de este proveedor.'}</small></p>`;
  return `<div class="table-wrap sc-wrap"><table class="table compact"><thead><tr><th>${by === 'supplier' ? 'Proveedor' : 'Producto'}</th><th class="r">Costo</th><th class="r">Costo neto</th><th>Fecha</th><th>Orden</th></tr></thead>
    <tbody>${rows.map((x) => `<tr><td>${by === 'supplier' ? esc(x.supplier_name || 'Sin proveedor') : esc(product(x.product_id)?.name || x.product_id)}</td>
      <td class="r">${fmt(x.cost)}</td><td class="r">${x.net !== r2(x.cost) ? fmt(x.net) : '<small class="muted">igual</small>'}</td>
      <td><small>${dateTime(x.at)}</small></td><td><button type="button" class="btn sm ghost" data-sc-po="${x.po_id}">${esc(x.folio)}</button></td></tr>`).join('')}</tbody></table></div>
    <p class="muted"><small>Costo neto: con el descuento y los impuestos de la orden repartidos. Solo lo ve el administrador.</small></p>`;
}
// Los botones de folio abren la orden; al cerrarla se vuelve a donde estaba
function bindSupplierCosts(root, back) {
  $$('[data-sc-po]', root).forEach((b) => b.addEventListener('click', () => { const o = S.pos.find((x) => x.id === b.dataset.scPo); if (o) poModal(o, { back }); }));
}

// ¿Se pagó la compra con efectivo de la caja? (al recibir mercancía)
function cashPayHtml(total) {
  const sum = S.session ? sessionSummary(S.session) : null;
  return `<fieldset class="cashpay"><legend>¿Se pagó con efectivo de la caja?</legend>
    <label class="check"><input type="radio" name="cashpay" value="no"> No <small class="muted">(transferencia, tarjeta, a crédito…)</small></label>
    <label class="check"><input type="radio" name="cashpay" value="all"> Sí, todo${total != null ? `: <b>${fmt(total)}</b>` : ' (el total de la compra)'}</label>
    <label class="check"><input type="radio" name="cashpay" value="part"> Sí, una parte: <input id="cpAmt" class="num" inputmode="decimal" placeholder="0.00"></label>
    ${sum ? `<small class="muted">Caja ${esc(S.session.folio)} · efectivo esperado ${fmt(sum.expected)}</small>` : '<small class="low"><i class="ic ic-lock"></i> La caja está cerrada: para pagar con efectivo primero hay que abrirla.</small>'}
  </fieldset>`;
}
function bindCashPay() {
  $('#cpAmt')?.addEventListener('focus', () => { const r = $('input[name=cashpay][value=part]'); if (r) r.checked = true; });
}
// Devuelve { amount } (0 = no se pagó de caja) o { error } si falta algo
function readCashPay(total) {
  const v = $('input[name=cashpay]:checked')?.value;
  if (!v) return { error: 'Indica si la compra se pagó con efectivo de la caja' };
  if (v === 'no') return { amount: 0 };
  const amount = v === 'all' ? r2(total) : r2(num($('#cpAmt').value));
  if (amount <= 0) return { error: 'Escribe cuánto se pagó con efectivo' };
  if (amount > r2(total)) return { error: 'El pago no puede ser mayor al total de la compra' };
  if (!S.session) return { error: 'La caja está cerrada. Ábrela para registrar el pago con efectivo.', needsSession: true };
  return { amount };
}
const purchasePayment = (o, amount) => ['cash_movements', {
  id: uuid(), session_id: S.session.id, type: 'out', kind: 'purchase', amount,
  reason: `Pago ${o.folio}${o.supplier_name ? ` · ${o.supplier_name}` : ''}`, user_name: userName(), device_id: S.device.id,
}];

// Una orden recibida se puede editar (cantidades, costos, productos, descuento, impuestos, proveedor y pago de caja):
// el administrador siempre; quien tiene permiso de compras, solo el mismo día en que se recibió.
// Las de tortilla no: su existencia se sumó con cada entrega.
const receivedToday = (o) => !!o.received_at && ymd(new Date(o.received_at)) === ymd(new Date());
const canEditReceived = (o) => o.status === 'received' && o.source !== 'tortilla' && (isAdmin() || (can('purchases') && receivedToday(o)));
// Qué cambió entre dos versiones de una orden, en renglones de texto (para el registro de cambios)
function poChangeLines(a, b) {
  const qtyTxt = (n) => String(Math.round(num(n) * 1000) / 1000);
  const lines = (x) => {
    const m = new Map();
    for (const i of x.items || []) {
      if (isIgnoredLine(i)) continue;
      const k = i.product_id || `n:${i.name}`;
      const cur = m.get(k) || { name: i.name || product(i.product_id)?.name || 'Producto', qty: 0, cost: num(i.cost) };
      cur.qty = r2(cur.qty + num(i.qty));
      cur.cost = num(i.cost);
      m.set(k, cur);
    }
    return m;
  };
  const la = lines(a), lb = lines(b);
  const out = [];
  if ((a.supplier_id || '') !== (b.supplier_id || '')) out.push(`Proveedor: ${a.supplier_name || 'sin proveedor'} → ${S.suppliers.find((x) => x.id === b.supplier_id)?.name || b.supplier_name || 'sin proveedor'}`);
  for (const [k, n] of lb) {
    const o = la.get(k);
    if (!o) { out.push(`Se agregó ${n.name}: ${qtyTxt(n.qty)} a ${fmt(n.cost)}`); continue; }
    const d = [];
    if (Math.abs(o.qty - n.qty) > 0.0005) d.push(`cantidad ${qtyTxt(o.qty)} → ${qtyTxt(n.qty)}`);
    if (Math.abs(o.cost - n.cost) > 0.005) d.push(`costo ${fmt(o.cost)} → ${fmt(n.cost)}`);
    if (d.length) out.push(`${n.name}: ${d.join(', ')}`);
  }
  for (const [k, o] of la) if (!lb.has(k)) out.push(`Se quitó ${o.name} (${qtyTxt(o.qty)})`);
  const ta = poTotals(a), tb = poTotals(b);
  if (ta.discount !== tb.discount) out.push(`Descuento: ${fmt(ta.discount)} → ${fmt(tb.discount)}`);
  if (ta.tax !== tb.tax) out.push(`Impuestos: ${fmt(ta.tax)} → ${fmt(tb.tax)}`);
  if ((a.discount_prorate !== false) !== (b.discount_prorate !== false) || (a.tax_prorate !== false) !== (b.tax_prorate !== false)) out.push('Cambió cómo se reparten el descuento o los impuestos en el costo');
  if ((a.expected_date || '') !== (b.expected_date || '')) out.push('Cambió la fecha esperada');
  if ((a.notes || '') !== (b.notes || '')) out.push(`Notas: "${a.notes || ''}" → "${b.notes || ''}"`);
  return out;
}
const editLogHtml = (o) => (Array.isArray(o.edit_log) && o.edit_log.length ? `<details class="sc-box po-log"><summary><i class="ic ic-edit"></i> Registro de cambios <small class="muted">(${o.edit_log.length})</small></summary>
  ${[...o.edit_log].reverse().map((e) => `<div class="po-log-entry"><p><b>${dateTime(e.at)}</b> · ${esc(e.by || '')}${num(e.total_before) !== num(e.total_after) ? ` · total ${fmt(e.total_before)} → <b>${fmt(e.total_after)}</b>` : ''}${num(e.cash_before) !== num(e.cash_after) ? ` · pago de caja ${fmt(e.cash_before)} → ${fmt(e.cash_after)}` : ''}</p>
    <ul>${(e.changes || []).map((c) => `<li>${esc(c)}</li>`).join('') || '<li class="muted">Sin detalle</li>'}</ul></div>`).join('')}</details>` : '');

// Orden ya recibida: solo lectura, con el personaje del tema cargando una caja y los datos como texto
function poReceivedModal(o, opts = {}) {
  const tt = poTotals(o);
  const showNet = poSpreads(o, tt);
  const count = (f) => o.items.filter(f).length;
  const nProd = count((i) => i.product_id), nPerish = count(isPerishLine), nIgn = count(isIgnoredLine);
  const SOURCE = { ai_ticket: 'Ticket con IA', tortilla: 'Tortilla', manual: 'Captura manual' };
  const fact = (label, value) => `<div class="po-fact"><span>${label}</span><b>${value}</b></div>`;
  const m = openModal(`<div class="po-head">
      <div class="po-art">${boxSVG(currentTheme(), 'po-art-svg')}</div>
      <div class="po-head-text">
        <h2>Orden ${esc(o.folio)} <span class="badge received">${PO_STATUS.received}</span></h2>
        <p class="po-sup"><i class="ic ic-store"></i> ${esc(o.supplier_name || 'Sin proveedor')}</p>
        <p class="muted">${o.source === 'tortilla' ? 'Pago de tortilla registrado' : 'Recibida'} el <b>${dateTime(o.received_at)}</b>${o.edited_at ? `<br><small>Editada el ${dateTime(o.edited_at)}${o.edited_by ? ` por ${esc(o.edited_by)}` : ''}</small>` : ''}</p>
      </div>
    </div>
    <div class="po-facts">
      ${fact(o.source === 'tortilla' ? 'Entregas' : 'Productos', `${o.source === 'tortilla' ? o.items.length : nProd}${nPerish ? ` <small>+ ${nPerish} perecedero${nPerish === 1 ? '' : 's'}</small>` : ''}`)}
      ${fact('Total', fmt(o.total ?? tt.total))}
      ${fact('Pago con efectivo de caja', num(o.cash_paid) ? fmt(o.cash_paid) : 'No')}
      ${o.expected_date ? fact('Fecha esperada', esc(o.expected_date.split('-').reverse().join('/'))) : ''}
      ${o.ticket_photo ? `<button type="button" class="po-fact" id="poPhoto" title="Ver la foto del ticket"><span>Origen</span><b>${SOURCE[o.source] || SOURCE.manual}</b><small><i class="ic ic-camera"></i> Ver foto del ticket</small></button>` : fact('Origen', `${SOURCE[o.source] || SOURCE.manual}${o.no_ticket ? ' <small>· sin ticket</small>' : ''}`)}
    </div>
    <p class="muted"><small>${o.source === 'tortilla' ? 'La existencia se sumó al anotar cada entrega.' : 'El inventario ya se actualizó con esta compra.'}</small></p>
    ${o.ticket_photo === '' ? '<p class="muted"><small>La foto del ticket ya se borró (se guardan 90 días).</small></p>' : ''}
    <div class="table-wrap"><table class="table compact po-read"><thead><tr><th>Producto</th><th class="r">Cant.</th><th class="r">Costo unit.</th>${showNet ? '<th class="r">Costo neto</th>' : ''}<th class="r">Importe</th>${isAdmin() ? '<th class="r">Margen</th>' : ''}</tr></thead>
    <tbody>${o.items.map((i) => `<tr class="${opts.highlight && i.product_id === opts.highlight ? 'hl' : ''}${isIgnoredLine(i) ? ' po-ign' : ''}">
      <td>${isIgnoredLine(i) ? `<s>${esc(i.name)}</s> <span class="badge">Ignorado</span>` : esc(i.name)}${isPerishLine(i) ? ' <span class="badge"><i class="ic ic-leaf"></i> Perecederos</span>' : ''}${i.ticket_name && i.ticket_name !== i.name ? `<br><small class="muted">ticket: ${esc(i.ticket_name)}</small>` : ''}</td>
      <td class="r">${esc(qtyLabel(i))}</td><td class="r">${fmt(num(i.cost))}</td>
      ${showNet ? `<td class="r"><small class="muted">${isIgnoredLine(i) ? '' : fmt(netCost(o, i))}</small></td>` : ''}
      <td class="r">${isIgnoredLine(i) ? `<s class="muted">${fmt(num(i.qty) * num(i.cost))}</s>` : fmt(num(i.qty) * num(i.cost))}</td>
      ${isAdmin() ? `<td class="r">${lineMarginHtml(i, netCost(o, i))}</td>` : ''}</tr>`).join('')}</tbody></table></div>
    <div class="po-totals">
      <div class="po-line"><span>Subtotal${nIgn ? ` <small class="muted">(${nIgn} ignorado${nIgn === 1 ? '' : 's'}, no cuentan)</small>` : ''}</span><b>${fmt(tt.subtotal)}</b></div>
      ${tt.discount ? `<div class="po-line"><span>Descuento ${esc(discLabel(o))}${o.discount_prorate !== false ? ' <small class="muted">(repartido en el costo)</small>' : ''}</span><b class="neg">−${fmt(tt.discount)}</b></div>` : ''}
      ${tt.tax ? `<div class="po-line"><span>Impuestos ${esc(taxLabel(o))}${o.tax_prorate !== false ? ' <small class="muted">(repartidos en el costo)</small>' : ''}</span><b>+${fmt(tt.tax)}</b></div>` : ''}
      <div class="cart-total"><span>Total</span><b>${fmt(o.total ?? tt.total)}</b></div>
    </div>
    <div class="po-notes"><span><i class="ic ic-file"></i> Notas</span><p>${o.notes ? esc(o.notes) : '<span class="muted">Sin notas.</span>'}</p></div>
    ${editLogHtml(o)}
    ${!canEditReceived(o) && can('purchases') && o.source !== 'tortilla' ? '<p class="muted"><small><i class="ic ic-lock"></i> Ya pasó el día en que se recibió: solo el administrador puede editarla.</small></p>' : ''}
    <div class="row gap end wrap">
      ${opts.back ? '<button class="btn ghost" id="poBack"><i class="ic ic-arrow-left"></i> Volver a la ficha</button>' : ''}
      <button class="btn ghost" data-action="close">Cerrar</button>
      <button class="btn" id="poPrint"><i class="ic ic-printer"></i> Imprimir</button>
      ${canEditReceived(o) ? '<button class="btn primary" id="poEdit"><i class="ic ic-edit"></i> Editar</button>' : ''}
    </div>`, { wide: true });
  $('#poBack', m)?.addEventListener('click', () => opts.back());
  $('#poEdit', m)?.addEventListener('click', () => poModal(S.pos.find((x) => x.id === o.id) || o, { ...opts, edit: true }));
  $('#poPhoto', m)?.addEventListener('click', async () => { try { window.open(URL.createObjectURL(await ticketBlob(o.ticket_photo)), '_blank'); } catch (e) { toast(e.message, 'err'); } });
  $('#poPrint', m)?.addEventListener('click', () => printPO(o));
}

// ---------- ÓRDENES SIN PROVEEDOR ----------
const noSupplier = (o) => !o.supplier_id && o.source !== 'tortilla';
// Proveedores que explican los productos de una orden, según las compras recibidas: { sure, list: [{ sup, hits }], total }
function supplierGuess(o) {
  const lines = (x) => (x.items || []).filter((i) => i.product_id && !isIgnoredLine(i)).map((i) => i.product_id);
  const past = [];
  for (const x of visitOrders()) {
    if (x.status !== 'received' || x.id === o.id) continue;
    const s = supplierOf(x);
    if (s) past.push({ supplier: s.id, products: lines(x) });
  }
  const r = rankSuppliers(lines(o), past);
  const list = r.list.filter((x) => r.sure || x.score >= r.known * 0.15).slice(0, r.sure ? 1 : 3).map((x) => ({ sup: S.suppliers.find((s) => s.id === x.supplier), hits: x.hits }));
  return { sure: r.sure, list, total: r.total };
}
const guessText = (g) => (!g.list.length ? '' : g.sure ? `Por sus productos parece de <b>${esc(g.list[0].sup.name)}</b> (${g.list[0].hits} de ${g.total} se le han comprado antes).` : 'Por sus productos podría ser de alguno de estos:');
const guessButtons = (g, attr) => g.list.map((x) => `<button type="button" class="btn sm ${g.sure ? 'primary' : ''}" ${attr}="${x.sup.id}">${g.sure ? 'Usar ' : ''}${esc(x.sup.name)}</button>`).join('');
// Alerta antes de guardar o recibir. Devuelve el id del proveedor elegido, '' para seguir sin proveedor o null para corregir.
function askSupplier(o, receiving) {
  const g = supplierGuess(o);
  return new Promise((resolve) => {
    let d;
    const done = (v) => { d.close(); resolve(v); };
    d = dialog(`<p class="dialog-msg"><b>Esta orden no tiene proveedor.</b><br>Sin él no cuenta en los costos por proveedor ni en las visitas y pedidos sugeridos.${g.list.length ? `<br><br>${guessText(g)}` : ''}</p>
      ${g.list.length ? `<div class="row gap wrap">${guessButtons(g, 'data-use')}</div>` : ''}
      <div class="row gap end wrap"><button type="button" class="btn ghost" data-none="1">${receiving ? 'Seguir' : 'Guardar'} sin proveedor</button><button type="button" class="btn ${g.sure ? '' : 'primary'}" data-pick="1">Elegir proveedor</button></div>`, {
      onKey: (e) => {
        if (e.key === 'Escape') { e.preventDefault(); done(null); }
        else if (e.key === 'Enter') { e.preventDefault(); document.activeElement?.closest?.('.dialog') ? document.activeElement.click() : done(null); }
      },
    });
    d.wrap.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) done(b.dataset.use || (b.dataset.none ? '' : null)); else if (e.target === d.wrap) done(null);
    });
    $('[data-pick]', d.wrap).focus();
  });
}
// Las que ya se guardaron sin proveedor y todavía puede corregir quien está usando la app
const ordersNoSupplier = () => S.pos.filter((o) => noSupplier(o) && o.status !== 'cancelled' && can('purchases') && (o.status !== 'received' || canEditReceived(o)));
function noSupplierModal() {
  const list = ordersNoSupplier();
  if (!list.length) return openModal('<h2>Órdenes sin proveedor</h2><p class="row gap"><span class="pos"><i class="ic ic-check"></i></span> Todas las órdenes tienen proveedor.</p><div class="row end"><button class="btn primary" data-action="close">Entendido</button></div>');
  openModal(`<h2>Órdenes sin proveedor</h2>
    <p class="muted">${list.length} orden(es). Solo se cambia el proveedor: no se tocan el inventario, los costos ni la caja.</p>
    <div class="list">${list.map((o) => { const g = supplierGuess(o); const names = (o.items || []).filter((i) => !isIgnoredLine(i)).map((i) => product(i.product_id)?.name || i.name); return `<div class="list-row ns-row" data-o="${o.id}"><div class="grow"><b>${esc(o.folio)}</b> <span class="badge ${o.status}">${PO_STATUS[o.status]}</span> <small class="muted">${dateTime(o.received_at || o.created_at)} · ${fmt(o.total)}</small>
      <br><small class="muted">${esc(names.slice(0, 3).join(', '))}${names.length > 3 ? ` y ${names.length - 3} más` : ''}</small>
      ${g.list.length ? `<br><small>${guessText(g)}</small><div class="row gap wrap">${guessButtons(g, 'data-use')}</div>` : ''}
      <div class="row gap wrap"><select class="nsSel grow" aria-label="Proveedor de ${esc(o.folio)}"><option value="">— Elige otro proveedor —</option>${S.suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select><button type="button" class="btn sm" data-action="po-open" data-id="${o.id}">Ver orden</button></div></div></div>`; }).join('')}</div>`, { wide: true });
  const set = async (row, id) => {
    const o = S.pos.find((x) => x.id === row.dataset.o), sup = S.suppliers.find((s) => s.id === id);
    if (!o || !sup) return;
    if (!noSupplier(o)) { toast('Esa orden ya tiene proveedor'); return noSupplierModal(); }
    if (o.status === 'received' && !canEditReceived(o)) return toast('Ya pasó el día en que se recibió esta orden: solo el administrador puede editarla', 'err');
    $$('button, select', row).forEach((x) => { x.disabled = true; });
    const rec = { ...o, supplier_id: sup.id, supplier_name: sup.name };
    if (o.status === 'received') {
      rec.edited_at = new Date().toISOString(); rec.edited_by = userName();
      rec.edit_log = [...(Array.isArray(o.edit_log) ? o.edit_log : []), { at: rec.edited_at, by: rec.edited_by, total_before: num(o.total), total_after: num(o.total), cash_before: num(o.cash_paid), cash_after: num(o.cash_paid), changes: poChangeLines(o, rec) }];
    }
    await saveMany([['purchase_orders', rec]]);
    toast(`${o.folio}: proveedor ${sup.name}`, 'ok');
    noSupplierModal();
  };
  $$('.ns-row').forEach((row) => {
    $$('[data-use]', row).forEach((b) => b.addEventListener('click', () => set(row, b.dataset.use)));
    $('.nsSel', row).addEventListener('change', async (e) => {
      const s = S.suppliers.find((x) => x.id === e.target.value);
      if (s && await ask(`¿Poner a ${s.name} como proveedor de esta orden?`, { yes: 'Sí, ponerlo', danger: false })) set(row, s.id); else e.target.value = '';
    });
  });
}
function poModal(order, opts = {}) {
  const editing = order?.status === 'received' && !!order.folio && opts.edit === true && canEditReceived(order);
  if (order?.status === 'received' && order.folio && !editing) return poReceivedModal(structuredClone(order), opts);
  const isNew = !order || !order.folio;
  const original = editing ? structuredClone(order) : null; // cómo estaba antes de editarla
  const o = order ? structuredClone(order) : { id: uuid(), folio: '', supplier_id: '', supplier_name: '', status: 'draft', items: [], total: 0, notes: '', expected_date: '', source: 'manual' };
  o.discount_type = o.discount_type || 'pct';
  o.discount_value = o.discount_value ?? 0;
  o.discount_prorate = o.discount_prorate !== false;
  o.tax_type = o.tax_type || 'pct';
  o.tax_value = o.tax_value ?? 0;
  o.tax_prorate = o.tax_prorate !== false;
  const locked = (o.status === 'received' && !editing) || o.status === 'cancelled';
  const changing = new Set(); // renglones en los que se está cambiando el producto
  // Orden capturada a mano: se pide la foto (o PDF) del ticket; quien la hace puede elegir que no tiene ticket.
  // La foto elegida se sube al guardar la orden (ticketFile = { b64, type, name }).
  const asksTicket = !locked && !editing && (o.source || 'manual') === 'manual';
  let ticketFile = null;
  // ¿Hay algo capturado sin guardar? (para que la X pregunte antes de descartar la orden)
  const snap = (x) => JSON.stringify([x.supplier_id || '', x.expected_date || '', x.notes || '', x.discount_type, num(x.discount_value), x.discount_prorate, x.tax_type, num(x.tax_value), x.tax_prorate, !!x.no_ticket,
    (x.items || []).map((i) => [i.product_id || '', i.name || '', num(i.qty), num(i.cost), i.line || '', !!i.pending])]);
  const base = snap(o);
  const poDirty = () => {
    if (locked) return false;
    const m = $('#modal');
    const now = { ...o, supplier_id: $('#poSup', m)?.value ?? o.supplier_id, expected_date: $('#poDate', m)?.value ?? o.expected_date, notes: $('#poNotes', m)?.value ?? o.notes };
    return (isNew && o.items.length > 0) || !!ticketFile || snap(now) !== base;
  };
  const draw = () => {
    const tt = poTotals(o);
    o.total = tt.total;
    const showNet = poSpreads(o, tt);
    const guess = !locked && noSupplier(o) && o.items.some((i) => i.product_id) ? supplierGuess(o) : null;
    const m = openModal(`<h2>${isNew ? 'Nueva orden de compra' : `${editing ? 'Editar orden' : 'Orden'} ${esc(o.folio)}`} <span class="badge ${o.status}">${PO_STATUS[o.status]}</span></h2>
      ${editing ? `<div class="info"><i class="ic ic-edit"></i> <span>Estás editando una compra ya recibida. Al guardar se ajusta el inventario con la diferencia de cantidades, se recalcula el total y, si se pagó con efectivo de caja, puedes ajustar el pago. <b>Se avisa al administrador.</b></span></div>` : ''}
      <div class="form-grid">
        <label>Proveedor<select id="poSup" ${locked ? 'disabled' : ''}>${supplierOptions(o.supplier_id, o.supplier_name)}</select></label>
        <label>Fecha esperada<input type="date" id="poDate" value="${esc(o.expected_date || '')}" ${locked ? 'disabled' : ''}></label>
        <label class="span2">Notas<input id="poNotes" value="${esc(o.notes || '')}" ${locked ? 'disabled' : ''}></label>
      </div>
      ${guess ? `<div class="warn row gap wrap" id="poNoSup"><span class="grow"><i class="ic ic-alert"></i> <b>Falta el proveedor.</b> ${guessText(guess)}</span>${guessButtons(guess, 'data-posup')}</div>` : ''}
      ${o.ticket_photo ? '<p><button type="button" class="btn sm" id="poPhoto"><i class="ic ic-camera"></i> Ver foto del ticket</button></p>' : o.ticket_photo === '' ? '<p class="muted"><small>La foto del ticket ya se borró (se guardan 90 días).</small></p>' : ''}
      ${asksTicket && !o.ticket_photo && o.ticket_photo !== '' ? (ticketFile
        ? `<div class="info po-ticket"><i class="ic ic-camera"></i> <span class="grow">Ticket listo: <b>${esc(ticketFile.name)}</b>. Se guarda con la orden.</span><button type="button" class="btn sm ghost" id="poTkDrop">Quitar</button></div>`
        : o.no_ticket
          ? `<div class="info po-ticket"><i class="ic ic-file"></i> <span class="grow">Esta compra <b>no tiene ticket</b>.</span><label class="btn sm"><input type="file" class="hidden" id="poTkFile" accept="image/*,application/pdf"> Agregar foto del ticket</label></div>`
          : `<div class="warn po-ticket"><i class="ic ic-alert"></i> <span class="grow"><b>Falta la foto del ticket.</b> Tómala o elige la imagen (o el PDF) para que la compra quede respaldada.</span>
              <label class="btn sm primary"><input type="file" class="hidden" id="poTkFile" accept="image/*,application/pdf"><i class="ic ic-camera"></i> Tomar o elegir foto</label>
              <button type="button" class="btn sm ghost" id="poNoTk">Esta compra no tiene ticket</button></div>`) : ''}
      ${opts.fromTicket && !locked ? `<div class="info"><i class="ic ic-sparkles"></i> <span>Orden creada desde el ticket. Si el proveedor dio <b>descuento</b>, aplícalo abajo; después usa <b>Recibir mercancía</b> para sumar al inventario${pendingLines(o).length ? ' (cuando ya no haya pendientes)' : ''}, o <b>Guardar</b> para recibirla más tarde.</span>
        ${opts.fromTicket.total > 0 && !tt.discount && tt.subtotal - opts.fromTicket.total > 0.5 ? `<button type="button" class="btn sm" id="poTicketDisc">Aplicar la diferencia con el ticket como descuento: ${fmt(r2(tt.subtotal - opts.fromTicket.total))}</button>` : ''}
        ${opts.fromTicket.total > 0 && !tt.tax && opts.fromTicket.total - (tt.subtotal - tt.discount) > 0.5 ? `<button type="button" class="btn sm" id="poTicketTax">Aplicar la diferencia con el ticket como impuestos: ${fmt(r2(opts.fromTicket.total - (tt.subtotal - tt.discount)))}</button>` : ''}</div>` : ''}
      <div class="table-wrap"><table class="table compact"><thead><tr><th>Producto</th><th class="r">Cant.</th><th class="r">Costo unit.</th>${showNet ? '<th class="r">Costo neto</th>' : ''}<th class="r">Importe</th>${isAdmin() ? '<th class="r">Margen</th>' : ''}<th></th></tr></thead>
      <tbody>${o.items.map((i, idx) => `<tr class="${opts.highlight && i.product_id === opts.highlight ? 'hl' : ''}${isIgnoredLine(i) ? ' po-ign' : ''}">
        <td>${((i.product_id || isPerishLine(i) || isIgnoredLine(i)) && !changing.has(idx)) || locked ? `${isIgnoredLine(i) ? `<s>${esc(i.name)}</s> <span class="badge">Ignorado</span>` : esc(i.name)}${isPendingLine(i) ? ' <span class="badge pend">Pendiente</span>' : ''}${isPerishLine(i) ? ' <span class="badge"><i class="ic ic-leaf"></i> Perecederos · no suma inventario</span>' : ''}${!locked && S.tracked.has(i.product_id) ? ` <small class="muted">· exist. ${stockOf(i.product_id)}</small>` : ''}${!locked && isAdmin() && i.product_id ? (() => { const lc = lastSupplierCost(i.product_id, o.supplier_id); return lc && lc.po_id !== o.id ? `<br><small class="muted" title="Último costo con este proveedor (solo lo ve el administrador)">últ. costo con ${esc(lc.supplier_name || 'el proveedor')}: ${fmt(lc.cost)} · ${esc(dateTime(lc.at))}</small>` : ''; })() : ''}${i.ticket_name && i.ticket_name !== i.name ? `<br><small class="muted">ticket: ${esc(i.ticket_name)}</small>` : ''}
            ${!locked && (i.product_id || isPerishLine(i) || isIgnoredLine(i)) ? `<button type="button" class="btn sm ghost poChange" data-idx="${idx}" title="Elegir otro producto para este renglón">Cambiar</button>` : ''}`
          : `${isPendingLine(i) ? `<div class="po-pend"><span class="badge pend">Pendiente de alta</span> <b>${esc(i.name)}</b> <small class="muted">(así venía en el ticket)</small>${o.source === 'ai_ticket' ? `<button type="button" class="btn sm ghost poToLine" data-line="perishable" data-idx="${idx}"><i class="ic ic-leaf"></i> Perecederos</button><button type="button" class="btn sm ghost poToLine" data-line="ignored" data-idx="${idx}">Ignorar</button>` : ''}</div>` : ''}
            ${changing.has(idx) ? `<div class="po-pend"><span class="badge">Cambiando</span> <b>${esc(i.name)}</b>${i.ticket_name && i.ticket_name !== i.name ? ` <small class="muted">(ticket: ${esc(i.ticket_name)})</small>` : ''}
              <button type="button" class="btn sm ghost poChangeNo" data-idx="${idx}">Cancelar</button>${o.source === 'ai_ticket' || i.ticket_name ? `<button type="button" class="btn sm ghost poToPending" data-idx="${idx}">⏳ Dejar pendiente</button><button type="button" class="btn sm ghost poToLine" data-line="perishable" data-idx="${idx}"><i class="ic ic-leaf"></i> Perecederos</button><button type="button" class="btn sm ghost poToLine" data-line="ignored" data-idx="${idx}">Ignorar</button>` : ''}</div>` : ''}
            ${catalogSearchBox(idx, 'poFind', isPendingLine(i) || changing.has(idx) ? 'Busca el producto correcto: nombre, código de barras o SKU…' : 'Buscar por nombre, SKU o código de barras…', true)}
            ${isPendingLine(i) || changing.has(idx) ? `<div class="rv-sugg">${matchProducts(i.ticket_name || i.name, 4).filter((x) => x.score >= 0.35 && x.p.id !== i.product_id).slice(0, 3).map((x) => `<button type="button" class="chip poPick" data-idx="${idx}" data-pick="${x.p.id}">${esc(x.p.name)} <small>${Math.round(x.score * 100)}%</small></button>`).join('')}
              ${isPendingLine(i) && can('products_edit') ? `<button type="button" class="btn sm poCreate" data-idx="${idx}"><i class="ic ic-plus-circle"></i> Crear producto</button>` : ''}</div>` : ''}`}</td>
        <td class="r"><input class="poQty num" data-idx="${idx}" value="${i.qty}" inputmode="decimal" ${locked || isIgnoredLine(i) ? 'disabled' : ''}></td>
        <td class="r"><input class="poCost num" data-idx="${idx}" value="${i.cost}" inputmode="decimal" ${locked || isIgnoredLine(i) ? 'disabled' : ''}></td>
        ${showNet ? `<td class="r"><small class="muted poNet" data-idx="${idx}">${isIgnoredLine(i) ? '' : fmt(num(i.cost) * tt.factor)}</small></td>` : ''}
        <td class="r poImp" data-idx="${idx}">${isIgnoredLine(i) ? `<s class="muted">${fmt(num(i.qty) * num(i.cost))}</s>` : fmt(num(i.qty) * num(i.cost))}</td>
        ${isAdmin() ? `<td class="r poMg" data-idx="${idx}">${lineMarginHtml(i, showNet ? num(i.cost) * tt.factor : num(i.cost))}</td>` : ''}
        <td>${locked ? '' : `<button class="btn sm ghost poDel" data-idx="${idx}"><i class="ic ic-x"></i></button>`}</td></tr>`).join('')}</tbody></table></div>
      ${locked || o.source === 'tortilla' ? '' : `<div class="po-add"><b><i class="ic ic-plus-circle"></i> Agregar producto</b>
        <div class="qc-search">${catalogSearchBox('add', 'poAddFind', 'Escribe el nombre, código de barras o SKU…', true)}${hasScanner() ? '<button type="button" class="btn icon" id="poScan" title="Escanear con cámara" aria-label="Escanear con cámara"><i class="ic ic-scan"></i></button>' : ''}</div></div>`}
      <div class="po-totals">
        ${pendingLines(o).length && !locked ? `<p class="warn"><i class="ic ic-alert"></i> ${pendingLines(o).length} producto(s) pendiente(s) de dar de alta. ${can('products_edit') ? 'Elige una sugerencia, búscalo o usa <b>Crear producto</b>; luego guarda o recibe la orden.' : 'El administrador ya fue avisado; la orden se podrá recibir cuando estén dados de alta.'}</p>` : ''}
        <div class="po-line"><span>Subtotal <small class="muted">(${o.source === 'tortilla' ? `${o.items.length} entrega(s) de tortilla` : `${o.items.filter((i) => i.product_id).length} productos`}${pendingLines(o).length ? ` + ${pendingLines(o).length} pendiente(s)` : ''}${o.items.filter(isPerishLine).length ? ` + ${o.items.filter(isPerishLine).length} perecedero(s)` : ''}${o.items.filter(isIgnoredLine).length ? ` · ${o.items.filter(isIgnoredLine).length} ignorada(s), no cuentan` : ''})</small></span><b id="poSub">${fmt(tt.subtotal)}</b></div>
        ${locked && !tt.discount ? '' : `<div class="po-line"><span class="row gap">Descuento global
          <select id="poDiscType" ${locked ? 'disabled' : ''}><option value="pct" ${o.discount_type === 'pct' ? 'selected' : ''}>%</option><option value="amount" ${o.discount_type === 'amount' ? 'selected' : ''}>$</option></select>
          <input id="poDiscVal" class="num" inputmode="decimal" value="${num(o.discount_value) || ''}" placeholder="0" ${locked ? 'disabled' : ''}></span>
          <b id="poDisc" class="neg">${tt.discount ? `−${fmt(tt.discount)}` : fmt(0)}</b></div>
        <label class="check"><input type="checkbox" id="poProrate" ${o.discount_prorate ? 'checked' : ''} ${locked ? 'disabled' : ''}> Repartir el descuento en el costo de cada producto <small class="muted">(al recibir, el costo queda con descuento)</small></label>`}
        ${locked && !tt.tax ? '' : `<div class="po-line"><span class="row gap">Impuestos
          <select id="poTaxType" ${locked ? 'disabled' : ''}><option value="pct" ${o.tax_type === 'pct' ? 'selected' : ''}>%</option><option value="amount" ${o.tax_type === 'amount' ? 'selected' : ''}>$</option></select>
          <input id="poTaxVal" class="num" inputmode="decimal" value="${num(o.tax_value) || ''}" placeholder="0" ${locked ? 'disabled' : ''}></span>
          <b id="poTax">+${fmt(tt.tax)}</b></div>
        <label class="check"><input type="checkbox" id="poTaxProrate" ${o.tax_prorate ? 'checked' : ''} ${locked ? 'disabled' : ''}> Repartir los impuestos en el costo de cada producto <small class="muted">(al recibir, el costo queda con impuestos)</small></label>`}
        <div class="cart-total"><span>Total</span><b id="poTotal">${fmt(tt.total)}</b></div>
      </div>
      ${o.status === 'received' ? `<p class="muted">${o.source === 'tortilla' ? `Pago de tortilla registrado el ${dateTime(o.received_at)} (la existencia se sumó al anotar cada entrega).` : `Recibida el ${dateTime(o.received_at)}. El inventario ya se actualizó.`}${num(o.cash_paid) ? ` Pagada con efectivo de caja: <b>${fmt(o.cash_paid)}</b>.` : ''}</p>` : ''}
      <div class="row gap end wrap">
        ${opts.back ? '<button class="btn ghost" id="poBack"><i class="ic ic-arrow-left"></i> Volver a la ficha</button>' : ''}
        <button class="btn ghost" data-action="close">Cerrar</button>
        ${editing ? `<button class="btn primary" id="poEditSave">Guardar cambios</button>` : !locked ? '<button class="btn" id="poPrint"><i class="ic ic-printer"></i> Imprimir</button>' + (isNew ? '<button class="btn danger ghost" id="poCancel">Descartar</button>' : '<button class="btn danger ghost" id="poCancel">Cancelar orden</button>') + '<button class="btn" id="poSave">Guardar borrador</button><button class="btn primary" id="poReceive">Recibir mercancía</button>' : '<button class="btn" id="poPrint"><i class="ic ic-printer"></i> Imprimir</button>'}
      </div>`, { wide: true, dirty: poDirty, dirtyMsg: isNew ? '¿Salir sin guardar la orden? Se perderán los productos que ya capturaste.' : '¿Salir sin guardar los cambios de la orden?' });
    $('#poBack', m)?.addEventListener('click', () => opts.back());
    $('#poPhoto', m)?.addEventListener('click', async () => { try { window.open(URL.createObjectURL(await ticketBlob(o.ticket_photo)), '_blank'); } catch (e) { toast(e.message, 'err'); } });
    $('#poTkFile', m)?.addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try { ticketFile = { ...(await ticketFileData(f)), name: f.name || 'foto' }; o.no_ticket = false; sync2(); draw(); }
      catch (err) { toast(isPdfFile(f) ? err.message : 'No se pudo leer la imagen', 'err'); }
    });
    $('#poTkDrop', m)?.addEventListener('click', () => { ticketFile = null; sync2(); draw(); });
    $('#poNoTk', m)?.addEventListener('click', () => { o.no_ticket = true; sync2(); draw(); });
    $('#poTicketDisc', m)?.addEventListener('click', () => {
      sync2();
      o.discount_type = 'amount';
      o.discount_value = r2(poTotals(o).subtotal - opts.fromTicket.total);
      draw();
      toast(`Descuento de ${fmt(o.discount_value)} aplicado: el total queda igual al del ticket`, 'ok');
    });
    $('#poTicketTax', m)?.addEventListener('click', () => {
      sync2();
      const t = poTotals(o);
      o.tax_type = 'amount';
      o.tax_value = r2(opts.fromTicket.total - (t.subtotal - t.discount));
      draw();
      toast(`Impuestos de ${fmt(o.tax_value)} aplicados: el total queda igual al del ticket`, 'ok');
    });
    const sync2 = () => {
      o.supplier_id = $('#poSup', m)?.value || '';
      o.expected_date = $('#poDate', m)?.value || '';
      o.notes = $('#poNotes', m)?.value || '';
    };
    $('#poSup', m)?.addEventListener('change', (e) => {
      if (e.target.value === '__new') { sync2(); o.supplier_id = ''; supplierModal(null, (s) => { o.supplier_id = s.id; draw(); }, draw); }
      else $('#poNoSup', m)?.classList.toggle('hidden', !!e.target.value);
    });
    $$('[data-posup]', m).forEach((b) => b.addEventListener('click', () => { sync2(); o.supplier_id = b.dataset.posup; draw(); }));
    // Sin proveedor: se avisa antes de guardar o recibir, con el que sugieren los productos
    const supplierOk = async (receiving) => {
      if (!noSupplier(o)) return true;
      const id = await askSupplier(o, receiving);
      const sel = $('#poSup', m);
      if (id === null) { sel?.scrollIntoView({ block: 'center' }); sel?.focus(); return false; }
      if (id) { o.supplier_id = id; if (sel) sel.value = id; $('#poNoSup', m)?.classList.add('hidden'); }
      return true;
    };
    const assign = (idx, p) => {
      // Otro renglón con el mismo producto: se junta la cantidad (nunca consigo mismo)
      const dup = o.items.findIndex((x, k) => k !== idx && x.product_id === p.id);
      const it = o.items[idx];
      changing.clear();
      if (dup >= 0) { o.items[dup].qty = num(o.items[dup].qty) + num(it.qty || 1); o.items.splice(idx, 1); toast(`${p.name} ya estaba en la orden; se sumó la cantidad`); }
      else {
        if (it.pending && !it.ticket_name) it.ticket_name = it.name;
        const prev = it.product_id ? it.name : '';
        if (it.line && !it.ticket_name) it.ticket_name = it.name;
        it.product_id = p.id; it.name = p.name; it.pending = false; delete it.line;
        // El administrador parte del último costo con este proveedor (si ya se le compró); si no, del costo del producto
        if (!num(it.cost)) it.cost = (isAdmin() && lastSupplierCost(p.id, $('#poSup', m)?.value || o.supplier_id)?.cost) || p.cost || 0;
        if (prev && prev !== p.name) toast(`Cambiado: ${prev} → ${p.name}`, 'ok');
      }
      sync2(); draw();
    };
    // Cada buscador se usa una sola vez (al elegir se redibuja la orden)
    bindCatalogSearch(m, 'poFind', (idx, p) => { const el = $(`.poFind[data-idx="${idx}"]`, m); if (!el || el.dataset.done) return; el.dataset.done = '1'; assign(idx, p); });
    // Cambiar de opinión: elegir otro producto, regresarlo a pendiente o dejarlo como estaba
    $$('.poChange', m).forEach((el) => el.addEventListener('click', () => { sync2(); changing.clear(); changing.add(Number(el.dataset.idx)); draw(); $(`.poFind[data-idx="${el.dataset.idx}"]`)?.focus(); }));
    $$('.poChangeNo', m).forEach((el) => el.addEventListener('click', () => { sync2(); changing.clear(); draw(); }));
    $$('.poToPending', m).forEach((el) => el.addEventListener('click', () => {
      const it = o.items[el.dataset.idx];
      sync2(); changing.clear();
      it.name = it.ticket_name || it.name; it.product_id = ''; it.pending = true; delete it.line;
      toast('El renglón quedó pendiente; al guardar se avisa al administrador', 'ok');
      draw();
    }));
    // Ticket: el renglón pasa a perecederos (cuenta en el gasto, no en el inventario) o a ignorado (tachado, no cuenta)
    $$('.poToLine', m).forEach((el) => el.addEventListener('click', () => {
      const it = o.items[el.dataset.idx];
      sync2(); changing.clear();
      it.name = it.ticket_name || it.name; it.product_id = ''; it.pending = false; it.line = el.dataset.line;
      draw();
    }));
    $$('.poPick', m).forEach((el) => el.addEventListener('click', () => { const p = product(el.dataset.pick); if (p) assign(Number(el.dataset.idx), p); }));
    // Dar de alta el producto pendiente con el nombre y costo del ticket; al guardarlo vuelve a la orden
    $$('.poCreate', m).forEach((el) => el.addEventListener('click', () => {
      sync2();
      const it = o.items[el.dataset.idx];
      productModal(null, { preset: { name: it.name, cost: r2(num(it.cost)), price: r2(num(it.cost) * 1.3) }, onSaved: (rec) => assign(Number(el.dataset.idx), rec), onCancel: draw });
    }));
    // Cantidades y costos: solo se actualiza el renglón y el total (sin volver a dibujar todo)
    const recalc = (idx) => {
      if (idx !== undefined) { const it = o.items[idx]; $(`.poImp[data-idx="${idx}"]`, m).textContent = fmt(num(it.qty) * num(it.cost)); }
      const t = poTotals(o);
      o.total = t.total;
      $('#poSub', m).textContent = fmt(t.subtotal);
      if ($('#poDisc', m)) $('#poDisc', m).textContent = t.discount ? `−${fmt(t.discount)}` : fmt(0);
      if ($('#poTax', m)) $('#poTax', m).textContent = `+${fmt(t.tax)}`;
      $('#poTotal', m).textContent = fmt(t.total);
      $$('.poNet', m).forEach((el) => { el.textContent = fmt(num(o.items[el.dataset.idx].cost) * t.factor); });
      const spread = poSpreads(o, t);
      $$('.poMg', m).forEach((el) => { const it = o.items[el.dataset.idx]; el.innerHTML = lineMarginHtml(it, spread ? num(it.cost) * t.factor : num(it.cost)); });
    };
    $('#poDiscVal', m)?.addEventListener('input', (e) => { o.discount_value = num(e.target.value); recalc(); });
    $('#poDiscVal', m)?.addEventListener('change', () => { sync2(); draw(); });
    $('#poDiscType', m)?.addEventListener('change', (e) => { o.discount_type = e.target.value; sync2(); draw(); });
    $('#poProrate', m)?.addEventListener('change', (e) => { o.discount_prorate = e.target.checked; sync2(); draw(); });
    $('#poTaxVal', m)?.addEventListener('input', (e) => { o.tax_value = num(e.target.value); recalc(); });
    $('#poTaxVal', m)?.addEventListener('change', () => { sync2(); draw(); });
    $('#poTaxType', m)?.addEventListener('change', (e) => { o.tax_type = e.target.value; sync2(); draw(); });
    $('#poTaxProrate', m)?.addEventListener('change', (e) => { o.tax_prorate = e.target.checked; sync2(); draw(); });
    $$('.poQty', m).forEach((el) => el.addEventListener('input', () => { o.items[el.dataset.idx].qty = num(el.value); recalc(el.dataset.idx); }));
    $$('.poCost', m).forEach((el) => el.addEventListener('input', () => { o.items[el.dataset.idx].cost = num(el.value); recalc(el.dataset.idx); }));
    $$('.poDel', m).forEach((el) => el.addEventListener('click', () => { o.items.splice(el.dataset.idx, 1); sync2(); draw(); }));
    // Agregar un producto: se elige su tarjeta (o se escanea) y entra como renglón nuevo con cantidad 1;
    // si ya estaba en la orden se le suma 1. Queda seleccionada su cantidad para corregirla; Enter vuelve al buscador.
    const addProduct = (p) => {
      sync2();
      changing.clear();
      let idx = o.items.findIndex((x) => x.product_id === p.id);
      if (idx >= 0) { o.items[idx].qty = num(o.items[idx].qty) + 1; toast(`${p.name} ya estaba en la orden; se sumó 1`); }
      else {
        o.items.push({ product_id: p.id, name: p.name, qty: 1, cost: (isAdmin() && lastSupplierCost(p.id, o.supplier_id)?.cost) || p.cost || 0 });
        idx = o.items.length - 1;
      }
      draw();
      const q = $(`.poQty[data-idx="${idx}"]`);
      if (q) { q.focus(); q.select(); }
    };
    bindCatalogSearch(m, 'poAddFind', (_i, p) => { const el = $('.poAddFind', m); if (!el || el.dataset.done) return; el.dataset.done = '1'; addProduct(p); });
    $('#poScan', m)?.addEventListener('click', () => {
      sync2();
      scanCamera((code) => { const p = productByScan(code); if (p) addProduct(p); else { toast(`No hay ningún producto con el código ${code}`, 'err'); draw(); } }, { onCancel: () => draw() });
    });
    $$('.poQty', m).forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); $('.poAddFind', m)?.focus(); } }));
    $('#poPrint', m)?.addEventListener('click', () => { sync2(); printPO(o); });
    // Revisa la orden antes de guardarla (no aplica al cancelar)
    const validate = (forReceive = false) => {
      o.items = o.items.filter((i) => (i.product_id || isPendingLine(i) || isPerishLine(i) || isIgnoredLine(i)) && num(i.qty) > 0);
      if (!o.items.some((i) => !isIgnoredLine(i))) return 'Agrega al menos un producto';
      const nPend = pendingLines(o).length;
      if (forReceive && nPend) return `Hay ${nPend} producto${nPend === 1 ? '' : 's'} pendiente${nPend === 1 ? '' : 's'} de dar de alta: búscalo${nPend === 1 ? '' : 's'} o créalo${nPend === 1 ? '' : 's'} antes de recibir`;
      const t = poTotals(o);
      if (o.discount_type === 'pct' && num(o.discount_value) > 100) return 'El descuento no puede ser mayor a 100%';
      if (o.discount_type === 'amount' && num(o.discount_value) > t.subtotal) return 'El descuento no puede ser mayor al subtotal';
      if (o.tax_type === 'pct' && num(o.tax_value) > 100) return 'Los impuestos no pueden ser mayores a 100%';
      return '';
    };
    // Solo los renglones que cambiaron respecto a lo ya guardado (al editar una orden recibida)
    const oddLines = (prev = []) => o.items.filter((i) => i.product_id && product(i.product_id) && !prev.some((x) => x.product_id === i.product_id && num(x.qty) === num(i.qty) && num(x.cost) === num(i.cost)))
      .map((i) => oddBuy(product(i.product_id), num(i.qty), r2(netCost(o, i))));
    const persist = async (status, { cashPaid = 0 } = {}) => {
      if (status === 'cancelled') {
        // Una orden nueva que nunca se guardó solo se descarta: no gasta folio ni deja registro
        if (isNew) { closeModal(); toast('Orden descartada'); return opts.back?.(); }
        const saved = S.pos.find((x) => x.id === o.id);
        closeModal();
        await saveMany([['purchase_orders', { ...(saved || o), status: 'cancelled' }]]);
        toast('Orden cancelada', 'ok');
        return opts.back?.();
      }
      const err = validate(status === 'received');
      if (err) return toast(err, 'err');
      const t = poTotals(o);
      if (!o.folio) o.folio = await nextFolio('OC');
      o.supplier_name = S.suppliers.find((s) => s.id === o.supplier_id)?.name || (o.supplier_id ? o.supplier_name || '' : '');
      o.status = status;
      o.subtotal = t.subtotal;
      o.discount_amount = t.discount;
      o.tax_amount = t.tax;
      o.total = t.total;
      for (const i of o.items) { if (isIgnoredLine(i)) delete i.net_cost; else i.net_cost = Math.round(num(i.cost) * t.factor * 10000) / 10000; }
      // Foto (o PDF) del ticket elegida en esta orden: se sube antes de guardar. Si no se puede, la orden se guarda sin ella.
      if (ticketFile && !o.ticket_photo && !S.previewAs) {
        const pdf = ticketFile.type === 'application/pdf';
        const path = `app/${new Date().toISOString().slice(0, 7)}/${o.id}.${pdf ? 'pdf' : 'jpg'}`;
        toast('Guardando la foto del ticket…');
        try {
          await sync.uploadPrivateFile(TICKET_BUCKET, path, b64ToBlob(ticketFile.b64, ticketFile.type));
          o.ticket_photo = path; o.no_ticket = false; ticketFile = null;
        } catch (e) {
          toast(`La orden se guardó sin la foto del ticket (${e.name === 'TimeoutError' ? 'la subida tardó demasiado' : e.message})`, 'err');
        }
      }
      const pairs = [['purchase_orders', o]];
      if (status === 'received') {
        o.received_at = new Date().toISOString();
        o.cash_paid = cashPaid || 0;
        o.cash_session_id = cashPaid ? S.session.id : null;
        if (cashPaid) pairs.push(purchasePayment(o, cashPaid));
        const updateCost = $('#poUpdCost')?.checked ?? true;
        // Solo los productos del catálogo suman inventario (los perecederos e ignorados del ticket no)
        for (const i of o.items) {
          if (!i.product_id) continue;
          pairs.push(movement(i.product_id, num(i.qty), 'purchase', o.id, `Compra ${o.folio}`));
          const p = product(i.product_id);
          const c = r2(netCost(o, i));
          if (updateCost && p && c && c !== Number(p.cost)) pairs.push(['products', { ...p, cost: c }]);
        }
      }
      closeModal();
      await saveMany(pairs, { source: 'purchase', ref_id: o.id, note: `Compra ${o.folio}${t.discount && o.discount_prorate ? ` (desc. ${discLabel(o)})` : ''}${t.tax && o.tax_prorate ? ` (imp. ${taxLabel(o)})` : ''}` });
      toast(status === 'received' ? `Mercancía recibida e inventario actualizado${cashPaid ? ` · egreso de caja ${fmt(cashPaid)}` : ''}` : 'Orden guardada', 'ok');
      opts.back?.();
      // Al administrador se le avisa aquí mismo; a los demás administradores les llega la notificación
      if (status === 'received' && isAdmin()) { if (lowMarginLines(o).length) lowMarginModal(o); }
    };
    // Orden manual sin foto del ticket y sin marcar "no tiene ticket": advertencia antes de guardar o recibir
    const ticketOk = async () => {
      if (!asksTicket || o.ticket_photo || ticketFile || o.no_ticket) return true;
      if (!await ask('Esta orden no tiene foto del ticket. Sin ella no queda respaldo de la compra. ¿Recibirla sin ticket?', { yes: 'Recibir sin ticket', no: 'Agregar la foto', danger: false, safe: true })) {
        $('#poTkFile', m)?.closest('.po-ticket')?.scrollIntoView({ block: 'center' });
        return false;
      }
      o.no_ticket = true;
      return true;
    };
    // El borrador se puede guardar sin foto (aún no se compra); se pregunta al recibir la mercancía
    $('#poSave', m)?.addEventListener('click', async () => {
      sync2();
      const err = validate();
      if (err) return toast(err, 'err');
      if (await supplierOk(false)) persist('draft');
    });
    $('#poEditSave', m)?.addEventListener('click', async () => {
      sync2();
      const err = validate(true);
      if (err) return toast(err, 'err');
      if (!await supplierOk(true)) return;
      editConfirm();
    });
    $('#poCancel', m)?.addEventListener('click', async () => {
      if (await ask(isNew ? '¿Descartar esta orden? No se guardará nada.' : '¿Cancelar esta orden? No afecta existencias ni costos.')) persist('cancelled');
    });
    $('#poReceive', m)?.addEventListener('click', async () => {
      sync2();
      const err = validate(true);
      if (err) return toast(err, 'err');
      if (!await supplierOk(true) || !await ticketOk()) return;
      receiveModal();
    });
    // --- Edición de una orden ya recibida ---
    // Cantidad por producto del catálogo (lo que suma inventario)
    const qtyByProduct = (x) => {
      const mm = new Map();
      for (const i of x.items || []) if (i.product_id && !isIgnoredLine(i)) mm.set(i.product_id, r2((mm.get(i.product_id) || 0) + num(i.qty)));
      return mm;
    };
    const lineName = (pid) => product(pid)?.name || o.items.find((i) => i.product_id === pid)?.name || original.items.find((i) => i.product_id === pid)?.name || 'Producto';
    const stockDiffs = () => {
      const before = qtyByProduct(original), after = qtyByProduct(o);
      return [...new Set([...before.keys(), ...after.keys()])].map((pid) => ({ pid, before: before.get(pid) || 0, after: after.get(pid) || 0, d: r2((after.get(pid) || 0) - (before.get(pid) || 0)) })).filter((x) => x.d);
    };
    // ¿Cambió algo que importe? (lo mismo que revisa el aviso al administrador)
    const editKey = (x) => JSON.stringify([x.supplier_id || '', x.notes || '', x.expected_date || '', r2(poTotals(x).total), num(x.discount_value), x.discount_type, x.discount_prorate !== false, num(x.tax_value), x.tax_type, x.tax_prorate !== false,
      (x.items || []).map((i) => [i.product_id || '', i.name, i.line || '', num(i.qty), num(i.cost)])]);
    const editConfirm = () => {
      const t = poTotals(o);
      const diffs = stockDiffs();
      const oldPaid = num(original.cash_paid), oldTotal = num(original.total ?? poTotals(original).total);
      if (editKey(o) === editKey(original)) return toast('No hiciste cambios a la orden');
      // Si se había pagado todo con efectivo de caja, se propone pagar el nuevo total; si fue una parte, la misma (sin pasar del total)
      const suggested = oldPaid && Math.abs(oldPaid - oldTotal) < 0.005 ? t.total : Math.min(oldPaid, t.total);
      openModal(`<h2><i class="ic ic-edit"></i> Guardar cambios de ${esc(o.folio)}</h2>
        <div class="po-facts"><div class="po-fact"><span>Total antes</span><b>${fmt(oldTotal)}</b></div><div class="po-fact"><span>Total ahora</span><b>${fmt(t.total)}</b></div>
          <div class="po-fact"><span>Diferencia</span><b class="${t.total - oldTotal > 0 ? 'neg' : t.total - oldTotal < 0 ? 'pos' : ''}">${t.total - oldTotal > 0 ? '+' : t.total - oldTotal < 0 ? '−' : ''}${fmt(Math.abs(r2(t.total - oldTotal)))}</b></div></div>
        ${diffs.length ? `<p>El inventario se ajusta con la diferencia:</p>
          <div class="table-wrap po-diff"><table class="table compact"><thead><tr><th>Producto</th><th class="r">Antes</th><th class="r">Ahora</th><th class="r">Inventario</th></tr></thead>
          <tbody>${diffs.map((x) => `<tr><td>${esc(lineName(x.pid))}</td><td class="r">${x.before}</td><td class="r">${x.after}</td><td class="r ${x.d > 0 ? 'pos' : 'neg'}">${x.d > 0 ? '+' : '−'}${Math.abs(x.d)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="muted">Las cantidades no cambian: el inventario queda igual.</p>'}
        <label class="check"><input type="checkbox" id="peCost" checked> Actualizar el costo de los productos con el de esta orden <small class="muted">(solo los que cambiaron y no se han vuelto a comprar después)</small></label>
        <fieldset class="cashpay"><legend>Pago con efectivo de la caja</legend>
          <p class="muted">Antes: <b>${oldPaid ? fmt(oldPaid) : 'no se pagó con efectivo de caja'}</b></p>
          <label>Total pagado con efectivo de caja<input id="pePaid" class="num" inputmode="decimal" value="${r2(suggested)}"></label>
          <p id="peNote"></p>
          ${S.session ? `<small class="muted">Caja ${esc(S.session.folio)} · efectivo esperado ${fmt(sessionSummary(S.session).expected)}</small>` : '<small class="low"><i class="ic ic-lock"></i> La caja está cerrada: para cambiar el pago con efectivo primero hay que abrirla.</small>'}
        </fieldset>
        <p class="muted"><small>Se avisará al administrador de estos cambios.</small></p>
        <div class="row gap end wrap"><button class="btn ghost" id="peBack"><i class="ic ic-arrow-left"></i> Volver a la orden</button>
          ${S.session ? '' : '<button class="btn" id="peOpen"><i class="ic ic-wallet"></i> Abrir caja</button>'}
          <button class="btn primary" id="peOk">Guardar cambios</button></div>`, { wide: true });
      const note = () => {
        const d = r2(r2(num($('#pePaid').value)) - oldPaid);
        $('#peNote').innerHTML = !d ? '<small class="muted">Sin movimiento de caja.</small>'
          : d > 0 ? `<small>Se registrará un <b>egreso</b> de caja de <b>${fmt(d)}</b> (pago adicional al proveedor).</small>`
            : `<small>Se registrará un <b>ingreso</b> a la caja de <b>${fmt(-d)}</b> (lo que devolvió el proveedor).</small>`;
      };
      note();
      $('#pePaid').addEventListener('input', note);
      $('#peBack').addEventListener('click', () => draw());
      $('#peOpen')?.addEventListener('click', () => openCashModal(editConfirm));
      $('#peOk').addEventListener('click', async () => {
        const paid = r2(num($('#pePaid').value));
        if (paid < 0) return toast('El pago no puede ser negativo', 'err');
        if (paid > t.total) return toast('El pago con efectivo no puede ser mayor al total de la compra', 'err');
        const d = r2(paid - oldPaid);
        if (d && !S.session) return toast('La caja está cerrada. Ábrela para registrar el ajuste del pago con efectivo.', 'err');
        if (d > 0 && d > sessionSummary(S.session).expected && !await ask('El pago adicional es mayor al efectivo que debería haber en caja. ¿Registrarlo de todos modos?')) return;
        if (!await sensible(oddLines(original.items))) return;
        persistEdit({ paid, updateCost: $('#peCost').checked });
      });
    };
    const persistEdit = async ({ paid, updateCost }) => {
      const t = poTotals(o);
      const diffs = stockDiffs();
      o.supplier_name = S.suppliers.find((s) => s.id === o.supplier_id)?.name || (o.supplier_id ? o.supplier_name || '' : '');
      o.subtotal = t.subtotal;
      o.discount_amount = t.discount;
      o.tax_amount = t.tax;
      o.total = t.total;
      for (const i of o.items) { if (isIgnoredLine(i)) delete i.net_cost; else i.net_cost = Math.round(num(i.cost) * t.factor * 10000) / 10000; }
      if (!canEditReceived(original)) { closeModal(); return toast('Ya pasó el día en que se recibió esta orden: solo el administrador puede editarla', 'err'); }
      o.edited_at = new Date().toISOString();
      o.edited_by = userName();
      const pairs = [['purchase_orders', o]];
      for (const x of diffs) pairs.push(movement(x.pid, x.d, 'purchase', o.id, `Edición de compra ${o.folio}`));
      if (updateCost) {
        for (const pid of qtyByProduct(o).keys()) {
          const i = o.items.find((y) => y.product_id === pid && !isIgnoredLine(y));
          const oi = original.items.find((y) => y.product_id === pid && !isIgnoredLine(y));
          const c = r2(netCost(o, i));
          if (oi && c === r2(netCost(original, oi))) continue; // su costo no cambió en esta edición
          // Si después de esta orden se volvió a comprar, el costo actual del producto ya es el de esa compra
          const newer = S.pos.some((x) => x.id !== o.id && x.status === 'received' && String(x.received_at) > String(o.received_at) && (x.items || []).some((y) => y.product_id === pid));
          const p = product(pid);
          if (!newer && p && c && c !== Number(p.cost)) pairs.push(['products', { ...p, cost: c }]);
        }
      }
      const d = r2(paid - num(original.cash_paid));
      if (d) {
        pairs.push(['cash_movements', {
          id: uuid(), session_id: S.session.id, type: d > 0 ? 'out' : 'in', kind: 'purchase', amount: Math.abs(d),
          reason: `${d > 0 ? 'Pago adicional' : 'Reembolso de compra'} ${o.folio}${o.supplier_name ? ` · ${o.supplier_name}` : ''} (compra editada)`, user_name: userName(), device_id: S.device.id,
        }]);
        o.cash_session_id = S.session.id;
      }
      o.cash_paid = paid;
      if (!paid) o.cash_session_id = null;
      // Registro de cambios: se guarda en la orden misma (quién, cuándo, totales y qué cambió)
      o.edit_log = [...(Array.isArray(original.edit_log) ? original.edit_log : []), {
        at: o.edited_at, by: o.edited_by, total_before: num(original.total), total_after: o.total,
        cash_before: num(original.cash_paid), cash_after: paid, changes: poChangeLines(original, o),
      }];
      closeModal();
      await saveMany(pairs, { source: 'purchase', ref_id: o.id, note: `Edición de compra ${o.folio}` });
      toast(`Cambios guardados${diffs.length ? ' · inventario ajustado' : ''}${d ? ` · ${d > 0 ? 'egreso' : 'ingreso'} de caja ${fmt(Math.abs(d))}` : ''}`, 'ok');
      const saved = S.pos.find((x) => x.id === o.id) || o;
      poModal(saved, { back: opts.back });
      if (isAdmin()) { if (lowMarginLines(saved).length) lowMarginModal(saved); }
    };
    // Confirmación de recepción + pregunta de pago con efectivo de la caja
    const receiveModal = () => {
    const total = poTotals(o).total;
    openModal(`<h2>Recibir mercancía</h2>
      <p>${o.items.filter((i) => i.product_id).length} producto(s)${o.items.some(isPerishLine) ? ` + ${o.items.filter(isPerishLine).length} perecedero(s) que no suman inventario` : ''} · total <b>${fmt(total)}</b>. Se sumarán al inventario${poSpreads(o) ? ` y se actualizará su costo con ${[poTotals(o).discount && o.discount_prorate !== false ? 'el descuento' : '', poTotals(o).tax && o.tax_prorate !== false ? 'los impuestos' : ''].filter(Boolean).join(' y ')} repartido${poTotals(o).tax && o.tax_prorate !== false ? 's' : ''}` : ' y se actualizará su costo'}.</p>
      <label class="check"><input type="checkbox" id="poUpdCost" checked> Actualizar el costo de los productos con el de esta compra</label>
      ${cashPayHtml(total)}
      <div class="row gap end wrap"><button class="btn ghost" id="rcBack"><i class="ic ic-arrow-left"></i> Volver a la orden</button>
        ${S.session ? '' : '<button class="btn" id="rcOpen"><i class="ic ic-wallet"></i> Abrir caja</button>'}
        <button class="btn primary" id="rcOk">Recibir mercancía</button></div>`);
    bindCashPay();
    $('#rcBack').addEventListener('click', () => draw());
    $('#rcOpen')?.addEventListener('click', () => openCashModal(receiveModal));
    $('#rcOk').addEventListener('click', async () => {
      const pay = readCashPay(total);
      if (pay.error) return toast(pay.error, 'err');
      if (pay.amount && pay.amount > sessionSummary(S.session).expected && !await ask('El pago es mayor al efectivo que debería haber en caja. ¿Registrarlo de todos modos?')) return;
      if (!await sensible(oddLines())) return;
      persist('received', { cashPaid: pay.amount });
    });
    };
  };
  draw();
}

function suggestModal() {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const sold = new Map();
  for (const m of S.movements) if (m.created_at >= since && (m.type === 'sale' || m.type === 'sale_cancel' || m.type === 'sale_return')) sold.set(m.product_id, (sold.get(m.product_id) || 0) - Number(m.qty));
  const list = S.products.filter(isLow).map((p) => {
    const st = stockOf(p.id);
    const s30 = r2(sold.get(p.id) || 0);
    // Meta: cubrir ~30 días de venta, o el doble del mínimo si se vende poco
    const target = Math.max((Number(p.min_stock) || 0) * 2, Math.ceil(s30));
    return { p, st, s30, qty: Math.max(1, Math.ceil(target - st)), on: true };
  }).sort((a, b) => (a.st - (a.p.min_stock || 0)) - (b.st - (b.p.min_stock || 0)) || b.s30 - a.s30);
  const untracked = S.products.filter((p) => p.active !== false && !S.tracked.has(p.id)).length;
  if (!list.length) {
    return openModal(`<h2>Existencia baja</h2><p class="row gap"><span class="pos"><i class="ic ic-check"></i></span> No hay productos con existencia baja.</p>
      <p class="muted">Se sugieren los productos que llevan control de existencia y están en su <b>existencia mínima</b> o por debajo. Para que un producto se sugiera, ponle su mínimo en <b>Productos → Editar</b>.${untracked ? ` Hay ${untracked} productos sin control de existencia (perecederos o que no manejan inventario); esos no se sugieren.` : ''}</p>
      <div class="row end"><button class="btn primary" data-action="close">Entendido</button></div>`);
  }
  const draw = () => {
    const chosen = list.filter((x) => x.on);
    openModal(`<h2>Existencia baja</h2>
      <p class="muted">${list.length} producto(s) en su mínimo o por debajo. La cantidad sugerida cubre ~30 días de venta (o el doble del mínimo). Ajusta lo que quieras y crea la orden.${list.some((x) => x.p.priority === true) ? ' Los <b>prioritarios</b> van resaltados.' : ''}</p>
      <div class="table-wrap"><table class="table compact"><thead><tr>
        <th><input type="checkbox" id="sgAll" ${chosen.length === list.length ? 'checked' : ''}></th><th>Producto</th><th class="r">Exist.</th><th class="r">Mín.</th><th class="r">Vendidos 30 d</th><th class="r">Pedir</th>${can('see_costs') ? '<th class="r">Costo</th>' : ''}</tr></thead>
      <tbody>${list.map((x, i) => `<tr class="${x.on ? '' : 'inactive'}${x.p.priority === true ? ' sg-prio' : ''}">
        <td><input type="checkbox" class="sgOn" data-i="${i}" ${x.on ? 'checked' : ''}></td>
        <td><span class="sg-name">${esc(x.p.name)}</span>${x.p.priority === true ? ' <span class="badge prio"><i class="ic ic-flag"></i> Prioritario</span>' : ''}</td><td class="r low">${x.st}</td><td class="r">${x.p.min_stock || 0}</td><td class="r">${x.s30}</td>
        <td class="r"><input class="sgQty num" data-i="${i}" value="${x.qty}" inputmode="decimal"></td>
        ${can('see_costs') ? `<td class="r">${fmt(x.p.cost)}</td>` : ''}</tr>`).join('')}</tbody></table></div>
      <div class="row gap end wrap"><button class="btn ghost" data-action="close">Cancelar</button>
        <button class="btn primary" id="sgGo" ${chosen.length ? '' : 'disabled'}>Crear orden con ${chosen.length} producto(s)</button></div>`, { wide: true });
    $('#sgAll').addEventListener('change', (e) => { list.forEach((x) => { x.on = e.target.checked; }); draw(); });
    $$('.sgOn').forEach((el) => el.addEventListener('change', () => { list[el.dataset.i].on = el.checked; draw(); }));
    $$('.sgQty').forEach((el) => el.addEventListener('input', () => { list[el.dataset.i].qty = num(el.value); }));
    $('#sgGo').addEventListener('click', () => {
      const items = list.filter((x) => x.on && x.qty > 0).map((x) => ({ product_id: x.p.id, name: x.p.name, qty: x.qty, cost: x.p.cost || 0 }));
      if (!items.length) return toast('Elige al menos un producto con cantidad', 'err');
      poModal({ id: uuid(), folio: '', supplier_id: '', status: 'draft', source: 'manual', expected_date: '', notes: 'Pedido por existencia baja', total: 0, items });
    });
  };
  draw();
}

function printPO(o) {
  const sup = S.suppliers.find((s) => s.id === o.supplier_id);
  $('#printArea').innerHTML = `<div class="ticket po"><h3>${esc(S.settings.business_name)}</h3><h4>Orden de compra ${esc(o.folio || '(borrador)')}</h4>
    <p>Proveedor: ${esc(sup?.name || o.supplier_name || '—')}${o.expected_date ? ` · Entrega: ${esc(o.expected_date)}` : ''}</p>
    <table><tr><th>Producto</th><th class="r">Cant.</th><th class="r">Costo</th><th class="r">Importe</th></tr>${o.items.map((i) => { const x = (v) => (isIgnoredLine(i) ? `<s>${v}</s>` : v); return `<tr><td>${x(esc(i.name))}${isIgnoredLine(i) ? ' (ignorado)' : isPerishLine(i) ? ' (perecederos)' : ''}</td><td class="r">${x(i.qty)}</td><td class="r">${x(fmt(i.cost))}</td><td class="r">${x(fmt(num(i.qty) * num(i.cost)))}</td></tr>`; }).join('')}</table>
    ${(() => { const t = poTotals(o); return t.discount || t.tax ? `<p class="r">Subtotal ${fmt(t.subtotal)}${t.discount ? `<br>Descuento ${o.discount_type === 'pct' ? `${num(o.discount_value)}% ` : ''}−${fmt(t.discount)}` : ''}${t.tax ? `<br>Impuestos ${o.tax_type === 'pct' ? `${num(o.tax_value)}% ` : ''}+${fmt(t.tax)}` : ''}</p>` : ''; })()}
    <p class="r"><b>Total ${fmt(poTotals(o).total)}</b></p><p>${esc(o.notes || '')}</p></div>`;
  window.print();
}

function suppliersModal() {
  openModal(`<h2>Proveedores</h2>
    <div class="list">${S.suppliers.map((s) => `<div class="list-row"><div><b>${esc(s.name)}</b><br><small class="muted">${esc([s.contact, s.phone, s.email].filter(Boolean).join(' · '))}</small></div><button class="btn sm" data-sup="${s.id}">Editar</button></div>`).join('') || '<p class="muted">Sin proveedores.</p>'}</div>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cerrar</button><button class="btn primary" id="supNew">+ Nuevo</button></div>`);
  $('#supNew').addEventListener('click', () => supplierModal(null, suppliersModal, suppliersModal));
  $$('[data-sup]').forEach((b) => b.addEventListener('click', () => supplierModal(S.suppliers.find((s) => s.id === b.dataset.sup), suppliersModal, suppliersModal)));
}
function supplierModal(s, onSaved, onCancel) {
  const isNew = !s;
  s = s || { id: uuid(), name: '', contact: '', phone: '', email: '', notes: '' };
  openModal(`<h2>${s.name ? 'Editar' : 'Nuevo'} proveedor</h2><form id="sForm" class="form-grid">
    <label class="span2">Nombre<input name="name" value="${esc(s.name)}" required></label>
    <label>Contacto<input name="contact" value="${esc(s.contact)}"></label>
    <label>Teléfono<input name="phone" value="${esc(s.phone)}" inputmode="tel"></label>
    <label class="span2">Correo<input name="email" value="${esc(s.email)}" type="email"></label>
    <label class="span2">Notas<input name="notes" value="${esc(s.notes)}"></label>
    <label class="check span2"><input type="checkbox" id="sNoVisits" ${s.no_visits === true ? 'checked' : ''}> No predecir sus visitas <small class="muted">(p. ej. una tienda a la que vas a comprar)</small></label></form>
    ${!isNew && isAdmin() ? (() => { const rows = supplierProductCosts(s.id); return `<details class="sc-box"><summary><i class="ic ic-tag"></i> Últimos costos de este proveedor${rows.length ? ` <small class="muted">(${rows.length} producto${rows.length === 1 ? '' : 's'})</small>` : ''}</summary>${supplierCostsHtml(rows, { by: 'product' })}</details>`; })() : ''}
    <div class="row gap end wrap">${isNew || !isAdmin() ? '' : '<button class="btn danger ghost" id="sDel">Eliminar</button><span class="grow"></span>'}<button class="btn ghost" id="sCancel">Cancelar</button><button class="btn primary" id="sSave">Guardar</button></div>`);
  $('#sCancel').addEventListener('click', () => { closeModal(); onCancel?.(); });
  if (!isNew) bindSupplierCosts($('#modal'), () => supplierModal(S.suppliers.find((x) => x.id === s.id) || s, onSaved, onCancel));
  // Eliminar: se marca como borrado; las órdenes de compra que lo usan conservan su nombre
  $('#sDel')?.addEventListener('click', async () => {
    if (!isAdmin()) return toast('Solo el administrador puede eliminar proveedores', 'err');
    const used = S.pos.filter((o) => o.supplier_id === s.id).length;
    const open = S.pos.filter((o) => o.supplier_id === s.id && !['received', 'cancelled'].includes(o.status)).length;
    if (!await ask(`¿Eliminar el proveedor ${s.name}?${used ? `\n\n${used} orden(es) de compra lo usan${open ? ` (${open} sin recibir)` : ''}; conservan su nombre.` : ''}`)) return;
    closeModal();
    await saveMany([['suppliers', { ...s, deleted: true }]]);
    toast(`Proveedor ${s.name} eliminado`, 'ok');
    onCancel?.();
  });
  $('#sSave').addEventListener('click', async () => {
    const f = Object.fromEntries(new FormData($('#sForm')));
    if (!f.name.trim()) return toast('El nombre es obligatorio', 'err');
    const rec = { ...s, ...f, name: f.name.trim(), no_visits: $('#sNoVisits').checked };
    closeModal();
    await saveMany([['suppliers', rec]]);
    onSaved?.(rec);
  });
}

// --- Ticket de compra con IA ---
async function imageToBase64(file, max = 1600) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85).split(',')[1];
}
// PDF del ticket: se manda tal cual a la IA (en base64), sin pasar por el lienzo
const PDF_MAX = 5 * 1024 * 1024;
const blobToBase64 = (blob) => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => fail(new Error('No se pudo leer el archivo')); r.readAsDataURL(blob); });
const isPdfFile = (f) => f?.type === 'application/pdf' || /\.pdf$/i.test(f?.name || '');
const b64ToBlob = (b64, type) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
// Foto o PDF elegido → { b64, type } listo para la IA o para guardarse con la orden
async function ticketFileData(f) {
  if (isPdfFile(f)) {
    if (f.size > PDF_MAX) throw new Error('El PDF pesa más de 5 MB');
    return { b64: await blobToBase64(f), type: 'application/pdf' };
  }
  return { b64: await imageToBase64(f), type: 'image/jpeg' };
}
function ticketAIModal(ctx = {}) {
  if (!navigator.onLine) return toast('El análisis con IA necesita internet. Puedes capturar la orden a mano.', 'err');
  if (!sync.status.loggedIn) return toast('Configura Supabase e inicia sesión en Ajustes para usar la IA', 'err');
  openModal(`<h2><i class="ic ic-sparkles"></i> Analizar ticket de compra</h2>
    <p>Toma una foto del ticket o factura del proveedor. La IA leerá los productos, cantidades y costos, y los relacionará con tu catálogo para que solo revises y confirmes.</p>
    ${ctx.inbox ? `<p class="muted"><small>Ticket recibido por Telegram${ctx.inbox.sender_name ? ` de <b>${esc(ctx.inbox.sender_name)}</b>` : ''} · ${dateTime(ctx.inbox.created_at)}</small></p>` : '<label class="file-drop"><input type="file" id="tkFile" accept="image/*,application/pdf"><span><i class="ic ic-camera"></i> Tomar foto o elegir imagen o PDF</span></label>'}
    <img id="tkPreview" class="tk-preview hidden" alt="">
    <p id="tkPdf" class="info hidden"><i class="ic ic-file"></i> <span>Ticket en PDF listo para analizar.</span></p>
    <div id="tkStatus"></div>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn accent" id="tkGo" disabled>Analizar</button></div>`);
  let b64 = null;
  let type = 'image/jpeg';
  // Vista previa: la foto, o un aviso si es PDF
  const preview = () => {
    const pv = $('#tkPreview'); if (!pv) return false;
    const pdf = type === 'application/pdf';
    pv.classList.toggle('hidden', pdf);
    if (!pdf) pv.src = `data:image/jpeg;base64,${b64}`;
    $('#tkPdf').classList.toggle('hidden', !pdf);
    return true;
  };
  // Ticket de Telegram: se descarga la foto (o el PDF) y se analiza de una vez
  if (ctx.inbox) {
    const pdf = isPdfPath(ctx.inbox.photo_path);
    $('#tkStatus').innerHTML = `<p class="center"><span class="spinner"></span> Descargando ${pdf ? 'el PDF' : 'la foto'}…</p>`;
    ticketBlob(ctx.inbox.photo_path).then(async (blob) => {
      if (pdf) { b64 = await blobToBase64(blob); type = 'application/pdf'; } else b64 = await imageToBase64(blob);
      if (!preview()) return;
      $('#tkGo').disabled = false; $('#tkStatus').innerHTML = '';
      $('#tkGo').click();
    }).catch((e) => { if ($('#tkStatus')) $('#tkStatus').innerHTML = `<p class="warn">${esc(e.message)}</p>`; });
  }
  $('#tkFile')?.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      ({ b64, type } = await ticketFileData(f));
      preview();
      $('#tkGo').disabled = false;
    } catch (err) { toast(isPdfFile(f) ? err.message : 'No se pudo leer la imagen', 'err'); }
  });
  $('#tkGo').addEventListener('click', async () => {
    blockInPreview(); // en vista previa no se consume la IA
    $('#tkGo').disabled = true;
    $('#tkStatus').innerHTML = '<p class="center"><span class="spinner"></span> Leyendo el ticket… (puede tardar unos segundos)</p>';
    try {
      const catalog = S.products.map((p) => ({ id: p.id, name: p.name, sku: p.sku || '', barcode: codesOf(p).join(' / ') }));
      const suppliers = S.suppliers.map((s) => s.name);
      const res = await sync.callFunction('analyze-ticket', { image_base64: b64, media_type: type, products: catalog, suppliers });
      // Foto (o PDF) elegida aquí: se guarda con la orden (al continuar) igual que las que llegan por Telegram
      ticketReviewModal(res, ctx.inbox ? ctx : { ...ctx, photoB64: b64, photoType: type });
    } catch (e) {
      $('#tkStatus').innerHTML = `<p class="warn">No se pudo analizar: ${esc(e.message)}</p>`;
      $('#tkGo').disabled = false;
    }
  });
}
// ---------- coincidencias de texto (ticket con IA → catálogo) ----------
// Los tickets abrevian ("SAB ORIG 45G", "COCA COLA 600ML"): se compara por palabras, aceptando que una sea
// el inicio de otra (sab → sabritas), con más peso a las palabras raras (marca, sabor) que a las comunes,
// y cuidando que la presentación (600 ml, 1 l, 45 g) coincida.
const MATCH_STOP = new Set(['de', 'la', 'el', 'los', 'las', 'con', 'sin', 'en', 'y', 'a', 'al', 'del', 'para', 'por', 'pza', 'pzas', 'pz', 'pieza', 'piezas', 'paq', 'cu', 'x', 'c', 'u', 'un', 'una']);
const UNIT_ALIAS = { ml: 'ml', mls: 'ml', l: 'l', lt: 'l', lts: 'l', litro: 'l', litros: 'l', g: 'g', gr: 'g', grs: 'g', gramos: 'g', grm: 'g', kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', oz: 'oz', pz: 'pz', pzs: 'pz' };
function matchTokens(text) {
  const s = norm(text).replace(/(\d)\s*([a-z]+)/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d),(\d)/g, '$1.$2').replace(/[^a-z0-9ñ.]+/g, ' ');
  const words = [];
  const sizes = [];
  const nums = []; // números de la presentación tal cual (600, 2.5): para quien escribe "coca 600" sin unidad
  const parts = s.split(' ').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i].replace(/^\.+|\.+$/g, '');
    if (!w) continue;
    if (/^\d+(\.\d+)?$/.test(w)) {
      const u = UNIT_ALIAS[parts[i + 1]];
      let v = Number(w);
      if (u) {
        i++;
        // Presentación normalizada: 1 l = 1000 ml, 1 kg = 1000 g
        const [val, unit] = u === 'l' ? [v * 1000, 'ml'] : u === 'kg' ? [v * 1000, 'g'] : [v, u];
        sizes.push(`${Math.round(val * 100) / 100}${unit}`);
        nums.push(String(v));
      } else words.push(String(v));
      continue;
    }
    if (w.length < 2 || MATCH_STOP.has(w)) continue;
    words.push(w);
  }
  return { words: [...new Set(words)], sizes: [...new Set(sizes)], nums: [...new Set(nums)] };
}
let matchIndex = null;
function buildMatchIndex() {
  if (matchIndex && matchIndex.src === S.products) return matchIndex;
  const items = S.products.filter((p) => p.active !== false).map((p) => ({ p, ...matchTokens(p.name) }));
  const df = new Map();
  for (const it of items) for (const w of it.words) df.set(w, (df.get(w) || 0) + 1);
  const n = items.length || 1;
  const idf = (w) => Math.log(1 + n / (1 + (df.get(w) || 0)));
  matchIndex = { src: S.products, items, idf };
  return matchIndex;
}
// Qué tanto se parecen dos palabras: igual = 1; una empieza con la otra (≥ 3 letras) = 0.85;
// abreviatura con letras salteadas, misma inicial ("vde" → verde, "bco" → blanco, "gde" → grande) = 0.6
function isAbbrev(a, b) {
  // Las abreviaturas de ticket casi no llevan vocales: a lo más una después de la inicial
  if (a.length < 3 || a.length >= b.length || a[0] !== b[0] || !/^[a-zñ]+$/.test(a) || (a.slice(1).match(/[aeiou]/g) || []).length > 1) return false;
  let j = 0;
  for (const ch of b) if (ch === a[j]) j++;
  return j === a.length;
}
function wordSim(a, b) {
  if (a === b) return 1;
  if (a.length >= 3 && b.length >= 3 && (b.startsWith(a) || a.startsWith(b))) return 0.85;
  if (isAbbrev(a, b) || isAbbrev(b, a)) return 0.6;
  // Comparten el inicio (al menos 4 letras y casi toda la palabra más corta): "panda" ~ "pandita"
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  if (k >= 4 && k >= 0.75 * Math.min(a.length, b.length)) return 0.6;
  return 0;
}
function matchProducts(text, limit = 5) {
  const { items, idf } = buildMatchIndex();
  const q = matchTokens(text);
  const raw = norm(text).replace(/\s+/g, '');
  const out = [];
  for (const it of items) {
    // Código de barras o SKU dentro de la descripción: coincidencia segura
    if (codesOf(it.p).some((c) => c.length >= 6 && raw.includes(c)) || (it.p.sku && it.p.sku.length >= 4 && raw.includes(norm(it.p.sku).replace(/\s+/g, '')))) { out.push({ p: it.p, score: 1 }); continue; }
    if (!q.words.length || !it.words.length) continue;
    let got = 0, total = 0;
    const usedP = new Set();
    for (const w of q.words) {
      const wt = idf(w);
      total += wt;
      let best = 0, bestW = null;
      for (const pw of it.words) { const s = wordSim(w, pw); if (s > best) { best = s; bestW = pw; } }
      if (!best && /^\d/.test(w) && it.nums.includes(w)) best = 1;
      if (best) { got += best * wt; usedP.add(bestW); }
    }
    if (!got) continue;
    const ticketCov = got / total;
    const prodTotal = it.words.reduce((t, w) => t + idf(w), 0);
    const prodCov = it.words.filter((w) => usedP.has(w)).reduce((t, w) => t + idf(w), 0) / prodTotal;
    let score = 0.6 * ticketCov + 0.4 * prodCov;
    // Presentación: si ambos la dicen y no coincide, casi seguro es otro producto
    if (q.sizes.length && it.sizes.length) score *= q.sizes.some((s) => it.sizes.includes(s)) ? 1.1 : 0.55;
    out.push({ p: it.p, score: Math.min(1, score) });
  }
  return out.sort((a, b) => b.score - a.score || a.p.name.length - b.p.name.length).slice(0, limit);
}
// Producto a preseleccionar: solo si el parecido es alto y claramente mejor que el segundo
function confidentMatch(list) {
  const [a, b] = list;
  return a && a.score >= 0.7 && (!b || a.score - b.score >= 0.05) ? a.p : null;
}

// Buscar en el catálogo mientras se escribe: código de barras o SKU exactos primero; luego por nombre,
// con la misma comparación tolerante de las sugerencias (abreviaturas, palabras en cualquier orden)
function catalogSearch(text, limit = 6) {
  const t = String(text || '').trim();
  if (t.length < 2) return [];
  // Primero los que tienen todas las palabras escritas; luego los parecidos (abreviaturas, palabras de más)
  const exact = rankProducts(S.products.filter((p) => p.active !== false), t).filter((p) => productRank(p, t) <= 3).slice(0, limit);
  if (exact.length >= limit) return exact;
  const seen = new Set(exact.map((p) => p.id));
  return [...exact, ...matchProducts(t, limit + exact.length).filter((x) => x.score >= 0.25 && !seen.has(x.p.id)).map((x) => x.p)].slice(0, limit);
}
// Caja de búsqueda con resultados debajo (un clic o Enter elige el primero).
// Con tiles = true los resultados se ven como tarjetas con foto (igual que en Vender) en lugar de lista.
function catalogSearchBox(idx, cls, placeholder = 'Buscar en el catálogo: nombre, código de barras o SKU…', tiles = false) {
  return `<div class="cat-search"><input type="search" class="${cls}" data-idx="${idx}" placeholder="${placeholder}" autocomplete="off"><div class="cat-results ${tiles ? 'cat-tiles ' : ''}hidden" data-idx="${idx}"></div></div>`;
}
// Tarjeta de un resultado del buscador del catálogo (foto o iniciales, nombre, costo y existencia)
function pickTile(p, first) {
  const src = imgSrc(p);
  return `<button type="button" class="tile pick-tile ${first ? 'first' : ''}" data-pick="${p.id}" title="${esc(p.name)}">
    <span class="tile-media ${src ? 'has-photo' : ''}" style="--h:${hueOf(p.name)}"><span class="tile-initials">${esc(initials(p.name))}</span>${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-onerr="tile">` : ''}</span>
    <span class="tile-body"><span class="tile-name">${esc(p.name)}</span>
      <span class="tile-foot"><span class="tile-price"><small>costo</small> ${fmt(num(p.cost))}</span>${S.tracked.has(p.id) ? `<span class="tile-stock ${isLow(p) ? 'low' : ''}">${stockOf(p.id)} ${esc(p.unit || 'pz')}</span>` : ''}</span></span>
  </button>`;
}
function bindCatalogSearch(scope, cls, onPick) {
  $$(`.${cls}`, scope).forEach((inp) => {
    const box = inp.nextElementSibling;
    const tiles = box.classList.contains('cat-tiles');
    let list = [];
    const draw = () => {
      list = catalogSearch(inp.value, tiles ? 12 : 6);
      box.classList.toggle('hidden', !inp.value.trim());
      box.innerHTML = list.length ? list.map((p, i) => tiles ? pickTile(p, i === 0) : `<button type="button" class="cat-opt ${i === 0 ? 'first' : ''}" data-pick="${p.id}">${esc(p.name)}<small>${[p.sku, p.barcode].filter(Boolean).map(esc).join(' · ')}${S.tracked.has(p.id) ? ` · exist. ${stockOf(p.id)}` : ''}</small></button>`).join('')
        : `<small class="muted">Sin resultados para "${esc(inp.value.trim())}"</small>`;
      // Las tarjetas ocupan más: en pantallas chicas se desplaza para que se vean (sin quitar el teclado)
      if (tiles && inp.value.trim()) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    let timer;
    inp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(draw, 120); });
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation();
      clearTimeout(timer); draw();
      if (list[0]) onPick(Number(inp.dataset.idx), list[0]);
    });
    box.addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); const p = b && product(b.dataset.pick); if (p) onPick(Number(inp.dataset.idx), p); });
  });
}

// Cómo se eligió el producto de cada línea del ticket
const MATCH_BADGE = {
  ai: ['ok', 'Elegido por la IA'],
  manual: ['ok', 'Elegido por ti'],
  ignore: ['muted', 'Se ignora: su importe se resta del total del ticket y en la orden aparece tachada'],
  perishable: ['ok', 'Perecedero: el gasto cuenta en la orden, pero no se suma nada al inventario'],
  pending: ['warn', 'Pendiente: no se eligió del catálogo. Elige una sugerencia o búscalo; si no existe, se avisa al administrador para que lo dé de alta'],
};
// Renglones de una orden que quedaron pendientes: el producto no está en el catálogo y lo da de alta el administrador
const isPendingLine = (i) => i.pending && !i.product_id;
// Renglones sin producto que vienen del ticket: perecederos (cuentan en el gasto, no en el inventario)
// e ignorados (se ven tachados y no cuentan en el total)
const isPerishLine = (i) => i.line === 'perishable' && !i.product_id;
const isIgnoredLine = (i) => i.line === 'ignored' && !i.product_id;
const pendingLines = (o) => (o.items || []).filter(isPendingLine);
const pendingOrders = () => S.pos.filter((o) => (o.status === 'draft' || o.status === 'sent') && pendingLines(o).length);
const pendingCount = () => pendingOrders().reduce((t, o) => t + pendingLines(o).length, 0);
// Quién debe enterarse y resolverlos: el administrador y quien puede crear productos y manejar compras
const seesPending = () => isAdmin() || (can('products_edit') && can('purchases'));
// Menú de cada línea del ticket: el producto elegido (con las sugerencias o el buscador), pendiente, ignorar o perecederos.
// Sin la lista de todo el catálogo: para eso están las sugerencias y el buscador.
// Renglón agregado a mano (manual): solo el producto elegido; si aún no se elige, queda "por elegir".
function ticketLineOptions(selected, manual = false) {
  const p = product(selected);
  const opt = (v, label) => `<option value="${v}" ${selected === v ? 'selected' : ''}>${label}</option>`;
  if (manual) return `${p ? `<option value="${p.id}" selected>${esc(p.name)}${p.sku ? ` (${esc(p.sku)})` : ''}</option>` : ''}${opt('__pending', '— Busca y elige el producto —')}`;
  return `${p ? `<option value="${p.id}" selected>${esc(p.name)}${p.sku ? ` (${esc(p.sku)})` : ''}</option>` : ''}
    ${opt('__pending', '⏳ Pendiente (sin elegir del catálogo)')}
    ${opt('__ignore', '— Ignorar esta línea —')}
    ${opt('__perishable', '🌿 Perecederos (no suma inventario)')}`;
}
function ticketReviewModal(res, ctx = {}) {
  // Cada línea: lo que eligió la IA (si es un producto válido) queda elegido. Todo lo demás queda PENDIENTE hasta que
  // el usuario lo elija; la coincidencia de nombre más segura solo se ofrece resaltada ("¿Es este?") para confirmarla con un clic.
  const lines = (res.items || []).map((i) => {
    const sugg = matchProducts(i.description, 4).filter((x) => x.score >= 0.35);
    const ai = product(i.product_id);
    if (ai && !sugg.some((x) => x.p.id === ai.id)) sugg.unshift({ p: ai, score: 1 });
    const best = ai ? null : confidentMatch(sugg);
    return { ...i, sugg, best, choice: ai ? ai.id : '__pending', how: ai ? 'ai' : 'pending' };
  });
  const supMatch = S.suppliers.find((s) => norm(s.name) === norm(res.supplier_name)) || S.suppliers.find((s) => res.supplier_name && (norm(s.name).includes(norm(res.supplier_name)) || norm(res.supplier_name).includes(norm(s.name))));
  const nTicket = lines.length; // líneas que leyó la IA (las agregadas a mano van después)
  let supSel = supMatch ? supMatch.id : '__newsup';
  let refVal = res.ticket_number || '';
  // Antes de redibujar (al agregar o quitar un renglón a mano) se guarda lo que ya se eligió y escribió
  const capture = () => {
    if (!$('#rvSup')) return;
    supSel = $('#rvSup').value; refVal = $('#rvRef').value;
    lines.forEach((l, idx) => {
      const sel = $(`.rvProd[data-idx="${idx}"]`);
      if (!sel) return;
      l.choice = sel.value;
      l.quantity = $(`.rvQty[data-idx="${idx}"]`).value;
      l.unit_cost = $(`.rvCost[data-idx="${idx}"]`).value;
      l.divnote = $(`.rv-divnote[data-idx="${idx}"]`).textContent;
    });
  };
  let ticketTarget = () => num(res.total); // se define en draw() (lee lo que está en pantalla)
  const draw = (focusIdx) => {
  openModal(`<h2>Revisa lo que leyó la IA</h2>
    <div class="form-grid">
      <label>Proveedor<select id="rvSup">${supMatch ? supplierOptions(supSel) : `<option value="__newsup" ${supSel === '__newsup' ? 'selected' : ''}>+ Crear "${esc(res.supplier_name || 'Proveedor')}"</option>${supplierOptions(supSel === '__newsup' ? '' : supSel)}`}</select></label>
      <label>Folio del ticket<input id="rvRef" value="${esc(refVal)}"></label>
    </div>
    ${nTicket ? `<p class="muted"><small>${lines.filter((l) => l.how === 'ai').length} de ${nTicket} líneas las reconoció la IA en tu catálogo${lines.filter((l) => l.best).length ? `; en ${lines.filter((l) => l.best).length} hay una sugerencia por confirmar (<b>¿Es este?</b>)` : ''}. Lo que no elijas del catálogo ni ignores queda <b>pendiente</b>.</small></p>` : ''}
    <div class="table-wrap"><table class="table compact"><thead><tr><th>En el ticket</th><th>Producto en tu catálogo</th><th class="r">Cant.</th><th class="r">Costo unit.</th></tr></thead>
    <tbody>${lines.map((l, idx) => `<tr${l.manual ? ' class="rv-manual"' : ''}>
      <td>${l.manual ? `<small class="muted"><i class="ic ic-plus-circle"></i> Agregado a mano</small><br><button type="button" class="btn sm ghost rvDelManual" data-idx="${idx}" title="Quitar este renglón"><i class="ic ic-x"></i> Quitar</button>` : `<small>${esc(l.description)}</small>`}</td>
      <td class="rv-cell"><select class="rvProd" data-idx="${idx}" ${l.manual ? 'data-manual="1"' : ''}>${ticketLineOptions(l.choice, l.manual)}</select>
        <div class="rv-how" data-idx="${idx}"></div>
        ${catalogSearchBox(idx, 'rvSearch')}
        ${l.sugg.length ? `<div class="rv-sugg" data-idx="${idx}"><small class="muted">Sugerencias:</small>${l.sugg.map((x) => `<button type="button" class="chip ${l.best && x.p.id === l.best.id ? 'best' : ''}" data-pick="${x.p.id}" title="${Math.round(x.score * 100)}% de parecido">${l.best && x.p.id === l.best.id ? '¿Es este? ' : ''}${esc(x.p.name)} <small>${Math.round(x.score * 100)}%</small></button>`).join('')}</div>` : ''}</td>
      <td class="r"><input class="rvQty num" data-idx="${idx}" value="${l.quantity}" inputmode="decimal"></td>
      <td class="r"><div class="rv-costcell"><input class="rvCost num" data-idx="${idx}" value="${l.unit_cost}" inputmode="decimal"><button type="button" class="btn sm ghost rvDiv" data-idx="${idx}" title="Precio por caja o paquete: dividir el costo entre los artículos que trae" aria-label="Precio por caja o paquete"><i class="ic ic-box"></i></button></div>
        <small class="muted rv-divnote" data-idx="${idx}">${esc(l.divnote || '')}</small></td></tr>
      <tr class="rv-divrow hidden" data-idx="${idx}"><td colspan="4"><div class="rv-div" data-idx="${idx}"></div></td></tr>`).join('') || '<tr><td colspan="4" class="muted">No se detectaron productos.</td></tr>'}</tbody></table></div>
    <button type="button" class="btn sm" id="rvAdd">+ Agregar producto</button>
    <p class="muted" id="rvSums"></p>
    <p class="muted"><small>Al continuar se crea la orden de compra: ahí puedes aplicar el <b>descuento</b> del proveedor y después <b>recibir la mercancía</b> (o dejarla guardada).</small></p>
    <p class="warn hidden" id="rvPendNote"></p>
    <div class="row gap end wrap"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="rvContinue">Continuar a la orden de compra <i class="ic ic-arrow-left flip"></i></button></div>`, { wide: true });
  // Marca de cómo se eligió cada línea y sugerencias que se eligen con un clic
  const showHow = (idx) => {
    const l = lines[idx];
    const v = $(`.rvProd[data-idx="${idx}"]`).value;
    const how = v === '__ignore' ? 'ignore' : v === '__perishable' ? 'perishable' : v === '__pending' || !product(v) ? 'pending' : l.how;
    let [cls, txt] = MATCH_BADGE[how];
    if (how === 'pending' && l.manual) [cls, txt] = ['warn', 'Busca el producto en el catálogo (nombre, código de barras o SKU)'];
    if (how === 'pending' && l.best) txt = `Pendiente: ¿es «${l.best.name}»? Confírmalo tocando la sugerencia resaltada`;
    const box = $(`.rv-how[data-idx="${idx}"]`);
    box.className = `rv-how ${cls}`;
    box.textContent = txt;
    $$(`.rv-sugg[data-idx="${idx}"] [data-pick]`).forEach((b) => b.classList.toggle('on', b.dataset.pick === v));
    // Con productos pendientes la orden queda en borrador (no se suma inventario a medias) y se avisa al administrador
    const nPend = $$('.rvProd').filter((s) => s.value === '__pending' && !s.dataset.manual).length;
    $('#rvPendNote').classList.toggle('hidden', !nPend);
    $('#rvPendNote').innerHTML = `<i class="ic ic-alert"></i> ${nPend} producto${nPend === 1 ? '' : 's'} pendiente${nPend === 1 ? '' : 's'}: la orden se guarda como borrador y se avisa al administrador. Se podrá recibir cuando estén dados de alta.`;
  };
  // Elegir un producto con las sugerencias o el buscador: el menú solo muestra el producto elegido
  const setChoice = (idx, id) => {
    $(`.rvProd[data-idx="${idx}"]`).innerHTML = ticketLineOptions(id, lines[idx].manual);
    lines[idx].how = 'manual';
    showHow(idx);
    updSums();
  };
  $$('.rvProd').forEach((el) => el.addEventListener('change', () => { lines[el.dataset.idx].how = 'manual'; showHow(el.dataset.idx); }));
  $$('.rv-sugg').forEach((box) => box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    setChoice(box.dataset.idx, b.dataset.pick);
  }));
  // Suma de líneas en vivo, para ver si ya cuadra con el total del ticket. Lo ignorado se resta del total del ticket
  // (no se paga en esta compra); los perecederos sí cuentan en la suma.
  const lineAmt = (idx) => num($(`.rvQty[data-idx="${idx}"]`).value) * num($(`.rvCost[data-idx="${idx}"]`).value);
  const isIgn = (idx) => $(`.rvProd[data-idx="${idx}"]`).value === '__ignore';
  ticketTarget = () => r2(num(res.total) - lines.reduce((t, l, idx) => (isIgn(idx) ? t + lineAmt(idx) : t), 0));
  const updSums = () => {
    const sum = r2(lines.reduce((t, l, idx) => (isIgn(idx) ? t : t + lineAmt(idx)), 0));
    const target = ticketTarget();
    const ign = r2(num(res.total) - target);
    const off = Math.abs(sum - target) > 1;
    $('#rvSums').innerHTML = `Total en el ticket: <b>${fmt(res.total)}</b>${ign ? ` − ignorado <b>${fmt(ign)}</b> = <b>${fmt(target)}</b>` : ''} · Suma de líneas: <b>${fmt(sum)}</b>${off ? ' <span class="low"><i class="ic ic-alert"></i> no coinciden, revisa cantidades/costos (puede haber impuestos o descuentos)</span>' : ' <span class="pos"><i class="ic ic-check"></i> cuadra</span>'}`;
  };
  $$('.rvQty, .rvCost').forEach((el) => el.addEventListener('input', () => { $(`.rv-divnote[data-idx="${el.dataset.idx}"]`).textContent = ''; updSums(); }));
  $$('.rvProd').forEach((el) => el.addEventListener('change', updSums));
  // Dividir el costo: precio de un paquete/caja con N artículos (la cantidad se multiplica) o importe de toda la línea (÷ cantidad)
  const dec = (x) => String(Math.round(x * 10000) / 10000);
  $$('.rvDiv').forEach((btn) => btn.addEventListener('click', () => {
    const idx = btn.dataset.idx;
    const row = $(`.rv-divrow[data-idx="${idx}"]`);
    if (!row.classList.contains('hidden')) { row.classList.add('hidden'); return; }
    $$('.rv-divrow').forEach((r) => r.classList.add('hidden'));
    const qIn = $(`.rvQty[data-idx="${idx}"]`);
    const cIn = $(`.rvCost[data-idx="${idx}"]`);
    const q = num(qIn.value);
    const c = num(cIn.value);
    if (c <= 0) return toast('Primero escribe el costo de esta línea', 'err');
    const box = $(`.rv-div[data-idx="${idx}"]`);
    box.innerHTML = `<b><i class="ic ic-box"></i> Precio por caja o paquete: ${fmt(c)}</b> <small class="muted">· ${esc(lines[idx].description)}</small>
      <div class="rv-div-modes">
        <label class="check">Es el precio de un <b>paquete o caja</b>: cada uno trae
          <input class="num rvDivN" inputmode="numeric" placeholder="N" style="width:70px"> artículos <small class="muted">(la cantidad se multiplica y el costo queda por artículo)</small></label>
      </div>
      <p class="rv-div-prev"></p>
      <div class="row gap"><button type="button" class="btn sm primary rvDivOk">Aplicar</button><button type="button" class="btn sm ghost rvDivNo">Cancelar</button></div>`;
    row.classList.remove('hidden');
    const nIn = $('.rvDivN', box);
    // Resultado: { qty, cost } o un texto de error
    const calc = () => {
      const n = num(nIn.value);
      if (!(n > 1)) return 'Escribe cuántos artículos trae cada paquete (2 o más)';
      return { qty: (q || 1) * n, cost: c / n, how: `${fmt(c)} ÷ ${dec(n)} por paquete` };
    };
    const prev = () => {
      const r = calc();
      $('.rv-div-prev', box).innerHTML = typeof r === 'string' ? `<span class="muted">${r}</span>`
        : `Quedará: <b>${dec(r.qty)}</b> × <b>${fmt(r2(r.cost))}</b> = <b>${fmt(r.qty * r2(r.cost))}</b>${Math.abs(r.cost - r2(r.cost)) > 1e-9 ? ` <small class="muted">(el costo se guarda con 2 decimales; antes de redondear eran ${fmt(r.qty * r.cost)})</small>` : ''}`;
    };
    $$('input', box).forEach((el) => el.addEventListener('input', prev));
    const apply = () => {
      const r = calc();
      if (typeof r === 'string') return toast(r, 'err');
      qIn.value = dec(r.qty);
      cIn.value = dec(r2(r.cost));
      row.classList.add('hidden');
      $(`.rv-divnote[data-idx="${idx}"]`).textContent = `Por caja: ${r.how}`;
      updSums();
    };
    $('.rvDivOk', box).addEventListener('click', apply);
    $('.rvDivNo', box).addEventListener('click', () => row.classList.add('hidden'));
    nIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply(); } });
    // Si el ticket dice cuántas piezas trae la caja ("CJ24", "C/12", "24 PZ", "X6"), se propone ese número
    const hint = /(?:\bcj|\bcaja|\bc\/|\bx)\s*(\d{1,3})\b|\b(\d{1,3})\s*(?:pz|pzs|pza|pzas|piezas|pk|pack)\b/i.exec(lines[idx].description || '');
    const hn = hint ? Number(hint[1] || hint[2]) : 0;
    if (hn > 1) { nIn.value = hn; $('.rv-div-modes', box).insertAdjacentHTML('afterend', `<small class="muted">El ticket dice ${hn} por paquete; corrígelo si no es así.</small>`); }
    prev();
    nIn.focus();
    nIn.select();
  }));
  bindCatalogSearch($('#modal'), 'rvSearch', (idx, p) => {
    setChoice(idx, p.id);
    const s = $(`.rvSearch[data-idx="${idx}"]`);
    s.value = '';
    s.nextElementSibling.classList.add('hidden');
  });
  lines.forEach((l, idx) => showHow(idx));
  updSums();
  // Agregar un producto que no venía en lo que leyó la IA (o quitar uno agregado a mano)
  $('#rvAdd').addEventListener('click', () => {
    capture();
    lines.push({ manual: true, description: '', quantity: 1, unit_cost: 0, line_total: 0, sugg: [], best: null, choice: '__pending', how: 'manual' });
    draw(lines.length - 1);
  });
  $$('.rvDelManual').forEach((b) => b.addEventListener('click', () => { capture(); lines.splice(Number(b.dataset.idx), 1); draw(); }));
  if (focusIdx !== undefined) $(`.rvSearch[data-idx="${focusIdx}"]`)?.focus();
  $('#rvContinue').addEventListener('click', () => finish());
  };
  // Al terminar se guarda la orden (borrador) y se abre el formulario de orden de compra para descuentos y recepción
  const finish = async () => {
    // Renglón agregado a mano sin producto: hay que elegirlo o quitarlo
    const noPick = lines.findIndex((l, idx) => l.manual && !product($(`.rvProd[data-idx="${idx}"]`).value) && num($(`.rvQty[data-idx="${idx}"]`).value) > 0);
    if (noPick >= 0) { $(`.rvSearch[data-idx="${noPick}"]`)?.focus(); return toast('Elige el producto del renglón que agregaste a mano, o quítalo', 'err'); }
    const pairs = [];
    let supId = $('#rvSup').value;
    if (supId === '__new') return toast('Elige un proveedor o crea uno desde Proveedores', 'err');
    if (supId === '__newsup') {
      const s = { id: uuid(), name: res.supplier_name || 'Proveedor', contact: '', phone: '', email: '', notes: '' };
      pairs.push(['suppliers', s]); supId = s.id; S.suppliers.push(s);
    }
    const items = [];
    const ticketAfterIgnored = ticketTarget();
    for (const [idx, l] of lines.entries()) {
      const choice = $(`.rvProd[data-idx="${idx}"]`).value;
      const qty = num($(`.rvQty[data-idx="${idx}"]`).value);
      const cost = r2(num($(`.rvCost[data-idx="${idx}"]`).value));
      if (qty <= 0) continue;
      // Ignorado: se guarda para verlo tachado en la orden, pero no cuenta en el total ni en el inventario
      if (choice === '__ignore') { items.push({ product_id: '', line: 'ignored', name: l.description, qty, cost }); continue; }
      // Perecederos: el gasto cuenta en la orden, pero no se suma nada al inventario
      if (choice === '__perishable') { items.push({ product_id: '', line: 'perishable', name: l.description, qty, cost }); continue; }
      // Todo lo que no se eligió del catálogo (o cuyo producto ya no existe) queda pendiente
      const p = product(choice);
      // Agregado a mano: producto del catálogo, sin nombre de ticket
      if (l.manual) { if (p) items.push({ product_id: p.id, name: p.name, qty, cost }); continue; }
      if (!p) { items.push({ product_id: '', pending: true, name: l.description, qty, cost }); continue; }
      items.push({ product_id: p.id, name: p.name, ticket_name: l.description, qty, cost }); // se guarda cómo venía en el ticket
    }
    if (!items.some((i) => !isIgnoredLine(i))) return toast('No hay líneas para registrar', 'err');
    const nPend = items.filter(isPendingLine).length;
    const subtotal = poTotals({ items }).subtotal;
    const o = { id: uuid(), folio: await nextFolio('OC'), supplier_id: supId, supplier_name: S.suppliers.find((s) => s.id === supId)?.name || res.supplier_name || '', status: 'draft', items, subtotal, total: subtotal, notes: res.date ? `Ticket del ${res.date}` : '', expected_date: '', source: 'ai_ticket', ticket_ref: $('#rvRef').value };
    // Foto tomada en la app: se sube ANTES de guardar la orden (el aviso de Telegram sale al guardarla y lleva la foto).
    // Si no se puede subir, la orden se guarda igual, sin foto.
    if (!ctx.inbox && ctx.photoB64) {
      const btn = $('#rvContinue');
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Guardando la foto del ticket…';
      const pdf = ctx.photoType === 'application/pdf';
      const path = `app/${new Date().toISOString().slice(0, 7)}/${o.id}.${pdf ? 'pdf' : 'jpg'}`;
      try {
        await sync.uploadPrivateFile(TICKET_BUCKET, path, b64ToBlob(ctx.photoB64, pdf ? 'application/pdf' : 'image/jpeg'));
        o.ticket_photo = path;
      } catch (e) {
        toast(`La orden se guardó sin la foto del ticket (${e.name === 'TimeoutError' ? 'la subida tardó demasiado' : e.message})`, 'err');
      }
    }
    // Ticket de Telegram: la orden guarda su foto y el ticket sale de la bandeja
    if (ctx.inbox) { o.ticket_photo = ctx.inbox.photo_path; pairs.push(['purchase_inbox', { ...ctx.inbox, status: 'used', po_id: o.id }]); }
    pairs.push(['purchase_orders', o]);
    closeModal();
    await saveMany(pairs, { source: 'ai_ticket', ref_id: o.id, note: `Compra ${o.folio} (ticket IA)` });
    if (nPend) toast(`Orden ${o.folio} guardada. Se avisó al administrador de ${nPend} producto${nPend === 1 ? '' : 's'} pendiente${nPend === 1 ? '' : 's'} de dar de alta.`, 'ok');
    poModal(S.pos.find((x) => x.id === o.id) || o, { fromTicket: { total: ticketAfterIgnored } });
  };
  draw();
}

// ---------- VENTAS Y DEVOLUCIONES ----------
// Una devolución guarda qué renglones de la venta (por su posición) y cuántas piezas regresan.
const returnsOf = (sale) => (S.returnsBySale.get(sale.id) || []);
function returnedByLine(sale) {
  const m = new Map();
  for (const r of returnsOf(sale)) for (const i of r.items || []) m.set(i.line, r2((m.get(i.line) || 0) + Number(i.qty)));
  return m;
}
const returnedAmount = (sale) => r2(returnsOf(sale).reduce((t, r) => t + Number(r.amount), 0));
function saleState(s) {
  if (s.status === 'cancelled') return { key: 'cancelled', label: 'Cancelada' };
  const ret = returnedAmount(s);
  if (!ret) return { key: 'ok', label: 'Pagada' };
  const by = returnedByLine(s);
  const all = s.items.every((i, idx) => (by.get(idx) || 0) >= Number(i.qty));
  return all ? { key: 'returned', label: 'Devuelta' } : { key: 'partial', label: 'Devolución parcial' };
}
const canReturn = () => can('returns') || can('cancel_sales');
// Monto libre: renglones cobrados sin elegir producto
const freeItems = (s) => (s.items || []).filter((i) => !i.product_id);
const freeChip = (s) => { const f = freeItems(s); return f.length ? `<span class="free-chip" title="${esc(`Se cobró sin elegir producto: ${f.map((i) => `${i.name} ${fmt(i.qty * i.price)}`).join(', ')}`)}"><i class="ic ic-dollar"></i> Monto libre ${fmt(f.reduce((t, i) => t + i.qty * i.price, 0))}</span>` : ''; };
const SALE_BADGE = { ok: 'mv-purchase', partial: 'mv-adjust', returned: 'mv-sale_cancel', cancelled: 'mv-sale' };

function viewSales() {
  const t = norm(S.salesSearch);
  const since = S.salesRange === 'all' ? '' : rangeStart(S.salesRange);
  const list = S.sales.filter((s) => (!since || s.created_at >= since) && (!t || norm(s.folio).includes(t) || norm(s.seller).includes(t) || norm(s.customer_name).includes(t) || s.items.some((i) => hasWords(i.name, t))));
  const shown = list.slice(0, S.salesLimit);
  const ok = list.filter((s) => s.status === 'completed');
  const gross = r2(ok.reduce((a, s) => a + Number(s.total), 0));
  const rets = S.returns.filter((r) => !since || r.created_at >= since);
  const retTotal = r2(rets.reduce((a, r) => a + Number(r.amount), 0));
  return `<div class="page">
    <div class="page-head"><h2>Ventas</h2>
      <div class="row gap wrap"><select id="slRange">${[['today', 'Hoy'], ['7d', 'Últimos 7 días'], ['30d', 'Últimos 30 días'], ['month', 'Este mes'], ['all', 'Todas']].map(([v, l]) => `<option value="${v}" ${S.salesRange === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
    ${can('reports') ? `<div class="stats">
      <div class="stat"><span>Ventas</span><b>${ok.length}</b></div>
      <div class="stat"><span>Vendido</span><b>${fmt(gross)}</b></div>
      <div class="stat"><span>Devoluciones</span><b class="${retTotal ? 'neg' : ''}">${retTotal ? '−' : ''}${fmt(retTotal)}</b><small class="muted">${rets.length} devolución(es)</small></div>
      <div class="stat"><span>Neto</span><b>${fmt(gross - retTotal)}</b></div>
    </div>` : ''}
    <input id="slSearch" type="search" placeholder="Buscar por folio (ej. ${esc(S.device.prefix)}-00012), producto, cajero o cliente…" value="${esc(S.salesSearch)}">
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Folio</th><th>Fecha</th><th>Cajero</th><th>Pago</th><th>Productos</th><th class="r">Total</th><th>Estado</th><th></th></tr></thead>
      <tbody>${shown.map((s) => { const st = saleState(s); const ret = returnedAmount(s); return `<tr class="${s.status === 'cancelled' ? 'inactive' : ''} ${freeItems(s).length ? 'has-free' : ''}">
        <td><b>${esc(s.folio)}</b></td><td><small>${dateTime(s.created_at)}</small></td><td><small>${esc(s.seller || '')}</small></td>
        <td>${payChips(s)}${s.customer_name ? `<br><small>${esc(s.customer_name)}</small>` : ''}</td>
        <td><small>${esc(s.items.slice(0, 3).map((i) => `${i.qty} × ${i.name}`).join(', '))}${s.items.length > 3 ? ` y ${s.items.length - 3} más` : ''}</small>${freeItems(s).length ? `<br>${freeChip(s)}` : ''}</td>
        <td class="r">${fmt(s.total)}${ret ? `<br><small class="neg">−${fmt(ret)}</small>` : ''}</td>
        <td><span class="mv ${SALE_BADGE[st.key]}">${st.label}</span></td>
        <td class="r nowrap"><button class="btn sm" data-action="sale-open" data-id="${s.id}">Ver</button>${canReturn() && (st.key === 'ok' || st.key === 'partial') ? ` <button class="btn sm" data-action="sale-return" data-id="${s.id}">Devolución</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="8" class="muted">No hay ventas en este periodo.</td></tr>'}</tbody>
    </table></div>
    ${list.length > shown.length ? `<div class="row center"><button class="btn" data-action="sales-more">Mostrar más (${list.length - shown.length})</button></div>` : ''}
  </div>`;
}
afterRender.sales = (main) => {
  $('#slRange', main).addEventListener('change', (e) => { S.salesRange = e.target.value; S.salesLimit = 100; render(); });
  const inp = $('#slSearch', main);
  inp.addEventListener('input', () => { S.salesSearch = inp.value; S.salesLimit = 100; const pos = inp.selectionStart; render(); const n = $('#slSearch'); n.focus(); n.setSelectionRange(pos, pos); });
};

function returnTicketHtml(r) {
  return `<div class="ticket">
    <h3>${esc(S.settings.business_name)}</h3>
    <p><b>DEVOLUCIÓN ${esc(r.folio)}</b><br>Venta ${esc(r.sale_folio)} · ${dateTime(r.created_at)}</p>
    <table>${r.items.map((i) => `<tr><td>${i.qty} × ${esc(i.name)}</td><td class="r">−${fmt(i.qty * i.price)}</td></tr>`).join('')}</table>
    <p class="r"><b>Total devuelto ${fmt(r.amount)}</b></p>
    <p>${r.refund_method === 'credit' ? 'Se descontó de la cuenta del cliente' : esc(PAY[r.refund_method] || r.refund_method)}${r.reason ? ` · ${esc(r.reason)}` : ''}<br>Atendió: ${esc(r.user_name || '')}</p>
  </div>`;
}

const RETURN_REASONS = ['Producto defectuoso', 'Cliente cambió de opinión', 'Error en el cobro', 'Producto caducado'];
function returnModal(s) {
  if (!s || s.status !== 'completed') return;
  if (!canReturn()) return toast('No tienes permiso para hacer devoluciones', 'err');
  const by = returnedByLine(s);
  const lines = s.items.map((i, idx) => ({ ...i, idx, left: r2(Number(i.qty) - (by.get(idx) || 0)) })).filter((l) => l.left > 0);
  if (!lines.length) return toast('Esta venta ya se devolvió completa', 'err');
  const methods = [...new Set(['cash', ...salePays(s).map((x) => x.method)])];
  openModal(`<h2>Devolución de la venta ${esc(s.folio)}</h2>
    <p class="muted">${dateTime(s.created_at)} · ${esc(payLabel(s))} · total ${fmt(s.total)}${returnedAmount(s) ? ` · ya devuelto ${fmt(returnedAmount(s))}` : ''}</p>
    <div class="row gap wrap"><button class="btn sm" id="rtAll">Devolver todo</button><button class="btn sm ghost" id="rtNone">Nada</button></div>
    <div class="table-wrap"><table class="table compact">
      <thead><tr><th>Producto</th><th class="r">Precio</th><th class="r">Puede devolver</th><th class="r">Devolver</th><th class="r">Importe</th></tr></thead>
      <tbody>${lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${fmt(l.price)}</td><td class="r">${l.left}</td>
        <td class="r"><input class="num rtQty" data-idx="${l.idx}" data-max="${l.left}" inputmode="decimal" value="0" style="width:80px"></td>
        <td class="r rtAmt" data-idx="${l.idx}">${fmt(0)}</td></tr>`).join('')}</tbody></table></div>
    <div class="form-grid">
      <label>Se devuelve con<select id="rtMethod">${methods.map((m) => `<option value="${m}" ${m === s.payment_method ? 'selected' : ''}>${m === 'credit' ? `Descontar de la cuenta de ${esc(s.customer_name || 'el cliente')}` : esc(PAY[m] || m)}</option>`).join('')}</select></label>
      <label>Motivo<input id="rtReason" list="rtReasons" placeholder="Ej. producto defectuoso"><datalist id="rtReasons">${RETURN_REASONS.map((r) => `<option value="${esc(r)}">`).join('')}</datalist></label>
      <label class="check span2"><input type="checkbox" id="rtStock" checked> Regresar los productos al inventario <small class="muted">(desmárcalo si el producto está dañado y no se puede volver a vender)</small></label>
    </div>
    <p class="muted" id="rtNote"></p>
    <p class="change">A devolver: <b id="rtTotal">${fmt(0)}</b></p>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn danger" id="rtOk">Registrar devolución</button></div>`, { wide: true });
  const read = () => lines.map((l) => {
    const el = $(`.rtQty[data-idx="${l.idx}"]`);
    return { l, qty: Math.min(l.left, Math.max(0, r2(num(el.value)))) };
  }).filter((x) => x.qty > 0);
  const upd = () => {
    let tot = 0;
    for (const l of lines) {
      const q = Math.min(l.left, Math.max(0, num($(`.rtQty[data-idx="${l.idx}"]`).value)));
      $(`.rtAmt[data-idx="${l.idx}"]`).textContent = fmt(q * l.price);
      tot += q * l.price;
    }
    $('#rtTotal').textContent = fmt(r2(tot));
    const m = $('#rtMethod').value;
    $('#rtNote').innerHTML = m === 'cash' ? (S.session ? `El efectivo sale de la caja ${esc(S.session.folio)} y aparece en su corte como devolución.` : '<span class="low">La caja está cerrada: se pedirá abrirla para sacar el efectivo.</span>')
      : m === 'credit' ? `Se descuenta de lo que debe ${esc(s.customer_name || 'el cliente')}; no sale dinero de la caja.`
      : m === 'mp_point' ? 'El reembolso a la tarjeta se hace desde la app de Mercado Pago; aquí solo queda registrado.'
        : 'El reembolso se hace por fuera (terminal o transferencia); aquí solo queda registrado.';
  };
  $$('.rtQty').forEach((el) => el.addEventListener('input', upd));
  $('#rtMethod').addEventListener('change', upd);
  $('#rtAll').addEventListener('click', () => { $$('.rtQty').forEach((el) => { el.value = el.dataset.max; }); upd(); });
  $('#rtNone').addEventListener('click', () => { $$('.rtQty').forEach((el) => { el.value = 0; }); upd(); });
  upd();
  $('#rtOk').addEventListener('click', once(async () => {
    const sel = read();
    if (!sel.length) return toast('Escribe cuántas piezas se devuelven', 'err');
    if (sel.some((x) => num($(`.rtQty[data-idx="${x.l.idx}"]`).value) > x.l.left)) return toast('No se puede devolver más de lo que se vendió', 'err');
    const method = $('#rtMethod').value;
    const amount = r2(sel.reduce((t, x) => t + x.qty * x.l.price, 0));
    if (method === 'cash' && !S.session) { toast('Abre la caja para sacar el efectivo de la devolución'); return openCashModal(() => returnModal(s)); }
    if (method === 'cash' && amount > sessionSummary(S.session).expected && !await ask('La devolución es mayor al efectivo que debería haber en caja. ¿Registrarla de todos modos?')) return;
    if (!await ask(`¿Registrar la devolución de ${fmt(amount)}?`)) return;
    const ret = {
      id: uuid(), folio: await nextFolio('D'), sale_id: s.id, sale_folio: s.folio,
      items: sel.map((x) => ({ line: x.l.idx, product_id: x.l.product_id || null, name: x.l.name, qty: x.qty, price: x.l.price })),
      amount, refund_method: method, session_id: S.session?.id || null, reason: $('#rtReason').value.trim(), user_name: userName(), device_id: S.device.id,
      created_at: new Date().toISOString(),
    };
    const pairs = [['sale_returns', ret]];
    if ($('#rtStock').checked) for (const i of ret.items) if (i.product_id) pairs.push(movement(i.product_id, i.qty, 'sale_return', s.id, `Devolución ${ret.folio} (venta ${s.folio})`));
    if (method === 'cash') pairs.push(['cash_movements', { id: uuid(), session_id: S.session.id, type: 'out', kind: 'refund', amount, reason: `Devolución ${ret.folio} · venta ${s.folio}`, user_name: userName(), device_id: S.device.id }]);
    if (method === 'credit' && s.customer_id) pairs.push(['debt_moves', { id: uuid(), customer_id: s.customer_id, kind: 'money', type: 'payment', amount, item: null, method: 'return', sale_id: s.id, ref: ret.folio, session_id: S.session?.id || null, cash_move_id: null, note: `Venta ${s.folio}`, user_name: userName(), device_id: S.device.id }]);
    closeModal();
    await saveMany(pairs);
    toast(`Devolución ${ret.folio} registrada`, 'ok');
    openModal(`<div class="center">${doneArt()}<h2>Devolución registrada</h2>
      ${method === 'cash' ? `<p class="change">Entrega al cliente: <b>${fmt(amount)}</b></p>` : ''}</div>${returnTicketHtml(ret)}
      <div class="row gap end"><button class="btn" id="rtPrint"><i class="ic ic-printer"></i> Imprimir</button><button class="btn primary" data-action="close">Listo</button></div>`);
    $('#rtPrint').addEventListener('click', () => printHtml(returnTicketHtml(ret)));
  }));
}

// ---------- REPORTES ----------
function rangeStart(r) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (r === '7d') d.setDate(d.getDate() - 6);
  if (r === '30d') d.setDate(d.getDate() - 29);
  if (r === 'month') d.setDate(1);
  return d.toISOString();
}

// Periodo de Reportes: [inicio, fin) en milisegundos, en hora local. 'custom' usa S.repFrom / S.repTo (AAAA-MM-DD).
const REP_RANGES = [['today', 'Hoy'], ['7d', 'Últimos 7 días'], ['30d', 'Últimos 30 días'], ['month', 'Este mes'], ['lastmonth', 'Mes pasado'], ['custom', 'Elegir fechas…']];
function reportRange() {
  const n = new Date();
  if (S.range === 'lastmonth') return [new Date(n.getFullYear(), n.getMonth() - 1, 1).getTime(), new Date(n.getFullYear(), n.getMonth(), 1).getTime()];
  if (S.range === 'custom') return [dayRange(S.repFrom)[0], dayRange(S.repTo)[1]];
  return [Date.parse(rangeStart(S.range)), new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1).getTime()];
}
const rangeLabel = () => (S.range === 'custom' ? `${dayFmt(S.repFrom)} a ${dayFmt(S.repTo)}` : REP_RANGES.find(([v]) => v === S.range)[1]);

// ---------- gráficas de Reportes ----------
// Pastel: las PIE_MAX partes más grandes llevan color (orden validado para daltonismo) y las demás se juntan en gris.
// Debajo va la lista completa con importe y porcentaje; si el renglón trae detalle, se abre al tocarlo.
// rows: [{ key, label, amount, sub, detail }]
const PIE_MAX = 7;
const PIE_LIST = 12;
const pctText = (f) => (f > 0 && f < 0.01 ? '<1%' : f < 1 && f > 0.99 ? '>99%' : `${Math.round(f * 100)}%`);
function pieHtml(id, rows, { title, empty }) {
  const list = rows.map((x) => ({ ...x, amount: r2(x.amount) })).filter((x) => x.amount > 0).sort((a, b) => b.amount - a.amount);
  const total = r2(list.reduce((t, x) => t + x.amount, 0));
  if (!total) return `<p class="muted">${empty}</p>`;
  const top = list.length > PIE_MAX + 1 ? PIE_MAX : list.length; // nunca se junta una sola parte
  const parts = list.slice(0, top).map((x, i) => ({ label: x.label, amount: x.amount, cls: `p${i + 1}` }));
  const rest = list.slice(top);
  if (rest.length) parts.push({ label: `Los demás (${rest.length})`, amount: r2(rest.reduce((t, x) => t + x.amount, 0)), cls: 'p0' });
  const R = 98, r = 54;
  const at = (a, q) => `${(100 + q * Math.sin(a)).toFixed(2)} ${(100 - q * Math.cos(a)).toFixed(2)}`;
  let acc = 0;
  const slices = parts.map((x) => {
    const f = x.amount / total;
    const a0 = acc * 2 * Math.PI; acc += f; const a1 = acc * 2 * Math.PI;
    const big = f > 0.5 ? 1 : 0;
    const d = parts.length === 1
      ? `M${at(0, R)}A${R} ${R} 0 1 1 ${at(Math.PI, R)}A${R} ${R} 0 1 1 ${at(0, R)}ZM${at(0, r)}A${r} ${r} 0 1 0 ${at(Math.PI, r)}A${r} ${r} 0 1 0 ${at(0, r)}Z`
      : `M${at(a0, R)}A${R} ${R} 0 ${big} 1 ${at(a1, R)}L${at(a1, r)}A${r} ${r} 0 ${big} 0 ${at(a0, r)}Z`;
    const [tx, ty] = at((a0 + a1) / 2, (R + r) / 2).split(' ');
    return {
      path: `<path class="${x.cls}" d="${d}" tabindex="0" role="img" data-tip="${esc(`${x.label.replaceAll('|', '/')}|${fmt(x.amount)}|${pctText(f)} del total`)}" aria-label="${esc(`${x.label}: ${fmt(x.amount)}, ${pctText(f)}`)}"/>`,
      text: f >= 0.07 ? `<text class="${x.cls}" x="${tx}" y="${ty}" aria-hidden="true">${esc(pctText(f))}</text>` : '',
    };
  });
  const row = (x, i) => {
    const head = `<span class="mkey ${i < top ? `p${i + 1}` : 'p0'}"></span><span class="grow">${esc(x.label)}${x.sub ? ` <small class="muted">${esc(x.sub)}</small>` : ''}</span><small class="muted mrow-pct">${esc(pctText(x.amount / total))}</small><b class="r mrow-amt">${fmt(x.amount)}</b>`;
    const k = `${id}:${x.key}`;
    return x.detail ? `<details data-rep="${esc(k)}" ${S.repOpen.has(k) ? 'open' : ''}><summary class="mrow">${head}</summary><div class="pie-detail">${x.detail}</div></details>` : `<div class="mrow">${head}</div>`;
  };
  const more = `${id}:+`;
  return `<div class="pie-wrap"><div class="pie">
      <svg viewBox="0 0 200 200" role="group" aria-label="${esc(title)}">${slices.map((x) => x.path).join('')}${slices.map((x) => x.text).join('')}</svg>
      <div class="pie-center"><small class="muted">Total</small><b>${moneyShort(total)}</b></div><div class="chart-tip hidden"></div></div>
    <div class="mlegend">${list.slice(0, PIE_LIST).map(row).join('')}
      ${list.length > PIE_LIST ? `<details data-rep="${more}" ${S.repOpen.has(more) ? 'open' : ''}><summary class="mrow muted">Ver ${list.length - PIE_LIST} más</summary>${list.slice(PIE_LIST).map((x, i) => row(x, i + PIE_LIST)).join('')}</details>` : ''}</div></div>`;
}
// Clave de día en hora local (las ventas se guardan en UTC)
const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`; };
const DOW = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const niceMax = (v) => { if (v <= 0) return 100; const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v); };
const moneyShort = (n) => (n >= 10000 ? `$${r2(n / 1000).toLocaleString('es-MX', { maximumFractionDigits: 1 })} mil` : fmt(n).replace('.00', ''));

// Ventas netas (menos devoluciones) de hoy y los 6 días anteriores
function weekSales() {
  const days = [];
  for (let i = 6; i >= 0; i--) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i); days.push({ date: d, key: dayKey(d), total: 0, n: 0 }); }
  const map = new Map(days.map((d) => [d.key, d]));
  const since = days[0].date.toISOString();
  for (const s of S.sales) if (s.status === 'completed' && s.created_at >= since) { const d = map.get(dayKey(s.created_at)); if (d) { d.total += Number(s.total); d.n++; } }
  for (const r of S.returns) if (r.created_at >= since) { const d = map.get(dayKey(r.created_at)); if (d) d.total -= Number(r.amount); }
  for (const d of days) d.total = r2(d.total);
  return days;
}
function weekChartHtml() {
  const days = weekSales();
  const today = days[days.length - 1];
  const others = days.slice(0, -1);
  const avg = r2(others.reduce((t, d) => t + d.total, 0) / others.length);
  const max = niceMax(Math.max(...days.map((d) => d.total)));
  const delta = avg ? Math.round(((today.total - avg) / avg) * 100) : null;
  const best = others.reduce((a, d) => (d.total > a.total ? d : a), others[0]);
  const ticks = [0, 0.5, 1].map((f) => r2(max * f));
  const label = (d) => `${DOW[d.date.getDay()]} ${d.date.getDate()}`;
  return `<div class="wk">
    <div class="wk-head">
      <div><span class="muted">Hoy</span><b class="wk-hero">${fmt(today.total)}</b><small class="muted">${today.n} venta${today.n === 1 ? '' : 's'}</small></div>
      <div class="wk-delta">${delta == null ? '<small class="muted">Sin ventas los 6 días anteriores para comparar</small>'
    : `<b class="${delta >= 0 ? 'up' : 'down'}"><i class="ic ${delta >= 0 ? 'ic-arrow-up' : 'ic-arrow-down'}"></i> ${Math.abs(delta)}%</b><small class="muted">${delta >= 0 ? 'arriba' : 'abajo'} del promedio de los otros 6 días (${fmt(avg)})${best.total ? ` · mejor: ${label(best)}, ${fmt(best.total)}` : ''}</small>`}</div>
    </div>
    <div class="wk-plot" role="img" aria-label="Ventas netas por día de los últimos 7 días">
      <div class="wk-grid">${ticks.map((t) => `<div class="wk-line" style="bottom:${(t / max) * 100}%"><span>${moneyShort(t)}</span></div>`).join('')}</div>
      <div class="wk-cols">${days.map((d, i) => { const h = Math.max(0, (d.total / max) * 100); const isToday = i === days.length - 1;
    return `<div class="wk-col ${isToday ? 'today' : ''}" tabindex="0" data-tip="${esc(`${isToday ? 'Hoy · ' : ''}${label(d)}|${fmt(d.total)}|${d.n} venta${d.n === 1 ? '' : 's'}`)}" aria-label="${esc(`${label(d)}: ${fmt(d.total)}, ${d.n} ventas`)}">
        ${isToday && d.total > 0 ? `<span class="wk-val" style="bottom:${h}%">${fmt(d.total)}</span>` : ''}
        <span class="wk-bar" style="height:${h}%"></span></div>`; }).join('')}</div>
      <div class="chart-tip hidden"></div>
    </div>
    <div class="wk-x">${days.map((d, i) => `<span class="${i === days.length - 1 ? 'today' : ''}">${i === days.length - 1 ? 'Hoy' : `${DOW[d.date.getDay()]}<span class="wk-dnum"> ${d.date.getDate()}</span>`}</span>`).join('')}</div>
    <details class="chart-table"><summary>Ver como tabla</summary><table class="table compact"><thead><tr><th>Día</th><th class="r">Ventas</th><th class="r">Importe neto</th></tr></thead>
      <tbody>${days.slice().reverse().map((d, i) => `<tr><td>${i === 0 ? '<b>Hoy</b> · ' : ''}${label(d)}</td><td class="r">${d.n}</td><td class="r">${fmt(d.total)}</td></tr>`).join('')}</tbody></table></details>
  </div>`;
}

// Cuántas ventas fueron en efectivo, tarjeta, transferencia y a cuenta (orden y color fijos por método)
const METHOD_GROUPS = [
  { key: 'cash', label: 'Efectivo', methods: ['cash'], cls: 'm-cash' },
  { key: 'card', label: 'Tarjeta', methods: ['mp_point', 'card_other'], cls: 'm-card' },
  { key: 'transfer', label: 'Transferencia', methods: ['transfer'], cls: 'm-transfer' },
  { key: 'credit', label: 'A cuenta', methods: ['credit'], cls: 'm-credit' },
];
function methodChartHtml(ok, byMethod) {
  const rows = METHOD_GROUPS.map((g) => ({
    ...g,
    n: ok.filter((s) => salePays(s).some((x) => g.methods.includes(x.method))).length,
    amount: r2(g.methods.reduce((t, m) => t + (byMethod[m] || 0), 0)),
  }));
  const n = rows.reduce((t, x) => t + x.n, 0);
  if (!n) return '<p class="muted">Sin ventas en este periodo.</p>';
  const pct = (x) => Math.round((x.n / n) * 100);
  const card = rows.find((x) => x.key === 'card');
  return `<div class="mbar" role="img" aria-label="${esc(rows.filter((x) => x.n).map((x) => `${x.label}: ${x.n} ventas (${pct(x)}%)`).join(', '))}">
      ${rows.filter((x) => x.n).map((x) => `<span class="mbar-part ${x.cls}" style="flex-grow:${x.n}" tabindex="0" data-tip="${esc(`${x.label}|${x.n} venta${x.n === 1 ? '' : 's'} · ${pct(x)}%|${fmt(x.amount)}`)}">${pct(x) >= 9 ? `<b>${pct(x)}%</b>` : ''}</span>`).join('')}
      <div class="chart-tip hidden"></div>
    </div>
    <div class="mlegend">${rows.map((x) => `<div class="mrow ${x.n ? '' : 'zero'}"><span class="mkey ${x.cls}"></span><span class="grow">${x.label}${x.key === 'card' && x.n ? ` <small class="muted">(${ok.filter((s) => usesMethod(s, 'mp_point')).length} Point · ${ok.filter((s) => usesMethod(s, 'card_other')).length} otra terminal)</small>` : ''}</span>
      <b>${x.n}</b><small class="muted mrow-pct">${x.n ? `${pct(x)}%` : ''}</small><span class="r mrow-amt">${fmt(x.amount)}</span></div>`).join('')}</div>
    <p class="muted"><small>${ok.length} ventas en total${card.n ? '' : ' · ninguna con tarjeta'}${ok.some((s) => s.payment_method === 'split') ? ` · ${ok.filter((s) => s.payment_method === 'split').length} con pago dividido (cuentan en cada método que usaron)` : ''}. Importes netos de devoluciones.</small></p>`;
}
// Tooltip de las gráficas (al pasar el mouse o con el foco del teclado). Textos con textContent.
function bindChartTips(main) {
  for (const box of $$('.wk-plot, .mbar, .pie', main)) {
    const tip = $('.chart-tip', box);
    const show = (el) => {
      const [t, v, sub] = el.dataset.tip.split('|');
      tip.replaceChildren();
      const b = document.createElement('b'); b.textContent = v;
      const s1 = document.createElement('span'); s1.textContent = t;
      const s2 = document.createElement('small'); s2.textContent = sub || '';
      tip.append(b, s1, s2);
      tip.classList.remove('hidden');
      const r = el.getBoundingClientRect(); const br = box.getBoundingClientRect();
      const x = Math.min(Math.max(r.left - br.left + r.width / 2, 70), br.width - 70);
      tip.style.left = `${x}px`;
      if (box.classList.contains('pie')) tip.style.top = `${r.top - br.top + r.height / 2 - 8}px`;
      el.classList.add('hover');
    };
    const hide = (el) => { tip.classList.add('hidden'); el.classList.remove('hover'); };
    for (const el of $$('[data-tip]', box)) {
      el.addEventListener('pointerenter', () => show(el));
      el.addEventListener('pointerleave', () => hide(el));
      el.addEventListener('focus', () => show(el));
      el.addEventListener('blur', () => hide(el));
    }
  }
}
function viewReports() {
  const tabs = [['sales', 'Ventas', 'tag'], ...(can('purchases') ? [['spend', 'Gastos y compras', 'wallet']] : []), ['stock', 'Inventario', 'box'], ...(can('see_costs') ? [['margin', 'Márgenes', 'coins']] : []), ['insight', 'Análisis', 'trending']];
  const tab = tabs.some(([k]) => k === S.repTab) ? S.repTab : 'sales';
  const body = { sales: repSales, spend: repSpend, stock: repStock, margin: repMargin, insight: repInsight }[tab]();
  return `<div class="page">
    <div class="page-head"><h2>Reportes</h2>
      <div class="row gap wrap rep-head"><select id="rgSel" aria-label="Periodo">${REP_RANGES.map(([v, l]) => `<option value="${v}" ${S.range === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${S.range === 'custom' ? `<span class="row gap rep-dates"><input type="date" id="rgFrom" aria-label="Desde" value="${S.repFrom}" max="${ymd(new Date())}"><span class="muted">a</span><input type="date" id="rgTo" aria-label="Hasta" value="${S.repTo}" max="${ymd(new Date())}"></span>` : ''}
      ${isAdmin() ? '<button class="btn primary" data-action="day-go"><i class="ic ic-calendar"></i> Resumen por día</button>' : ''}${['stock', 'insight'].includes(tab) ? '' : `<button class="btn" data-action="${{ spend: 'export-spend', margin: 'export-margin' }[tab] || 'export-sales'}">Exportar CSV</button>`}<button class="btn" data-action="cash-go"><i class="ic ic-wallet"></i> Caja y cortes</button></div></div>
    <div class="tabs rep-tabs">${tabs.map(([k, l, ic]) => `<button class="tab ${k === tab ? 'active' : ''}" data-action="rep-tab" data-tab="${k}"><i class="ic ic-${ic}"></i> ${l}</button>`).join('')}</div>
    ${body}</div>`;
}
// Ventas y devoluciones del periodo elegido
function periodSales() {
  const [a, b] = reportRange();
  const inR = (x) => { const t = Date.parse(x.created_at); return t >= a && t < b; };
  const sales = S.sales.filter(inR);
  const ok = sales.filter((s) => s.status === 'completed');
  const rets = S.returns.filter(inR);
  return { sales, ok, rets, net: r2(ok.reduce((s, x) => s + Number(x.total), 0) - rets.reduce((s, r) => s + Number(r.amount), 0)) };
}
function repSales() {
  const { sales, ok, rets } = periodSales();
  const retTotal = r2(rets.reduce((s, r) => s + Number(r.amount), 0));
  const total = r2(ok.reduce((s, x) => s + Number(x.total), 0) - retTotal);
  const byMethod = {};
  for (const s of ok) for (const x of salePays(s)) byMethod[x.method] = r2((byMethod[x.method] || 0) + x.amount);
  const bySeller = {};
  for (const s of ok) { const k = s.seller || 'Sin usuario'; bySeller[k] = bySeller[k] || { n: 0, total: 0 }; bySeller[k].n++; bySeller[k].total = r2(bySeller[k].total + Number(s.total)); }
  const prodAgg = new Map();
  const byId = new Map(S.products.map((p) => [p.id, p]));
  const catAgg = new Map();
  let noCost = 0; // lo vendido de productos sin costo capturado: la utilidad lo cuenta como ganancia completa
  const addCat = (i, sign) => {
    const p = byId.get(i.product_id);
    const k = p ? String(p.category || '').trim() || 'Sin categoría' : 'Monto libre y otros';
    const amt = sign * i.qty * i.price;
    catAgg.set(k, (catAgg.get(k) || 0) + amt);
    if (!(Number(p?.cost) > 0)) noCost += amt;
  };
  let costTotal = 0;
  for (const s of ok) for (const i of s.items) {
    const k = i.product_id || i.name;
    const a = prodAgg.get(k) || { name: i.name, qty: 0, amount: 0 };
    a.qty += Number(i.qty); a.amount += i.qty * i.price; prodAgg.set(k, a);
    addCat(i, 1);
    costTotal += i.qty * (Number(product(i.product_id)?.cost) || 0);
  }
  for (const r of rets) for (const i of r.items) {
    const a = prodAgg.get(i.product_id || i.name);
    if (a) { a.qty -= Number(i.qty); a.amount -= i.qty * i.price; }
    addCat(i, -1);
    costTotal -= i.qty * (Number(product(i.product_id)?.cost) || 0);
  }
  for (const r of rets) byMethod[r.refund_method] = r2((byMethod[r.refund_method] || 0) - Number(r.amount));
  const top = [...prodAgg.values()].sort((a, b) => b.amount - a.amount).slice(0, 15);
  return `
    <div class="stats">
      <div class="stat"><span>Ventas${retTotal ? ' (netas)' : ''}</span><b>${fmt(total)}</b>${retTotal ? `<small class="muted">devoluciones −${fmt(retTotal)}</small>` : ''}</div>
      <div class="stat"><span>Tickets</span><b>${ok.length}</b></div>
      <div class="stat"><span>Ticket promedio</span><b>${fmt(ok.length ? total / ok.length : 0)}</b></div>
      ${can('see_costs') ? `<div class="stat"><span>Utilidad bruta (aprox.)</span><b>${fmt(total - costTotal)}</b>${noCost > 0.5 ? `<small class="muted">Sale más alta de lo real: ${fmt(noCost)} se vendieron de productos sin costo capturado</small>` : ''}</div>` : ''}
    </div>
    <div class="chart-row">
      <section class="card"><h3>Ventas de los últimos 7 días</h3><p class="muted chart-sub">Hoy comparado con los 6 días anteriores · importe neto</p>${weekChartHtml()}</section>
      <section class="card"><h3>Ventas por método de pago</h3><p class="muted chart-sub">${rangeLabel()} · número de ventas</p>${methodChartHtml(ok, byMethod)}</section>
    </div>
    <div class="grid2 rep-grid">
      <section class="card"><h3>Ventas por categoría</h3><p class="muted chart-sub">${rangeLabel()} · menos devoluciones</p>${pieHtml('cat', [...catAgg].map(([k, amount]) => ({ key: k, label: k, amount })), { title: 'Ventas por categoría', empty: 'Sin ventas en este periodo.' })}</section>
      <section class="card"><h3>Por cajero</h3><table class="table compact">${Object.entries(bySeller).sort((a, b) => b[1].total - a[1].total).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${v.n} ventas</td><td class="r">${fmt(v.total)}</td></tr>`).join('') || '<tr><td class="muted">Sin ventas</td></tr>'}</table></section>
      <section class="card"><h3>Productos más vendidos</h3><table class="table compact">${top.map((t) => `<tr><td>${esc(t.name)}</td><td class="r">${r2(t.qty)}</td><td class="r">${fmt(t.amount)}</td></tr>`).join('') || '<tr><td class="muted">Sin ventas</td></tr>'}</table></section>
      <section class="card"><h3>Últimas ventas <button class="btn sm ghost" data-action="sales-go">Ver todas</button></h3><table class="table compact">${sales.slice(0, 30).map((s) => `<tr class="${s.status === 'cancelled' ? 'inactive' : ''}"><td>${esc(s.folio)}<br><small class="muted">${dateTime(s.created_at)}</small></td><td>${payChips(s)}</td><td class="r">${fmt(s.total)}</td><td class="r"><button class="btn sm" data-action="sale-open" data-id="${s.id}">Ver</button></td></tr>`).join('') || '<tr><td class="muted">Sin ventas</td></tr>'}</table></section>
    </div>`;
}

// Gastos y compras del periodo: los gastos cuentan por su fecha y las compras el día en que se recibieron
function periodSpend() {
  const [a, b] = reportRange();
  const from = ymd(new Date(a)), to = ymd(new Date(b - 1));
  return {
    exps: S.expenses.filter((e) => e.expense_date >= from && e.expense_date <= to).sort((x, y) => expenseTime(y) - expenseTime(x)),
    buys: S.pos.filter((o) => { const t = Date.parse(o.received_at || ''); return o.status === 'received' && t >= a && t < b; }).sort((x, y) => Date.parse(y.received_at) - Date.parse(x.received_at)),
  };
}
// Junta por nombre (sin distinguir mayúsculas ni acentos) y deja el detalle de cada grupo
const DETAIL_MAX = 50;
function spendGroups(list, nameOf, amountOf, rowOf, unit) {
  const g = new Map();
  for (const x of list) {
    const label = String(nameOf(x) || '').trim();
    const k = norm(label);
    if (!g.has(k)) g.set(k, { key: k, label, amount: 0, items: [] });
    const r = g.get(k); r.amount += num(amountOf(x)); r.items.push(x);
  }
  return [...g.values()].map((r) => ({
    ...r,
    sub: `${r.items.length} ${unit}${r.items.length === 1 ? '' : 's'}`,
    detail: `<table class="table compact">${r.items.slice(0, DETAIL_MAX).map(rowOf).join('')}</table>${r.items.length > DETAIL_MAX ? `<p class="muted"><small>Se muestran los ${DETAIL_MAX} más recientes; todos están en <b>Compras y Gastos</b>.</small></p>` : ''}`,
  }));
}
function repSpend() {
  const { exps, buys } = periodSpend();
  const { net } = periodSales();
  const expT = r2(exps.reduce((t, e) => t + num(e.amount), 0));
  const buyT = r2(buys.reduce((t, o) => t + num(o.total), 0));
  const left = r2(net - expT - buyT);
  const byCat = spendGroups(exps, (e) => e.category || 'Sin categoría', (e) => e.amount, (e) => `<tr><td><small>${esc(dayFmt(e.expense_date))}</small></td><td>${esc(e.description || e.category || '')}${e.supplier_name ? `<br><small class="muted">${esc(e.supplier_name)}</small>` : ''}</td><td class="r">${fmt(e.amount)}</td><td class="r"><button class="btn sm" data-action="exp-open" data-id="${e.id}">Ver</button></td></tr>`, 'gasto');
  const bySup = spendGroups(buys, (o) => S.suppliers.find((x) => x.id === o.supplier_id)?.name || o.supplier_name || 'Sin proveedor', (o) => o.total, (o) => `<tr><td><small>${esc(dayFmt(ymd(new Date(o.received_at))))}</small></td><td>${esc(o.folio)}</td><td class="r">${fmt(o.total)}</td><td class="r"><button class="btn sm" data-action="po-open" data-id="${o.id}">Ver</button></td></tr>`, 'compra');
  const all = [...byCat.map((x) => ({ key: `g${x.key}`, label: x.label, amount: x.amount, sub: 'gasto' })), { key: 'merc', label: 'Mercancía', amount: buyT, sub: `${buys.length} compra${buys.length === 1 ? '' : 's'}` }];
  return `<div class="stats">
      <div class="stat"><span>Ventas netas</span><b>${fmt(net)}</b></div>
      <div class="stat"><span>Compras de mercancía</span><b>${fmt(buyT)}</b><small class="muted">${buys.length} recibida${buys.length === 1 ? '' : 's'}</small></div>
      <div class="stat"><span>Gastos</span><b>${fmt(expT)}</b><small class="muted">${exps.length} registrado${exps.length === 1 ? '' : 's'}</small></div>
      <div class="stat"><span>Ventas menos compras y gastos</span><b class="${left < 0 ? 'neg' : ''}">${left < 0 ? '−' : ''}${fmt(Math.abs(left))}</b><small class="muted">No es la utilidad: parte de la mercancía sigue en la tienda</small></div>
    </div>
    <div class="grid2 rep-grid">
      <section class="card"><h3>Gastos por categoría</h3><p class="muted chart-sub">${rangeLabel()} · toca una categoría para ver sus gastos</p>${pieHtml('exp', byCat, { title: 'Gastos por categoría', empty: 'No hay gastos registrados en este periodo. Se anotan en <b>Compras y Gastos → + Gasto</b>.' })}</section>
      <section class="card"><h3>Compras por proveedor</h3><p class="muted chart-sub">${rangeLabel()} · mercancía recibida · toca un proveedor para ver sus compras</p>${pieHtml('sup', bySup, { title: 'Compras por proveedor', empty: 'No se recibieron compras en este periodo.' })}</section>
      <section class="card"><h3>En qué se fue el dinero</h3><p class="muted chart-sub">${rangeLabel()} · mercancía y gastos juntos</p>${pieHtml('all', all, { title: 'En qué se fue el dinero', empty: 'Sin compras ni gastos en este periodo.' })}</section>
    </div>`;
}
function repStock() {
  const [a, b] = reportRange();
  const act = S.products.filter((p) => p.active !== false);
  const neg = negatives();
  const untracked = act.filter((p) => !S.tracked.has(p.id)).length;
  const low = act.filter((p) => isLow(p) && stockOf(p.id) >= 0);
  const noCost = act.filter((p) => !(Number(p.cost) > 0)).length;
  const invValue = r2(S.products.filter((p) => !noStock(p)).reduce((s, p) => s + Math.max(0, stockOf(p.id)) * (Number(p.cost) || 0), 0));
  const counts = S.counts.filter((c) => { const t = Date.parse(c.created_at); return t >= a && t < b; });
  const off = counts.filter((c) => Number(c.difference) !== 0);
  const good = counts.length - off.length;
  return `<div class="stats">
      <div class="stat"><span>En negativo</span><b class="${neg.length ? 'neg' : ''}">${neg.length}</b></div>
      <div class="stat"><span>Sin control de existencia</span><b>${untracked}</b><small class="muted">de ${act.length} activos · <a href="#" data-action="rep-untracked">ver</a></small></div>
      <div class="stat"><span>Conteos que cuadraron</span><b>${counts.length ? esc(pctText(good / counts.length)) : '—'}</b><small class="muted">${counts.length ? `${good} de ${counts.length}` : 'sin conteos'} · ${rangeLabel().toLowerCase()}</small></div>
      ${can('see_costs') ? `<div class="stat"><span>Valor del inventario</span><b>${fmt(invValue)}</b>${noCost ? `<small class="muted">No incluye ${noCost} productos sin costo capturado</small>` : ''}</div>` : ''}
    </div>
    <div class="grid2 rep-grid">
      <section class="card"><h3 class="row gap">En negativo ${neg.length ? '<button class="btn sm" data-action="negatives">Revisar y contar</button>' : ''}</h3>
        <p class="muted chart-sub">Los más vendidos primero</p>
        <table class="table compact">${neg.slice(0, 15).map((p) => `<tr><td>${esc(p.name)}</td><td class="r low">${qtyFmt(stockOf(p.id), p.unit)}</td></tr>`).join('') || '<tr><td class="muted">Ninguno</td></tr>'}</table>${neg.length > 15 ? `<p class="muted"><small>y ${neg.length - 15} más</small></p>` : ''}</section>
      <section class="card"><h3>Existencia baja</h3><p class="muted chart-sub">En su mínimo o por debajo, sin contar los negativos</p><div class="rep-scroll"><table class="table compact">${low.map((p) => `<tr><td>${esc(p.name)}</td><td class="r low">${stockOf(p.id)} / mín ${p.min_stock || 0}</td></tr>`).join('') || '<tr><td class="muted">Todo en orden</td></tr>'}</table></div></section>
      <section class="card"><h3>Diferencias encontradas al contar</h3><p class="muted chart-sub">${rangeLabel()}${off.length > 30 ? ' · las 30 más recientes' : ''}</p>
        ${off.length ? `<div class="table-wrap rep-scroll"><table class="table compact"><thead><tr><th>Fecha</th><th>Producto</th><th class="r">Sistema</th><th class="r">Contado</th><th class="r">Diferencia</th></tr></thead><tbody>${off.slice(0, 30).map((c) => `<tr><td><small>${dateTime(c.created_at)}<br>${esc(c.user_name || '')}</small></td><td>${esc(c.product_name || product(c.product_id)?.name || '')}</td><td class="r">${qtyFmt(c.expected, c.unit)}</td><td class="r">${qtyFmt(c.counted, c.unit)}</td><td class="r">${diffHtml(r2(c.difference), c.unit)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Sin diferencias en este periodo.</p>'}</section>
    </div>`;
}
// Márgenes por categoría y por producto (pide "Ver costos"). Igual que en el resto de la app, el margen es sobre el costo:
// (venta − costo) ÷ costo. La venta es lo cobrado en el periodo (menos devoluciones) y el costo, el actual de cada producto.
const MG_SORT = [['profit', 'Mayor utilidad'], ['low', 'Menor margen'], ['high', 'Mayor margen'], ['amount', 'Más vendidos'], ['name', 'Nombre']];
const catOf = (p) => String(p.category || '').trim() || 'Sin categoría';
function marginData() {
  const { ok, rets } = periodSales();
  const byId = new Map(S.products.map((p) => [p.id, p]));
  const sold = new Map();
  let other = 0; // monto libre y productos eliminados: no se les conoce costo
  const addItem = (i, sign) => {
    const amt = sign * num(i.qty) * num(i.price);
    if (!byId.has(i.product_id)) { other += amt; return; }
    const x = sold.get(i.product_id) || { qty: 0, amount: 0 };
    x.qty += sign * num(i.qty); x.amount += amt; sold.set(i.product_id, x);
  };
  for (const s of ok) for (const i of s.items || []) addItem(i, 1);
  for (const r of rets) for (const i of r.items || []) addItem(i, -1);
  const rows = S.products.filter((p) => p.active !== false || sold.has(p.id)).map((p) => {
    const x = sold.get(p.id);
    const qty = x ? Math.round(x.qty * 1000) / 1000 : 0, amount = x ? r2(x.amount) : 0;
    const isSold = qty > 0 && amount > 0, hasCost = num(p.cost) > 0;
    const cost = r2(qty * num(p.cost));
    return { p, cat: catOf(p), qty, amount, cost, isSold, hasCost, profit: isSold && hasCost ? r2(amount - cost) : 0,
      // Vendido: con lo que de verdad se cobró. Sin ventas en el periodo: con el precio actual.
      margin: !hasCost ? null : isSold ? (cost > 0 ? (amount - cost) / cost : null) : marginOf(p.price, p.cost) };
  });
  const cats = new Map();
  for (const x of rows) {
    if (!x.isSold) continue;
    const k = norm(x.cat);
    const c = cats.get(k) || { key: k, label: x.cat, n: 0, amount: 0, withCost: 0, cost: 0, profit: 0, noCost: 0, low: 0 };
    c.n++; c.amount += x.amount;
    if (x.hasCost) { c.withCost += x.amount; c.cost += x.cost; c.profit += x.profit; if (x.margin !== null && x.margin < MIN_MARGIN) c.low++; } else c.noCost += x.amount;
    cats.set(k, c);
  }
  const list = [...cats.values()].map((c) => ({ ...c, margin: c.cost > 0 ? c.profit / c.cost : null })).sort((a, b) => b.profit - a.profit);
  return { rows, cats: list, other: r2(other) };
}
function marginRows(rows) {
  const { q, cat, sort, scope } = S.mg;
  const words = norm(q).split(/\s+/).filter(Boolean);
  const list = rows.filter((x) => (scope === 'all' || x.isSold) && (cat === null || norm(x.cat) === cat) && words.every((w) => norm(`${x.p.name} ${x.p.barcode || ''} ${x.p.sku || ''}`).includes(w)));
  const nul = (f) => (a, b) => (a.margin === null) - (b.margin === null) || f(a, b); // los que no tienen costo, al final
  const by = { profit: (a, b) => b.profit - a.profit, low: nul((a, b) => a.margin - b.margin), high: nul((a, b) => b.margin - a.margin), amount: (a, b) => b.amount - a.amount, name: () => 0 }[sort];
  return list.sort((a, b) => by(a, b) || byName(a.p, b.p));
}
const marginCell = (m) => `<td class="r nowrap">${marginPill(m)}</td>`;
function marginTable(rows) {
  const list = marginRows(rows);
  if (!list.length) return '<p class="muted">Ningún producto con estos filtros.</p>';
  return `<div class="table-wrap"><table class="table compact"><thead><tr><th>Producto</th><th class="r">Costo</th><th class="r">Precio</th><th class="r">Vendidos</th><th class="r">Ventas</th><th class="r">Utilidad</th><th class="r">Margen</th></tr></thead>
    <tbody>${list.slice(0, S.mg.limit).map((x) => `<tr><td><a href="#" data-action="mg-product" data-id="${x.p.id}">${esc(x.p.name)}</a><br><small class="muted">${esc(x.cat)}${x.margin !== null && x.margin < 0 ? ' · <span class="neg">costo mayor al precio: revisa el costo</span>' : x.margin !== null && x.margin < MIN_MARGIN ? ` · para ${pctFmt(MIN_MARGIN)}: ${fmt(Math.ceil(num(x.p.cost) * (1 + MIN_MARGIN) * 2) / 2)}` : ''}</small></td>
      <td class="r">${x.hasCost ? fmt(x.p.cost) : '—'}</td><td class="r">${fmt(x.p.price)}</td><td class="r nowrap">${x.isSold ? qtyFmt(x.qty, x.p.unit) : '—'}</td><td class="r">${x.isSold ? fmt(x.amount) : '—'}</td>
      <td class="r ${x.profit < 0 ? 'neg' : ''}">${x.isSold && x.hasCost ? `${x.profit < 0 ? '−' : ''}${fmt(Math.abs(x.profit))}` : '—'}</td>${marginCell(x.margin)}</tr>`).join('')}</tbody></table></div>
    <p class="muted"><small>${Math.min(list.length, S.mg.limit)} de ${list.length} productos</small>${list.length > S.mg.limit ? ' <button class="btn sm" data-action="mg-more">Mostrar más</button>' : ''}</p>`;
}
function updateMarginList() { const el = $('#mgList'); if (el) el.innerHTML = marginTable(marginData().rows); }
function repMargin() {
  const d = marginData();
  const t = (f) => r2(d.cats.reduce((s, c) => s + c[f], 0));
  const profit = t('profit'), cost = t('cost'), noCost = t('noCost');
  const sold = d.rows.filter((x) => x.isSold);
  const low = sold.filter((x) => x.margin !== null && x.margin < MIN_MARGIN).length, losing = sold.filter((x) => x.hasCost && x.profit < 0), loss = losing.length;
  const noCostN = sold.filter((x) => !x.hasCost).length;
  if (S.mg.cat !== null && !d.rows.some((x) => norm(x.cat) === S.mg.cat)) S.mg.cat = null;
  const allCats = [...new Map(d.rows.map((x) => [norm(x.cat), x.cat]))].sort((a, b) => a[1].localeCompare(b[1], 'es'));
  const opts = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  return `<div class="stats">
      <div class="stat"><span>Utilidad de productos con costo</span><b class="${profit < 0 ? 'neg' : ''}">${profit < 0 ? '−' : ''}${fmt(Math.abs(profit))}</b><small class="muted">de ${fmt(t('withCost'))} vendidos</small></div>
      <div class="stat"><span>Margen promedio</span><b>${cost > 0 ? pctFmt(profit / cost) : '—'}</b><small class="muted">sobre el costo</small></div>
      <div class="stat"><span>Con margen menor a ${pctFmt(MIN_MARGIN)}</span><b class="${low ? 'neg' : ''}">${low}</b><small class="muted">de ${sold.length} productos vendidos${loss ? ` · ${loss} con pérdida` : ''}</small></div>
      <div class="stat"><span>Ventas sin costo conocido</span><b>${fmt(noCost + d.other)}</b><small class="muted">no entran en la utilidad${noCostN ? ` · ${noCostN} producto${noCostN === 1 ? '' : 's'} sin costo` : ''}${d.rows.some((x) => !x.hasCost) ? ` · <a href="#" data-action="cost-fix" data-f="none">${can('products_edit') ? 'capturar costos' : 'ver cuáles'}</a>` : ''}${Math.abs(d.other) >= 1 ? ` · ${fmt(d.other)} de monto libre o productos eliminados` : ''}</small></div>
    </div>
    ${loss ? `<p class="warn"><i class="ic ic-alert"></i> <b>${loss} producto${loss === 1 ? ' tiene' : 's tienen'} un costo mayor a lo que se cobró</b> y ${loss === 1 ? 'baja' : 'bajan'} la utilidad ${fmt(-losing.reduce((s, x) => s + x.profit, 0))}. Casi siempre es porque se capturó el costo de la caja o paquete como si fuera de una pieza; al corregirlo, este reporte se ajusta solo. <button class="btn sm" data-action="mg-loss">Ver cuáles</button>${can('products_edit') ? ' <button class="btn sm" data-action="cost-fix" data-f="loss">Corregir costos</button>' : ''}</p>` : ''}
    <section class="card"><h3>Margen por categoría</h3><p class="muted chart-sub">${rangeLabel()} · toca una categoría para ver sus productos</p>
      ${d.cats.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Categoría</th><th class="r">Ventas</th><th class="r">Utilidad</th><th class="r">Parte de la utilidad</th><th class="r">Margen</th></tr></thead><tbody>${d.cats.map((c) => `<tr><td><a href="#" data-action="mg-cat" data-cat="${esc(c.key)}">${esc(c.label)}</a><br><small class="muted">${c.n} producto${c.n === 1 ? '' : 's'}${c.low ? ` · ${c.low} con margen bajo` : ''}${c.noCost >= 0.5 ? ` · ${fmt(c.noCost)} sin costo` : ''}</small></td><td class="r">${fmt(c.amount)}</td><td class="r ${c.profit < 0 ? 'neg' : ''}">${c.cost > 0 ? `${c.profit < 0 ? '−' : ''}${fmt(Math.abs(c.profit))}` : '—'}</td><td class="r">${c.cost > 0 && profit > 0 && c.profit > 0 ? pctText(c.profit / profit) : '—'}</td>${marginCell(c.margin)}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">Sin ventas en este periodo.</p>'}</section>
    <section class="card" id="mgProducts"><h3>Margen por producto</h3><p class="muted chart-sub">${rangeLabel()} · toca un producto para abrir su ficha</p>
      <div class="row gap wrap mg-filters"><input type="search" id="mgSearch" placeholder="Buscar producto…" aria-label="Buscar producto" value="${esc(S.mg.q)}">
        <select id="mgCat" aria-label="Categoría"><option value="*">Todas las categorías</option>${opts(allCats, S.mg.cat)}</select>
        <select id="mgSort" aria-label="Orden">${opts(MG_SORT, S.mg.sort)}</select>
        <select id="mgScope" aria-label="Productos">${opts([['sold', 'Solo los vendidos en el periodo'], ['all', 'Todo el catálogo']], S.mg.scope)}</select></div>
      <div id="mgList">${marginTable(d.rows)}</div></section>
    <p class="muted"><small>Margen = (venta − costo) ÷ costo. Se usa el costo actual de cada producto, aunque antes haya sido otro. No descuenta gastos como renta, luz o sueldos. Los que no se vendieron muestran el margen de su precio actual.</small></p>`;
}
function exportMarginCSV() {
  downloadCSV('margenes', [['producto', 'categoria', 'costo actual', 'precio actual', 'vendidos', 'ventas', 'costo de lo vendido', 'utilidad', 'margen sobre costo %'],
    ...marginRows(marginData().rows).map((x) => [x.p.name, x.cat, x.hasCost ? r2(x.p.cost) : '', r2(x.p.price), x.qty, x.amount, x.hasCost ? x.cost : '', x.isSold && x.hasCost ? x.profit : '', x.margin === null ? '' : Math.round(x.margin * 1000) / 10])]);
}

// Análisis: interpreta las ventas del periodo y señala qué de la gestión pudo bajarlas (las cuentas están en analysis.js)
const LEVEL = {
  up: ['Por arriba de lo normal', 'ok'], normal: ['Dentro de lo normal', 'ok'],
  low: ['Algo bajas, pero dentro de lo que varía un día común', 'mid'], verylow: ['Claramente más bajas de lo normal', 'bad'],
};
function repInsight() {
  const a = analyze({ sales: S.sales, returns: S.returns, changes: S.changes, sessions: S.cashSessions, products: S.products, stock: S.stock, tracked: S.tracked }, reportRange(), { fmt, dayFmt });
  if (!a.ok) return `<section class="card"><h3>Aún no se puede comparar</h3><p class="muted">Se necesitan al menos 3 días con ventas antes del periodo elegido${a.have ? ` y solo hay ${a.have}` : ''}. Elige un periodo más reciente, por ejemplo <b>Hoy</b> o <b>Últimos 7 días</b>.</p></section>`;
  const pct = (f) => `${f > 0 ? '+' : f < 0 ? '−' : ''}${Math.abs(Math.round(f * 100))}%`;
  const [label, cls] = LEVEL[a.level];
  const period = a.split ? `${dayFmt(a.target[0])} a ${dayFmt(a.target[a.target.length - 1])}` : rangeLabel();
  const strong = a.findings.filter((f) => f.strong);
  // Qué pesó más: cuántas ventas hubo o de cuánto fue cada una
  const why = !a.down ? '' : a.byCount < a.byTicket * 2 ? 'Sobre todo hubo <b>menos ventas</b> (menos clientes que compraron).'
    : a.byTicket < a.byCount * 2 ? 'Hubo casi las mismas ventas, pero <b>cada compra fue más pequeña</b>.' : 'Hubo <b>menos ventas</b> y además <b>compras más pequeñas</b>.';
  const verdict = !a.down ? (a.findings.length ? 'Las ventas no están bajas, pero hay puntos que conviene revisar.' : 'Las ventas no están bajas y no se encontró nada que revisar.')
    : strong.length ? `Hay <b>${strong.length} ${strong.length === 1 ? 'señal clara' : 'señales claras'} de gestión</b> que conviene revisar primero.`
      : a.findings.length ? 'No hay una señal clara de gestión; solo <b>posibles factores</b> por confirmar.'
        : '<b>No se encontró ningún factor de gestión</b> en los datos: lo más probable es que hayan llegado menos clientes.';
  return `
    <section class="card ins-head ${cls}"><h3>${label}</h3>
      <p>${esc(period)}${a.partial !== null ? ` (${a.target.length === 1 ? '' : 'hoy '}hasta las ${clock(a.partial)})` : ''}: <b>${fmt(a.actual)}</b>; lo normal serían <b>${fmt(a.expected)}</b> (${pct(a.pct)}). ${why}</p>
      <p>${verdict}</p>
      <p class="muted"><small>Comparado con el promedio de ${a.base.length} días${a.split ? ' del inicio del periodo, porque aún no hay ventas anteriores' : ' anteriores'}${a.partial !== null && a.target.length === 1 ? ', hasta la misma hora' : ''}${a.odd.length ? `, sin contar ${a.odd.length === 1 ? `una venta extraordinaria de ${fmt(a.odd[0].total)} (${dayFmt(a.odd[0].k)})` : `${a.odd.length} ventas extraordinarias`}` : ''}. En esos días se vendió entre ${fmt(a.low)} y ${fmt(a.high)}${a.target.length === 1 ? '' : ' por día'}.${a.base.length < 14 ? ' Con pocos días de historia el resultado es aproximado.' : ''}</small></p></section>
    <div class="stats">
      <div class="stat"><span>Diferencia</span><b class="${a.diff < 0 ? 'neg' : ''}">${a.diff < 0 ? '−' : '+'}${fmt(Math.abs(a.diff))}</b><small class="muted">contra lo normal</small></div>
      <div class="stat"><span>Número de ventas</span><b>${a.n}</b><small class="muted">lo normal: ${Math.round(a.nExp)}</small></div>
      <div class="stat"><span>Promedio por venta</span><b>${fmt(a.avg)}</b><small class="muted">lo normal: ${fmt(a.avgExp)}</small></div>
    </div>
    <div class="grid2 rep-grid">
      <section class="card"><h3>Factores de gestión</h3><p class="muted chart-sub">Lo que sí depende de la tienda · primero lo más claro</p>
        ${a.findings.map((f) => `<div class="ins-item"><div class="row between gap"><b>${esc(f.title)}</b><span class="badge ${f.strong ? 'pend' : ''}">${f.strong ? 'Señal clara' : 'Posible'}</span></div>
          <p>${esc(f.text)}</p>${f.impact >= 1 ? `<p class="muted"><small>Dinero relacionado: cerca de ${fmt(Math.round(f.impact))}</small></p>` : ''}<p class="ins-todo"><b>Qué hacer:</b> ${esc(f.todo)}</p></div>`).join('') || '<p class="muted">No se encontró ninguno: horario, existencias, precios, terminal y caja se ven normales.</p>'}
        ${a.findings.length > 1 ? '<p class="muted"><small>Los montos son aproximados y pueden encimarse: no se deben sumar.</small></p>' : ''}</section>
      <section class="card"><h3>A qué hora se vendió menos</h3><p class="muted chart-sub">Comparado con las mismas horas de otros días</p>
        ${a.bands.map((b) => `<div class="ins-item"><b>De ${b.from}:00 a ${a.partial !== null && a.target.length === 1 && b.to * 60 > a.partial ? clock(a.partial) : `${b.to}:00`}</b><p>${fmt(b.got)} de unos ${fmt(b.exp)} · ${b.why} (${b.n} de ~${Math.round(b.nExp)})</p></div>`).join('') || `<p class="muted">${a.down ? 'La baja está repartida en todo el día, sin una hora que destaque.' : 'Ninguna hora destaca por baja.'}</p>`}
        <details><summary>Ver todas las horas</summary><div class="table-wrap"><table class="table compact"><thead><tr><th>Hora</th><th class="r">Ventas</th><th class="r">Importe</th><th class="r">Lo normal</th></tr></thead><tbody>${a.hours.map((h) => `<tr><td>${h.h}:00</td><td class="r">${h.n}</td><td class="r">${fmt(h.got)}</td><td class="r">${fmt(h.exp)}</td></tr>`).join('')}</tbody></table></div></details></section>
      <section class="card"><h3>Lo que estos datos no dicen</h3><p class="muted">El análisis no conoce el clima, las quincenas, los días festivos ni la competencia, y no sabe si un cliente se fue sin comprar. Señala coincidencias, no culpables: antes de decidir, platícalo con quien estuvo en la caja. Si hay un dispositivo sin sincronizar, sus ventas faltan aquí.</p></section>
    </div>`;
}
afterRender.reports = (main) => {
  $('#rgSel', main).addEventListener('change', (e) => {
    if (e.target.value === 'custom') { const [a, b] = reportRange(); S.repFrom = ymd(new Date(a)); S.repTo = ymd(new Date(b - 1)); } // parte del periodo que se estaba viendo
    S.range = e.target.value; render();
  });
  const setDate = (key) => (e) => {
    if (!e.target.value) return;
    S[key] = e.target.value;
    if (S.repFrom > S.repTo) S[key === 'repFrom' ? 'repTo' : 'repFrom'] = e.target.value;
    render();
  };
  $('#rgFrom', main)?.addEventListener('change', setDate('repFrom'));
  $('#rgTo', main)?.addEventListener('change', setDate('repTo'));
  $('#mgSearch', main)?.addEventListener('input', (e) => { S.mg.q = e.target.value; S.mg.limit = 100; updateMarginList(); });
  for (const [id, k] of [['#mgCat', 'cat'], ['#mgSort', 'sort'], ['#mgScope', 'scope']]) $(id, main)?.addEventListener('change', (e) => { S.mg[k] = e.target.value === '*' ? null : e.target.value; S.mg.limit = 100; updateMarginList(); });
  // Lo que se abrió sigue abierto cuando la pantalla se redibuja al sincronizar
  $$('[data-rep]', main).forEach((d) => d.addEventListener('toggle', () => { if (d.open) S.repOpen.add(d.dataset.rep); else S.repOpen.delete(d.dataset.rep); }));
  bindChartTips(main);
};

// ---------- RESUMEN POR DÍA (solo administrador) ----------
// Todo lo que pasó en un día: cajas abiertas y cerradas (fondo de apertura y efectivo de cierre), ventas,
// ingresos y egresos de efectivo, compras recibidas y tortilla.
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const CASH_KIND = { debt: 'Abono de deuda', refund: 'Devolución', purchase: 'Pago de compra', tortilla: 'Pago de tortilla', expense: 'Gasto' };
function dayRange(ds) {
  const [y, m, d] = ds.split('-').map(Number);
  return [new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime()];
}
function viewDay() {
  const ds = S.dayDate || ymd(new Date());
  const [a, b] = dayRange(ds);
  const inDay = (iso) => { if (!iso) return false; const t = Date.parse(iso); return t >= a && t < b; };
  const t = (iso) => Date.parse(iso || '') || 0;
  const title = new Date(a).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const isToday = ds === ymd(new Date());

  // Cajas que estuvieron abiertas en algún momento del día
  const sessions = S.cashSessions.filter((s) => t(s.opened_at) < b && (s.status === 'open' || t(s.closed_at) >= a))
    .sort((x, y) => String(x.opened_at).localeCompare(String(y.opened_at)));
  const opened = sessions.filter((s) => inDay(s.opened_at));
  const closed = sessions.filter((s) => s.status === 'closed' && inDay(s.closed_at));
  const openingAmt = r2(opened.reduce((s, x) => s + Number(x.opening_amount), 0));
  const closingAmt = r2(closed.reduce((s, x) => s + Number(x.counted_amount), 0));
  const diffAmt = r2(closed.reduce((s, x) => s + Number(x.difference), 0));

  const sales = S.sales.filter((s) => inDay(s.created_at));
  const ok = sales.filter((s) => s.status === 'completed');
  const rets = S.returns.filter((r) => inDay(r.created_at));
  const retAmt = r2(rets.reduce((s, r) => s + Number(r.amount), 0));
  const net = r2(ok.reduce((s, x) => s + Number(x.total), 0) - retAmt);
  const byMethod = {};
  for (const s of ok) for (const { method: k, amount } of salePays(s)) { byMethod[k] = byMethod[k] || { n: 0, total: 0 }; byMethod[k].n++; byMethod[k].total = r2(byMethod[k].total + amount); }
  for (const r of rets) { const k = r.refund_method; byMethod[k] = byMethod[k] || { n: 0, total: 0 }; byMethod[k].total = r2(byMethod[k].total - Number(r.amount)); }

  const moves = S.cashMoves.filter((m) => inDay(m.created_at)).sort(byDate);
  const ins = moves.filter((m) => m.type === 'in');
  const outs = moves.filter((m) => m.type === 'out');
  const sumAmt = (arr) => r2(arr.reduce((s, m) => s + Number(m.amount), 0));

  const buys = S.pos.filter((o) => o.status === 'received' && inDay(o.received_at)).sort((x, y) => String(x.received_at).localeCompare(String(y.received_at)));
  const buysAmt = r2(buys.reduce((s, o) => s + Number(o.total), 0));
  const buysCash = r2(buys.reduce((s, o) => s + num(o.cash_paid), 0));

  const exps = S.expenses.filter((e) => e.expense_date === ds).sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
  const expsAmt = r2(exps.reduce((s, e) => s + num(e.amount), 0));
  const expsCash = r2(exps.reduce((s, e) => s + num(e.cash_paid), 0));

  const tort = S.tortilla.filter((x) => inDay(x.created_at));
  const counts = S.counts.filter((x) => inDay(x.created_at)).sort((x, y) => x.created_at.localeCompare(y.created_at));
  const countsOff = counts.filter((c) => Number(c.difference) !== 0);
  const tortPend = tort.filter((x) => !x.po_id);

  const sessFolio = (id) => S.cashSessions.find((s) => s.id === id)?.folio || '';
  const moveRows = (arr, sign) => arr.map((m) => `<tr><td><small>${timeOf(m.created_at)}</small></td><td>${esc(m.reason || '(sin concepto)')}${CASH_KIND[m.kind] && !String(m.reason || '').startsWith(CASH_KIND[m.kind]) ? `<br><small class="muted">${CASH_KIND[m.kind]}</small>` : ''}</td>
    <td><small>${esc(m.user_name || '')}</small></td><td><small>${esc(sessFolio(m.session_id))}</small></td><td class="r ${sign === '+' ? 'pos' : 'neg'}">${sign}${fmt(m.amount)}</td></tr>`).join('');
  const moveTable = (arr, sign, empty) => (arr.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Hora</th><th>Concepto</th><th>Usuario</th><th>Caja</th><th class="r">Monto</th></tr></thead>
    <tbody>${moveRows(arr, sign)}</tbody><tfoot><tr><td colspan="4"><b>Total</b></td><td class="r"><b>${sign}${fmt(sumAmt(arr))}</b></td></tr></tfoot></table></div>` : `<p class="muted">${empty}</p>`);

  return `<div class="page">
    <div class="page-head"><div><h2 style="margin:0">Resumen del día</h2><small class="muted day-title">${esc(title)}</small></div>
      <div class="row gap wrap day-nav">
        <button class="btn" data-day="-1" title="Día anterior"><i class="ic ic-arrow-left"></i></button>
        <input type="date" id="dayDate" value="${ds}" max="${ymd(new Date())}">
        <button class="btn" data-day="1" title="Día siguiente" ${isToday ? 'disabled' : ''}><i class="ic ic-arrow-left flip"></i></button>
        ${isToday ? '' : '<button class="btn" data-day="0">Hoy</button>'}
        <button class="btn ghost" data-action="cash-go"><i class="ic ic-wallet"></i> Caja</button>
      </div></div>
    <div class="stats">
      <div class="stat"><span>Dinero de apertura</span><b>${fmt(openingAmt)}</b><small class="muted">${opened.length} caja${opened.length === 1 ? '' : 's'} abierta${opened.length === 1 ? '' : 's'} este día</small></div>
      <div class="stat"><span>Ventas${retAmt ? ' (netas)' : ''}</span><b>${fmt(net)}</b><small class="muted">${ok.length} ticket${ok.length === 1 ? '' : 's'}${retAmt ? ` · devoluciones −${fmt(retAmt)}` : ''}</small></div>
      <div class="stat"><span>Ingresos de efectivo</span><b class="pos">+${fmt(sumAmt(ins))}</b><small class="muted">${ins.length} movimiento${ins.length === 1 ? '' : 's'}</small></div>
      <div class="stat"><span>Egresos de efectivo</span><b class="neg">−${fmt(sumAmt(outs))}</b><small class="muted">${outs.length} movimiento${outs.length === 1 ? '' : 's'}</small></div>
      <div class="stat"><span>Compras recibidas</span><b>${fmt(buysAmt)}</b><small class="muted">${buys.length} orden${buys.length === 1 ? '' : 'es'} · de caja ${fmt(buysCash)}</small></div>
      <div class="stat"><span>Gastos</span><b>${fmt(expsAmt)}</b><small class="muted">${exps.length} gasto${exps.length === 1 ? '' : 's'} · de caja ${fmt(expsCash)}</small></div>
      <div class="stat"><span>Dinero de cierre (contado)</span><b>${closed.length ? fmt(closingAmt) : '—'}</b><small class="${diffAmt < 0 ? 'neg' : diffAmt > 0 ? 'pos' : 'muted'}">${closed.length ? (diffAmt ? `${diffAmt < 0 ? 'Faltante' : 'Sobrante'} ${fmt(Math.abs(diffAmt))}` : 'Cuadró') : 'Sin cortes este día'}</small></div>
    </div>

    <section class="card"><h3>Cajas del día</h3>
      ${sessions.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Caja</th><th>Apertura</th><th class="r">Fondo</th><th>Cierre</th><th class="r">Esperado</th><th class="r">Contado</th><th class="r">Diferencia</th><th></th></tr></thead>
      <tbody>${sessions.map((s) => {
        const open = s.status === 'open';
        const exp = open ? sessionSummary(s).expected : Number(s.expected_amount);
        return `<tr><td>${esc(s.folio)}</td>
          <td><small>${inDay(s.opened_at) ? timeOf(s.opened_at) : dateTime(s.opened_at)} · ${esc(s.opened_by || '')}</small></td>
          <td class="r">${fmt(s.opening_amount)}</td>
          <td><small>${open ? '<span class="badge sent">Abierta</span>' : `${inDay(s.closed_at) ? timeOf(s.closed_at) : dateTime(s.closed_at)} · ${esc(s.closed_by || '')}`}</small></td>
          <td class="r">${fmt(exp)}${open ? '<br><small class="muted">hasta ahora</small>' : ''}</td>
          <td class="r">${open ? '—' : fmt(s.counted_amount)}</td>
          <td class="r ${s.difference < 0 ? 'neg' : s.difference > 0 ? 'pos' : ''}">${open ? '—' : `${s.difference > 0 ? '+' : ''}${fmt(s.difference)}`}</td>
          <td class="r"><button class="btn sm" data-action="cash-view" data-id="${s.id}">Ver corte</button></td></tr>`;
      }).join('')}</tbody></table></div>` : '<p class="muted">No hubo cajas abiertas este día.</p>'}
    </section>

    <div class="grid2">
      <section class="card"><h3>Ventas por método de pago</h3>
        <div class="table-wrap"><table class="table compact">${Object.entries(byMethod).map(([k, v]) => `<tr><td>${esc(PAY[k] || k)}</td><td class="r">${v.n} venta${v.n === 1 ? '' : 's'}</td><td class="r">${fmt(v.total)}</td></tr>`).join('') || '<tr><td class="muted">Sin ventas</td></tr>'}
        ${ok.length ? `<tr><td><b>Total</b></td><td class="r">${ok.length}</td><td class="r"><b>${fmt(net)}</b></td></tr>` : ''}</table></div>
        ${sales.length - ok.length ? `<p class="muted"><small>${sales.length - ok.length} venta(s) cancelada(s)</small></p>` : ''}
      </section>
      <section class="card"><h3>Tortilla</h3>
        ${tort.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Entrega</th><th class="r">Kilos</th><th class="r">Importe</th><th>Estado</th></tr></thead>
          <tbody>${tort.map((x) => `<tr><td><small>${timeOf(x.created_at)} · ${esc(x.user_name || '')}</small></td><td class="r">${kgFmt(x.kg)}</td><td class="r">${fmt(Number(x.kg) * Number(x.price))}</td>
            <td>${x.po_id ? `<span class="badge received">Pagada</span> <small class="muted">${esc(S.pos.find((o) => o.id === x.po_id)?.folio || '')}</small>` : '<span class="badge pend">Pendiente</span>'}</td></tr>`).join('')}</tbody>
          <tfoot><tr><td><b>Total</b></td><td class="r"><b>${kgFmt(tortillaKg(tort))}</b></td><td class="r"><b>${fmt(tortillaTotal(tort))}</b></td><td>${tortPend.length ? `<small class="low">${fmt(tortillaTotal(tortPend))} sin pagar</small>` : ''}</td></tr></tfoot></table></div>`
        : '<p class="muted">No se anotó tortilla este día.</p>'}
      </section>
    </div>

    <section class="card"><h3>Conteos rápidos${counts.length ? ` <small class="muted">· ${counts.length} producto${counts.length === 1 ? '' : 's'} contado${counts.length === 1 ? '' : 's'}${countsOff.length ? `, <span class="neg">${countsOff.length} con diferencia</span>` : ', todo cuadró'}</small>` : ''}</h3>
      ${counts.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Hora</th><th>Contó</th><th>Producto</th><th class="r">Sistema</th><th class="r">Contado</th><th class="r">Diferencia</th></tr></thead>
      <tbody>${counts.map((c) => `<tr><td><small>${timeOf(c.created_at)}</small></td><td><small>${esc(c.user_name || '')}</small></td><td>${esc(c.product_name || product(c.product_id)?.name || '')}</td>
        <td class="r">${qtyFmt(c.expected, c.unit)}</td><td class="r">${qtyFmt(c.counted, c.unit)}</td><td class="r">${diffHtml(r2(c.difference), c.unit)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">No se hicieron conteos rápidos este día.</p>'}
    </section>

    <section class="card"><h3>Ingresos de efectivo</h3>${moveTable(ins, '+', 'Sin ingresos este día.')}</section>
    <section class="card"><h3>Egresos de efectivo</h3>${moveTable(outs, '−', 'Sin egresos este día.')}</section>

    <section class="card"><h3>Compras recibidas</h3>
      ${buys.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Orden</th><th>Proveedor</th><th>Hora</th><th class="r">Total</th><th class="r">Pagado de caja</th><th></th></tr></thead>
      <tbody>${buys.map((o) => `<tr><td>${esc(o.folio)}${o.source === 'tortilla' ? ' <small class="muted">(tortilla)</small>' : ''}</td><td>${esc(o.supplier_name || '—')}</td><td><small>${timeOf(o.received_at)}</small></td>
        <td class="r">${fmt(o.total)}</td><td class="r">${num(o.cash_paid) ? fmt(o.cash_paid) : '<small class="muted">No</small>'}</td>
        <td class="r"><button class="btn sm" data-action="po-open" data-id="${o.id}">Ver</button></td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="3"><b>Total</b></td><td class="r"><b>${fmt(buysAmt)}</b></td><td class="r"><b>${fmt(buysCash)}</b></td><td></td></tr></tfoot></table></div>`
      : '<p class="muted">No se recibieron compras este día.</p>'}
    </section>

    <section class="card"><h3>Gastos</h3>
      ${exps.length ? `<div class="table-wrap"><table class="table compact"><thead><tr><th>Gasto</th><th>Concepto</th><th>Pago</th><th class="r">Monto</th><th class="r">De caja</th><th></th></tr></thead>
      <tbody>${exps.map((e) => `<tr><td>${esc(e.folio)}</td><td>${esc(e.category || '')}${e.description ? ` · ${esc(e.description)}` : ''}${e.supplier_name ? `<br><small class="muted">${esc(e.supplier_name)}</small>` : ''}</td>
        <td><small>${esc(EXP_PAY[e.payment_method] || e.payment_method || '')}</small></td><td class="r">${fmt(e.amount)}</td><td class="r">${num(e.cash_paid) ? fmt(e.cash_paid) : '<small class="muted">No</small>'}</td>
        <td class="r"><button class="btn sm" data-action="exp-open" data-id="${e.id}">Ver</button></td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="3"><b>Total</b></td><td class="r"><b>${fmt(expsAmt)}</b></td><td class="r"><b>${fmt(expsCash)}</b></td><td></td></tr></tfoot></table></div>`
      : '<p class="muted">No se registraron gastos este día.</p>'}
    </section>
  </div>`;
}
afterRender.day = (main) => {
  const go = (ds) => { S.dayDate = ds; render(); };
  $('#dayDate', main).addEventListener('change', (e) => { if (e.target.value) go(e.target.value); });
  $$('[data-day]', main).forEach((btn) => btn.addEventListener('click', () => {
    const step = Number(btn.dataset.day);
    if (!step) return go(ymd(new Date()));
    const [y, m, d] = (S.dayDate || ymd(new Date())).split('-').map(Number);
    go(ymd(new Date(y, m - 1, d + step)));
  }));
};

function saleModal(s) {
  if (!s) return;
  openModal(`${freeItems(s).length ? `<p class="center">${freeChip(s)}</p>` : ''}${ticketHtml(s)}<div class="row gap end wrap"><button class="btn ghost" data-action="close">Cerrar</button>
    ${s.status === 'completed' && can('cancel_sales') && !returnsOf(s).length ? '<button class="btn danger ghost" id="saleCancel">Cancelar venta</button>' : ''}
    ${canReturn() && ['ok', 'partial'].includes(saleState(s).key) ? `<button class="btn" data-action="sale-return" data-id="${s.id}">Devolución</button>` : ''}
    <button class="btn" data-action="print-ticket" data-id="${s.id}"><i class="ic ic-printer"></i> Reimprimir</button></div>`);
  $('#saleCancel')?.addEventListener('click', async () => {
    if (!await ask(`¿Cancelar la venta ${s.folio}? Los productos regresarán al inventario.${s.payment_method === 'credit' ? `\n\nSe descuentan ${fmt(s.total)} de la cuenta de ${s.customer_name || 'el cliente'}.` : ''}${usesMethod(s, 'mp_point') ? '\n\nOJO: el reembolso de la tarjeta se hace desde la app de Mercado Pago.' : ''}${s.payment_method === 'split' && usesMethod(s, 'cash') ? `\n\nSale de la caja la parte en efectivo: ${fmt(paidWith(s, 'cash'))}.` : ''}`)) return;
    if (usesMethod(s, 'cash') && !S.session) { toast('Abre la caja para registrar la devolución del efectivo'); return openCashModal(() => saleModal(s)); }
    const pairs = [['sales', { ...s, status: 'cancelled' }]];
    for (const i of s.items) if (i.product_id) pairs.push(movement(i.product_id, i.qty, 'sale_cancel', s.id, `Cancelación ${s.folio}`));
    if (usesMethod(s, 'cash')) pairs.push(['cash_movements', { id: uuid(), session_id: S.session.id, type: 'out', kind: 'refund', amount: paidWith(s, 'cash'), reason: `Devolución venta ${s.folio}${s.payment_method === 'split' ? ' (parte en efectivo)' : ''}`, user_name: userName(), device_id: S.device.id }]);
    if (s.payment_method === 'credit' && s.customer_id) pairs.push(['debt_moves', { id: uuid(), customer_id: s.customer_id, kind: 'money', type: 'payment', amount: r2(s.total), item: null, method: 'cancel', sale_id: s.id, ref: s.folio, session_id: S.session?.id || null, cash_move_id: null, note: '', user_name: userName(), device_id: S.device.id }]);
    closeModal();
    await saveMany(pairs);
    toast('Venta cancelada', 'ok');
  });
}
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportSalesCSV() {
  const { sales, rets } = periodSales();
  const rows = [['folio', 'fecha', 'estado', 'metodo', 'producto', 'cantidad', 'precio', 'importe']];
  for (const s of sales) for (const i of s.items) rows.push([s.folio, s.created_at, s.status, payLabel(s), i.name, i.qty, i.price, r2(i.qty * i.price)]);
  for (const r of rets) for (const i of r.items) rows.push([`${r.folio} (venta ${r.sale_folio})`, r.created_at, 'devolucion', PAY[r.refund_method], i.name, -i.qty, i.price, -r2(i.qty * i.price)]);
  downloadCSV('ventas', rows);
}
function exportSpendCSV() {
  const { exps, buys } = periodSpend();
  downloadCSV('gastos-y-compras', [['tipo', 'folio', 'fecha', 'categoria', 'proveedor', 'concepto', 'forma de pago', 'importe', 'pagado de caja'],
    ...exps.map((e) => ['Gasto', e.folio, e.expense_date, e.category, e.supplier_name, e.description, EXP_PAY[e.payment_method] || e.payment_method, r2(e.amount), r2(e.cash_paid)]),
    ...buys.map((o) => ['Compra', o.folio, ymd(new Date(o.received_at)), 'Mercancía', o.supplier_name, o.notes, '', r2(o.total), r2(o.cash_paid)])]);
}
function downloadCSV(name, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  download(`${name}-${S.range === 'custom' ? `${S.repFrom}-a-${S.repTo}` : S.range}.csv`, `﻿${csv}`, 'text/csv');
}

// ---------- TEMAS DE TEMPORADA ----------
// Colores, franja ilustrada y personaje (un capibara con accesorios) según la fiesta o la estación.
// Los temas y dibujos viven en themes.js. El administrador elige en Ajustes: automático, uno fijo o ninguno;
// se guarda en app_settings 'theme' para que todos los dispositivos se vean igual.
const themeMode = () => S.appSettings.get('theme')?.value?.mode || 'auto';
const themeMascot = () => { const w = S.appSettings.get('theme')?.value?.mascot; return MASCOTS[w] ? w : 'capibara'; };
const currentTheme = () => { const m = themeMode(); return m === 'auto' ? seasonTheme() : m === 'none' ? '' : (THEMES[m] ? m : ''); };
function applyTheme() {
  const t = currentTheme();
  const who = themeMascot();
  const top = $('#mascotTop');
  if ((document.body.dataset.theme || '') === t && (!top || top.dataset.t === `${t}|${who}`)) return;
  const st = document.body.style;
  THEME_VAR_NAMES.forEach((v) => { st.removeProperty(v); document.documentElement.style.removeProperty(v); }); // también los que puso boot.js
  const vars = t ? themeVars(t) : null;
  if (t) {
    document.body.dataset.theme = t;
    Object.entries(vars).forEach(([k, v]) => st.setProperty(k, v));
  } else delete document.body.dataset.theme;
  if (top) { top.innerHTML = t ? mascotSVG(t, 'mascot', who) : ''; top.dataset.t = `${t}|${who}`; }
  const color = THEMES[t]?.c[1] || '#0f766e';
  $('meta[name="theme-color"]')?.setAttribute('content', color);
  // Para la próxima carga: boot.js lo aplica antes de dibujar la página (así no se ve el verde de base un instante)
  try { localStorage.setItem('pos-theme', JSON.stringify(t ? { vars, color } : {})); } catch { /* sin espacio: no pasa nada */ }
}
// Personaje con su saludo, para la venta vacía
// Capibara feliz en la caja (con el tema activo) para las confirmaciones
const doneArt = () => `<div class="sale-done">${registerSVG(currentTheme(), 'sale-done-art')}</div>`;
const themeHello = () => { const t = currentTheme(); return t ? `<div class="cart-hello">${mascotSVG(t, 'mascot mascot-big', themeMascot())}<span class="bubble">${esc(THEMES[t].hello)}</span></div>` : ''; };
function viewThemeSection() {
  if (!isAdmin()) return '';
  const m = themeMode();
  const season = seasonTheme();
  const opt = (v, l) => `<option value="${v}" ${m === v ? 'selected' : ''}>${l}</option>`;
  const group = (kind, label) => `<optgroup label="${label}">${Object.entries(THEMES).filter(([, t]) => t.kind === kind).map(([k, t]) => opt(k, `${t.name} (siempre)`)).join('')}</optgroup>`;
  const cur = currentTheme();
  const who = themeMascot();
  return `<section class="card"><h3>Tema de la app</h3>
    <div class="theme-now">${cur ? mascotSVG(cur, 'mascot', who) : ''}<div><b>${cur ? esc(THEMES[cur].name) : 'Sin tema'}</b><br><small class="muted">${cur ? esc(THEMES[cur].hello) : 'Colores normales de la app'}</small></div></div>
    <label>Colores, adornos y personaje<select id="themeSel">
      ${opt('auto', `Automático según la fecha (ahora: ${season ? THEMES[season].name : 'normal'})`)}
      ${opt('none', 'Normal, sin tema')}
      ${group('fiesta', 'Fiestas')}${group('estacion', 'Estaciones del año')}
    </select></label>
    <div class="mascot-pick"><span class="mascot-pick-l">Personaje</span>
      ${Object.entries(MASCOTS).map(([k, c]) => `<button type="button" class="mascot-opt ${k === who ? 'on' : ''}" data-mascot="${k}" aria-pressed="${k === who}">${mascotSVG(cur || 'primavera', 'mascot', k)}<span>${esc(c.name)}</span></button>`).join('')}
    </div>
    <details class="theme-cal"><summary>Ver el calendario de temas (${Object.keys(THEMES).length})</summary>
      <p class="muted"><small>En automático, las fiestas tienen prioridad; el resto del año se usa la estación.</small></p>
      <div class="theme-grid">${Object.entries(THEMES).map(([k, t]) => `<div class="theme-card ${k === cur ? 'on' : ''}">${mascotSVG(k, 'mascot', who)}<div><b>${esc(t.name)}</b><br><small class="muted">${esc(t.when)}</small></div></div>`).join('')}</div>
    </details>
    <p class="muted"><small>Se aplica en todos los dispositivos.</small></p>
  </section>`;
}
async function saveTheme(patch) {
  const prev = S.appSettings.get('theme');
  const value = { mode: themeMode(), mascot: themeMascot(), ...patch };
  await saveMany([['app_settings', { ...(prev || {}), id: 'theme', value, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }]]);
  applyTheme();
  toast(patch.mascot ? `Personaje: ${MASCOTS[value.mascot].name}` : 'Tema guardado', 'ok');
}

// Sugeridos del Conteo rápido, desde Ajustes (solo administrador)
function viewQuickCountSection() {
  if (!isAdmin()) return '';
  return `<section class="card"><h3>Conteo rápido · productos sugeridos</h3>
    <p class="muted"><small>Estos productos aparecen siempre en el <b>Conteo rápido</b> para todos los cajeros.</small></p>
    <div id="qcSetList"></div>
    ${catalogSearchBox(0, 'qcSetSearch', 'Agregar producto: nombre, código de barras o SKU…')}
  </section>`;
}
function fillQuickCountSettings() {
  const box = $('#qcSetList');
  if (!box) return;
  const ids = quickCountIds();
  box.innerHTML = ids.length ? `<div class="qc-set">${ids.map((id, i) => {
    const p = product(id);
    return `<div class="qc-set-row"><span class="grow"><b>${esc(p.name)}</b><br><small class="muted">${[p.barcode, p.sku].filter(Boolean).map(esc).join(' · ') || '&nbsp;'}</small></span>
      <button class="btn sm ghost" data-qcs-up="${i}" title="Subir" aria-label="Subir" ${i ? '' : 'disabled'}><i class="ic ic-arrow-up"></i></button>
      <button class="btn sm ghost" data-qcs-down="${i}" title="Bajar" aria-label="Bajar" ${i < ids.length - 1 ? '' : 'disabled'}><i class="ic ic-arrow-down"></i></button>
      <button class="btn sm danger ghost" data-qcs-del="${id}" title="Quitar de sugeridos" aria-label="Quitar"><i class="ic ic-x"></i></button></div>`;
  }).join('')}</div>` : '<p class="muted">No hay productos sugeridos. Búscalos abajo para agregarlos.</p>';
  const save = async (list, msg) => {
    try { await saveQuickCountIds(list); toast(msg, 'ok'); } catch (e) { if (!(e instanceof PreviewBlocked)) toast(`No se pudo guardar: ${e.message}`, 'err'); }
    fillQuickCountSettings();
  };
  $$('[data-qcs-del]', box).forEach((b) => b.addEventListener('click', () => save(ids.filter((x) => x !== b.dataset.qcsDel), `${product(b.dataset.qcsDel)?.name} ya no es sugerido`)));
  const move = (i, d) => { const l = [...ids]; [l[i], l[i + d]] = [l[i + d], l[i]]; save(l, 'Orden guardado'); };
  $$('[data-qcs-up]', box).forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.qcsUp), -1)));
  $$('[data-qcs-down]', box).forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.qcsDown), 1)));
}

// Productos sin uso: nunca se han vendido ni han tenido movimientos de inventario (existencia inicial, compras,
// ajustes o conteos). Desde Ajustes el administrador elige cuáles eliminar; se marcan como eliminados igual que
// el botón Eliminar del producto (se pueden recuperar en la base de datos) y sus fotos se conservan.
function unusedProducts() {
  const used = new Set(S.movements.map((m) => m.product_id));
  for (const s of S.sales) for (const i of s.items || []) if (i.product_id) used.add(i.product_id);
  return S.products.filter((p) => !used.has(p.id)).sort(byName);
}
function viewUnusedSection() {
  if (!isAdmin()) return '';
  const n = unusedProducts().length;
  return `<section class="card"><h3>Productos sin uso</h3>
    <p class="muted"><small>Productos que nunca se han vendido ni han tenido movimientos de inventario (existencia inicial, compras, ajustes o conteos). Revisa la lista y elimina los que ya no manejas.</small></p>
    <button class="btn" data-action="unused-products" ${n ? '' : 'disabled'}>${n ? `Ver ${n} producto(s) sin uso` : 'Todos los productos se han usado'}</button>
  </section>`;
}
function unusedModal(sel = new Set(), q = '') {
  const all = unusedProducts();
  sel = new Set([...sel].filter((id) => all.some((p) => p.id === id)));
  openModal(`<h2>Productos sin uso <small class="muted">· ${all.length}</small></h2>
    <p class="muted"><small>Nunca se han vendido ni han tenido movimientos de inventario. Marca los que ya no manejas y elimínalos.</small></p>
    <div class="row gap wrap un-tools"><input type="search" id="unQ" placeholder="Buscar por nombre, categoría o código…" value="${esc(q)}" autocomplete="off">
      <button class="btn sm" id="unAll">Marcar los que se ven</button><button class="btn sm ghost" id="unNone">Desmarcar los que se ven</button></div>
    <div class="un-list">${all.map((p) => `<label class="un-row" data-name="${esc(norm(`${p.name} ${p.category || ''} ${codesOf(p).join(' ')} ${p.sku || ''}`))}">
        <input type="checkbox" class="unChk" data-id="${p.id}" ${sel.has(p.id) ? 'checked' : ''}>
        <span class="un-ph">${imgTag(p, 'un-img') || '<i class="ic ic-box"></i>'}</span>
        <span class="grow"><b>${esc(p.name)}</b><br><small class="muted">${esc(p.category || 'Sin categoría')} · ${fmt(p.price)}${p.unit === 'kg' ? '/kg' : ''}${p.barcode ? ` · ${esc(p.barcode)}` : ''}${p.created_at ? ` · creado ${dateTime(p.created_at)}` : ''}</small></span>
      </label>`).join('')}</div>
    <p class="muted" id="unEmpty" hidden>Ningún producto coincide con la búsqueda.</p>
    <div class="row gap end wrap"><span class="grow muted" id="unCount"></span><button class="btn ghost" data-action="close">Cerrar</button>
      <button class="btn danger" id="unDel" disabled>Eliminar seleccionados</button></div>`, { wide: true });
  const m = $('#modal');
  const rows = $$('.un-row', m);
  const upd = () => {
    const n = $$('.unChk', m).filter((c) => c.checked).length;
    $('#unCount').textContent = n ? `${n} seleccionado(s)` : '';
    $('#unDel').disabled = !n;
    $('#unDel').textContent = n ? `Eliminar ${n} producto(s)` : 'Eliminar seleccionados';
    rows.forEach((r) => r.classList.toggle('on', $('input', r).checked));
  };
  const filter = () => {
    const t = norm($('#unQ').value.trim());
    rows.forEach((r) => { r.hidden = !!t && !hasWords(r.dataset.name, t); });
    $('#unEmpty').hidden = rows.some((r) => !r.hidden);
  };
  const shown = () => rows.filter((r) => !r.hidden).map((r) => $('input', r));
  $('#unQ').addEventListener('input', filter);
  $('#unAll').addEventListener('click', () => { shown().forEach((c) => { c.checked = true; }); upd(); });
  $('#unNone').addEventListener('click', () => { shown().forEach((c) => { c.checked = false; }); upd(); });
  $('.un-list', m).addEventListener('change', upd);
  $('#unDel').addEventListener('click', async () => {
    const ids = $$('.unChk', m).filter((c) => c.checked).map((c) => c.dataset.id);
    const list = ids.map(product).filter(Boolean);
    if (!list.length) return;
    const names = list.slice(0, 8).map((p) => `• ${p.name}`).join('\n') + (list.length > 8 ? `\n… y ${list.length - 8} más` : '');
    if (!await ask(`¿Eliminar ${list.length} producto(s)?\n\n${names}\n\nDejarán de aparecer en todos los dispositivos.`)) return;
    const q = $('#unQ').value;
    try {
      await saveMany(list.map((p) => ['products', { ...p, deleted: true }]));
      toast(`${list.length} producto(s) eliminados`, 'ok');
      if (unusedProducts().length) unusedModal(new Set(), q); else closeModal();
    } catch (e) { if (!(e instanceof PreviewBlocked)) toast(`No se pudo eliminar: ${e.message}`, 'err'); }
  });
  filter(); upd();
}

// ---------- ESPACIO EN LA NUBE (solo administrador) ----------
// La base revisa sola todos los días (pos_health_check) y avisa por notificación y Telegram si algo pasa del 80 %.
// Aquí se ve el detalle, y en Vender sale un aviso al administrador mientras siga arriba del 80 %.
const HEALTH_WARN = 80;
const usagePct = (u) => ({ db: u ? Math.round((u.db_mb / u.db_limit_mb) * 1000) / 10 : 0, files: u ? Math.round((u.files_mb / u.files_limit_mb) * 1000) / 10 : 0 });
async function loadHealth() {
  if (!isAdmin() || !sync.status.loggedIn || !navigator.onLine) return null;
  try { S.health = await sync.rpc('pos_db_usage'); } catch { /* sin conexión: se intenta después */ }
  return S.health;
}
function healthBanner() {
  if (!isAdmin() || !S.health) return '';
  const p = usagePct(S.health);
  const max = Math.max(p.db, p.files);
  if (max < HEALTH_WARN) return '';
  return `<div class="warn row gap wrap"><span class="grow"><i class="ic ic-alert"></i> <b>Se está llenando el espacio de la nube (${max}%).</b> Si se llena, la app deja de poder guardar en la nube.</span><button class="btn sm" data-action="go-settings">Ver detalle</button></div>`;
}
function viewHealthSection() {
  if (!isAdmin()) return '';
  return `<section class="card"><h3>Espacio en la nube</h3><div id="healthBody"><span class="spinner"></span></div>
    <p class="muted"><small>Se revisa sola todos los días a las 8 a. m. Si la base de datos o las fotos pasan del ${HEALTH_WARN}% te llega un aviso (notificación y Telegram de avisos).</small></p></section>`;
}
async function fillHealth() {
  const box = $('#healthBody');
  if (!box) return;
  const bar = (label, used, limit, pct, extra = '') => `<div class="hl-row"><div class="row gap"><b class="grow">${label}</b><span>${used} de ${limit >= 1024 ? `${Math.round(limit / 102.4) / 10} GB` : `${limit} MB`} · <b>${pct}%</b></span></div>
    <div class="hl-bar ${pct >= 95 ? 'hl-crit' : pct >= HEALTH_WARN ? 'hl-warn' : ''}"><span style="width:${Math.min(100, Math.max(1.5, pct))}%"></span></div>${extra}</div>`;
  let dev = '';
  try {
    const e = await navigator.storage?.estimate?.();
    if (e?.usage != null) dev = `<p class="muted"><small>Este dispositivo guarda una copia de los datos para funcionar sin internet: usa ${Math.round(e.usage / 104857.6) / 10} MB.</small></p>`;
  } catch { /* el navegador no lo informa */ }
  if (!sync.status.loggedIn || !navigator.onLine) { box.innerHTML = `<p class="muted">Necesitas internet e iniciar sesión para ver el espacio de la nube.</p>${dev}`; return; }
  const u = await loadHealth();
  if (!box.isConnected) return;
  if (!u) { box.innerHTML = `<p class="warn">No se pudo consultar el espacio de la nube.</p>${dev}`; return; }
  const p = usagePct(u);
  const when = u.last_check ? `Última revisión automática: ${dateTime(u.last_check)}` : 'La revisión automática aún no ha corrido.';
  box.innerHTML = `${bar('Base de datos', `${u.db_mb} MB`, u.db_limit_mb, p.db)}
    ${bar('Fotos (productos y tickets)', `${u.files_mb} MB`, u.files_limit_mb, p.files, `<small class="muted">${u.files} archivos</small>`)}
    ${dev}<p class="muted"><small>${when}<br>Límites del plan gratuito de Supabase.</small></p>
    <div class="row gap wrap"><button class="btn sm" id="hlTest">Enviar aviso de prueba</button></div>`;
  $('#hlTest').addEventListener('click', async () => {
    const b = $('#hlTest'); b.disabled = true;
    try { blockInPreview(); await sync.rpc('pos_db_health_test'); toast('Aviso de prueba enviado: debe llegarte en unos segundos', 'ok'); } catch (e) { if (!(e instanceof PreviewBlocked)) toast(`No se pudo: ${e.message}`, 'err'); }
    b.disabled = false;
  });
}

// ---------- AJUSTES ----------
function viewSettings() {
  const st = sync.status;
  const cfg = sync.config() || {};
  return `<div class="page narrow">
    <h2>Ajustes</h2>
    ${can('settings') ? `<section class="card"><h3>Negocio</h3><div class="form-grid">
      <label class="span2">Nombre del negocio<input id="setName" value="${esc(S.settings.business_name || '')}"></label>
      <label class="span2">Pie de ticket<input id="setFooter" value="${esc(S.settings.ticket_footer || '')}"></label></div>
      <p class="muted">Este dispositivo: prefijo de folios <b>${esc(S.device.prefix)}</b></p>
      <button class="btn primary" data-action="save-settings">Guardar</button></section>` : ''}

    ${viewThemeSection()}
    ${viewQuickCountSection()}
    ${viewUnusedSection()}
    ${viewHealthSection()}
    ${viewAppSection()}

    ${viewScaleSection()}

    ${viewUsersSection()}

    <section class="card"><h3>Nube y sincronización (Supabase)</h3>
      ${isAdmin() ? `<p class="muted">Sin esto la app funciona igual, pero los datos solo quedan en este dispositivo.</p>
      <div class="form-grid">
        <label class="span2">URL del proyecto<input id="sbUrl" placeholder="https://xxxx.supabase.co" value="${esc(cfg.url || '')}"></label>
        <label class="span2">Clave pública (anon / publishable key)<input id="sbKey" value="${esc(cfg.anonKey || '')}"></label>
      </div>
      <button class="btn" data-action="save-supabase">Guardar conexión</button>
      <hr>` : ''}
      ${st.loggedIn ? `<p>Sesión iniciada como <b>${esc(st.email)}</b></p>
        <p class="muted">Pendientes por subir: <b>${st.pending}</b> · Última sincronización: ${st.lastSync ? dateTime(st.lastSync) : 'nunca'}${st.error ? `<br><span class="low">Error: ${esc(st.error)}</span>` : ''}</p>
        ${st.rejected && isAdmin() ? `<p class="warn">${st.rejected} cambio(s) no fueron aceptados por la nube. <button class="btn sm" data-action="show-rejected">Ver</button></p>` : ''}
        <div class="row gap"><button class="btn primary" data-action="sync-now">Sincronizar ahora</button><button class="btn ghost" data-action="logout"><i class="ic ic-logout"></i> Cerrar sesión</button></div>`
      : `<div class="form-grid"><label>Correo<input id="lgEmail" type="email" autocomplete="username"></label><label>Contraseña<input id="lgPass" type="password" autocomplete="current-password"></label></div>
        <div class="row gap"><button class="btn primary" data-action="login">Iniciar sesión</button><button class="btn" data-action="signup">Crear cuenta</button></div>`}
    </section>

    ${can('settings') ? `<section class="card"><h3>Terminal Mercado Pago Point</h3>
      ${S.settings.terminal_id ? `<p>Terminal seleccionada en este dispositivo: <b>${esc(S.settings.terminal_name || S.settings.terminal_id)}</b></p>` : '<p class="muted">Aún no hay terminal seleccionada en este dispositivo.</p>'}
      <div class="row gap wrap"><button class="btn" data-action="mp-terminals">Buscar mis terminales</button>${S.settings.terminal_id ? '<button class="btn danger ghost" data-action="mp-unlink"><i class="ic ic-x"></i> Desvincular de este dispositivo</button>' : ''}</div>
      <p class="muted"><small>Desvincular de este dispositivo solo hace que aquí ya no se manden cobros a la terminal. Para que la terminal vuelva a cobrar por su cuenta (sin este sistema), usa <b>Quitar modo PDV</b> en la lista de terminales. <b>Olvidar</b> (administrador) la quita de la lista en todos los dispositivos.</small></p>
      <div id="mpList"></div>
    </section>

    <section class="card"><h3>Respaldo</h3>
      <div class="row gap wrap"><button class="btn" data-action="backup">Descargar respaldo</button>
      ${isAdmin() ? '<label class="btn">Restaurar respaldo<input type="file" id="restoreFile" accept="application/json" hidden></label>' : ''}</div></section>` : ''}
  </div>`;
}
afterRender.settings = (main) => {
  fillHealth();
  drawTerminals(); // la lista de terminales ya consultada no se pierde al volver a dibujar Ajustes
  fillPush();
  fillTelegram();
  fillQuickCountSettings();
  bindCatalogSearch(main, 'qcSetSearch', async (_i, p) => {
    const inp = $('.qcSetSearch', main);
    inp.value = ''; inp.nextElementSibling.classList.add('hidden');
    if (noStock(p)) return noStockToast(p);
    const ids = quickCountIds();
    if (ids.includes(p.id)) return toast(`${p.name} ya está en los sugeridos`);
    await saveQuickCountIds([...ids, p.id]);
    toast(`${p.name} agregado a sugeridos`, 'ok');
    fillQuickCountSettings();
  });
  $('#themeSel', main)?.addEventListener('change', (e) => saveTheme({ mode: e.target.value }));
  $$('[data-mascot]', main).forEach((b) => b.addEventListener('click', () => { if (b.dataset.mascot !== themeMascot()) saveTheme({ mascot: b.dataset.mascot }); }));
  $('#restoreFile', main)?.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f || !isAdmin() || !await ask('¿Restaurar este respaldo? Se combinará con los datos actuales.')) return;
    try { await db.importAll(JSON.parse(await f.text())); sync.schedule(); await refresh(); toast('Respaldo restaurado', 'ok'); }
    catch (err) { toast(`Respaldo inválido: ${err.message}`, 'err'); }
  });
};
async function saveSettings(patch) {
  S.settings = { ...S.settings, ...patch };
  await db.setMeta('settings', S.settings);
}
// Terminales olvidadas: no se muestran en la lista (Mercado Pago no permite quitarlas de la cuenta desde aquí).
// Se guardan para todos los dispositivos en app_settings 'mp_hidden_terminals' = { ids: [...] } (solo el administrador).
const hiddenTerms = () => { const v = S.appSettings.get('mp_hidden_terminals')?.value?.ids; return Array.isArray(v) ? v : []; };
async function saveHiddenTerms(ids) {
  const prev = S.appSettings.get('mp_hidden_terminals');
  await saveMany([['app_settings', { ...(prev || {}), id: 'mp_hidden_terminals', value: { ids: [...new Set(ids)] }, user_name: userName(), device_id: S.device.id, created_at: prev?.created_at }]]);
}
async function loadTerminals() {
  const box = $('#mpList');
  box.innerHTML = '<p><span class="spinner"></span> Consultando Mercado Pago…</p>';
  try {
    const res = await sync.callFunction('mp-point', { action: 'list_terminals' });
    S.mpTerms = res?.data?.terminals || [];
    drawTerminals();
  } catch (e) { box.innerHTML = `<p class="warn">${esc(e.message)}</p>`; }
}
// Dibuja la última lista consultada (se vuelve a dibujar sola al regresar a Ajustes)
function drawTerminals() {
  const box = $('#mpList');
  if (!box || !S.mpTerms) return;
  const list = S.mpTerms;
  const hidden = hiddenTerms();
  const showHidden = !!S.mpShowHidden;
  const forgotten = list.filter((t) => hidden.includes(t.id));
  const shown = list.filter((t) => showHidden || !hidden.includes(t.id));
  const place = (name, id, label) => (name ? esc(name) : id ? `${label} #${esc(id)}` : '<span class="muted">sin asignar</span>');
  const row = (t) => {
    const gone = hidden.includes(t.id);
    const btns = gone
      ? (isAdmin() ? `<button class="btn sm" data-remember="${esc(t.id)}">Volver a mostrar</button>` : '')
      : `${t.operating_mode !== 'PDV' ? `<button class="btn sm" data-pdv="${esc(t.id)}">Activar modo PDV</button>` : `<button class="btn sm danger ghost" data-standalone="${esc(t.id)}">Quitar modo PDV</button>`}${t.id === S.settings.terminal_id ? '<button class="btn sm danger ghost" data-action="mp-unlink">Desvincular</button>' : `<button class="btn sm primary" data-term="${esc(t.id)}">Usar esta</button>`}${isAdmin() ? `<button class="btn sm ghost" data-forget="${esc(t.id)}" title="Quitarla de esta lista en todos los dispositivos"><i class="ic ic-x"></i> Olvidar</button>` : ''}`;
    return `<div class="list-row ${gone ? 'inactive' : ''}"><div><b>${esc(t.id)}</b>${t.id === S.settings.terminal_id ? ' <span class="badge received">En uso</span>' : ''}${gone ? ' <span class="badge">Olvidada</span>' : ''}
        <br><small class="term-where"><i class="ic ic-bank"></i> Tienda: <b>${place(t.store_name, t.store_id, 'Tienda')}</b> · Caja: <b>${place(t.pos_name, t.pos_id, 'Caja')}</b></small>
        <br><small class="muted">Modo: ${esc(t.operating_mode)}</small></div>
      <div class="row gap wrap">${btns}</div></div>`;
  };
  box.innerHTML = (!list.length ? '<p class="muted">No se encontraron terminales en tu cuenta de Mercado Pago.</p>'
    : shown.length ? `<div class="list">${shown.map(row).join('')}</div>` : '<p class="muted">Todas las terminales de tu cuenta están olvidadas.</p>')
    + (forgotten.length ? `<div class="row gap wrap"><button class="btn sm ghost" id="mpShowHidden">${showHidden ? 'Ocultar las olvidadas' : `Ver olvidadas (${forgotten.length})`}</button></div>` : '');
  $('#mpShowHidden', box)?.addEventListener('click', () => { S.mpShowHidden = !showHidden; drawTerminals(); });
  $$('[data-term]', box).forEach((b) => b.addEventListener('click', async () => { await saveSettings({ terminal_id: b.dataset.term, terminal_name: b.dataset.term }); toast('Terminal seleccionada', 'ok'); render(); }));
  $$('[data-pdv]', box).forEach((b) => b.addEventListener('click', async () => {
    try { await sync.callFunction('mp-point', { action: 'set_pdv', terminal_id: b.dataset.pdv }); toast('Modo PDV activado. Reinicia la terminal si lo pide.', 'ok'); loadTerminals(); }
    catch (e) { toast(e.message, 'err'); }
  }));
  // Quitar modo PDV: la terminal deja de recibir cobros de este sistema y vuelve a cobrar por su cuenta
  $$('[data-standalone]', box).forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.standalone;
    const here = id === S.settings.terminal_id;
    if (!await ask(`¿Quitar el modo PDV a la terminal ${id}?\n\nDejará de recibir cobros desde esta app (en ningún dispositivo) y volverá a cobrar por su cuenta.${here ? ' También se desvincula de este dispositivo.' : ''} Se puede volver a activar después.`)) return;
    try {
      blockInPreview();
      await sync.callFunction('mp-point', { action: 'set_standalone', terminal_id: id });
      if (here) await saveSettings({ terminal_id: '', terminal_name: '' });
      toast('Modo PDV quitado. Reinicia la terminal si lo pide.', 'ok');
      if (here) render(); else loadTerminals();
    } catch (e) { if (!(e instanceof PreviewBlocked)) toast(e.message, 'err'); }
  }));
  // Olvidar: se quita de la lista (en todos los dispositivos). No cambia nada en Mercado Pago.
  $$('[data-forget]', box).forEach((b) => b.addEventListener('click', async () => {
    const t = list.find((x) => x.id === b.dataset.forget);
    if (!t || !isAdmin()) return;
    const here = t.id === S.settings.terminal_id;
    if (!await ask(`¿Olvidar la terminal ${t.id}?\n\nYa no aparecerá en esta lista en ningún dispositivo${here ? ' y se desvincula de este' : ''}. En Mercado Pago no cambia nada${t.operating_mode === 'PDV' ? ' (sigue en modo PDV: si quieres que cobre por su cuenta, primero usa «Quitar modo PDV»)' : ''}. Para quitarla de tu cuenta hay que hacerlo desde la app de Mercado Pago.\n\nLa puedes volver a mostrar con «Ver olvidadas».`)) return;
    try {
      await saveHiddenTerms([...hiddenTerms(), t.id]);
      if (here) { await saveSettings({ terminal_id: '', terminal_name: '' }); render(); }
      toast('Terminal olvidada', 'ok');
    } catch (e) { if (!(e instanceof PreviewBlocked)) toast(e.message, 'err'); }
  }));
  $$('[data-remember]', box).forEach((b) => b.addEventListener('click', async () => {
    try { await saveHiddenTerms(hiddenTerms().filter((x) => x !== b.dataset.remember)); toast('La terminal vuelve a aparecer en la lista', 'ok'); } catch (e) { if (!(e instanceof PreviewBlocked)) toast(e.message, 'err'); }
  }));
}
// Desvincular la terminal de este dispositivo: aquí ya no se mandan cobros con "Tarjeta (Mercado Pago Point)"
async function unlinkTerminal() {
  const name = S.settings.terminal_name || S.settings.terminal_id;
  if (!name) return;
  if (!await ask(`¿Desvincular la terminal ${name} de este dispositivo?\n\nAquí ya no se podrá cobrar con "Tarjeta (Mercado Pago Point)" hasta elegir una terminal otra vez. La terminal y los demás dispositivos no cambian.`)) return;
  await saveSettings({ terminal_id: '', terminal_name: '' });
  toast('Terminal desvinculada de este dispositivo', 'ok');
  render();
}

// ---------- SESIÓN Y USUARIOS ----------
function viewLock(mode) {
  const st = sync.status;
  if (mode === 'locked') {
    return `<div class="lock"><div class="card lock-card">
      <div class="big-icon center brand"><i class="ic ic-lock"></i></div><h2 class="center">Inicia sesión</h2>
      <p class="muted center">Este punto de venta está ligado a la cuenta del negocio. Entra con tu usuario de cajero o administrador.</p>
      ${!st.online ? '<p class="warn">Sin internet no se puede iniciar sesión. Si alguien ya tenía la sesión abierta en este dispositivo, sigue funcionando sin conexión.</p>' : ''}
      <form id="lockForm"><div class="form-grid one"><label>Correo<input id="lgEmail" type="email" autocomplete="username" required></label>
      <label>Contraseña<input id="lgPass" type="password" autocomplete="current-password" required></label></div>
      <button class="btn primary big full" type="submit">Entrar</button></form></div></div>`;
  }
  const msg = mode === 'pending'
    ? `<div class="big-icon center"><span class="spinner"></span></div><h2 class="center">Cargando tus permisos…</h2><p class="muted center">${st.online ? 'Descargando datos del negocio.' : 'Necesitas internet la primera vez que entras en este dispositivo.'}</p>${st.error ? `<p class="warn">${esc(st.error)}</p>` : ''}`
    : `<div class="big-icon center err"><i class="ic ic-ban"></i></div><h2 class="center">Sin acceso</h2><p class="center">El usuario <b>${esc(st.email)}</b> no está dado de alta o fue desactivado.</p><p class="muted center">Pide al administrador que te dé acceso en <b>Ajustes → Usuarios y permisos</b>.</p>`;
  return `<div class="lock"><div class="card lock-card">${msg}
    <div class="row gap end"><button class="btn" data-action="sync-now">Reintentar</button><button class="btn ghost" data-action="logout"><i class="ic ic-logout"></i> Cerrar sesión</button></div></div></div>`;
}
afterRender.lock = (main) => {
  $('#lockForm', main)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', main);
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Entrando…';
    try { await sync.login($('#lgEmail').value.trim(), $('#lgPass').value); render(); }
    catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = 'Entrar'; }
  });
};

function passwordModal() {
  if (previewStaff()) return toast('Sal de la vista previa para cambiar tu contraseña', 'err');
  openModal(`<h2>Cambiar contraseña</h2>
    <p class="muted">${esc(sync.status.email)}</p>
    <label>Contraseña actual<input id="pwOld" type="password" autocomplete="current-password"></label>
    <label>Contraseña nueva<input id="pwNew" type="password" autocomplete="new-password" placeholder="Mínimo 8 caracteres"></label>
    <label>Repite la contraseña nueva<input id="pwNew2" type="password" autocomplete="new-password"></label>
    <label class="check"><input type="checkbox" id="pwShow"> Mostrar contraseñas</label>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="pwOk">Cambiar contraseña</button></div>`);
  $('#pwShow').addEventListener('change', (e) => { $$('#pwOld, #pwNew, #pwNew2').forEach((el) => { el.type = e.target.checked ? 'text' : 'password'; }); });
  $('#pwOk').addEventListener('click', async () => {
    const cur = $('#pwOld').value;
    const next = $('#pwNew').value;
    if (!cur) return toast('Escribe tu contraseña actual', 'err');
    if (next.length < 8) return toast('La contraseña nueva debe tener al menos 8 caracteres', 'err');
    if (next !== $('#pwNew2').value) return toast('Las contraseñas nuevas no coinciden', 'err');
    const btn = $('#pwOk');
    btn.disabled = true;
    btn.textContent = 'Cambiando…';
    try {
      await sync.changePassword(cur, next);
      closeModal();
      toast('Contraseña cambiada. Úsala la próxima vez que inicies sesión en cualquier dispositivo.', 'ok');
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Cambiar contraseña';
      toast(e.message, 'err');
    }
  });
}

function userMenu() {
  const mode = accessMode();
  const u = me();
  if (mode === 'local') {
    return openModal(`<h2><i class="ic ic-user"></i> Administrador (modo local)</h2><p>Estás usando la app sin cuenta en la nube, con todos los permisos.</p>
      <p class="muted">Para tener cajeros con permisos distintos, conecta Supabase en <b>Ajustes</b> e inicia sesión: el primer usuario queda como administrador.</p>
      <div class="row end"><button class="btn primary" data-action="close">Entendido</button></div>`);
  }
  if (previewStaff()) {
    return openModal(`<h2><i class="ic ic-user"></i> Vista previa como ${esc(u.name || u.email)}</h2>
      <p>Estás viendo la app con los permisos de este cajero. Lo que no puede hacer no aparece; lo que sí puede, funciona pero <b>no se guarda</b>.</p>
      <div class="row gap end"><button class="btn ghost" data-action="close">Seguir viendo</button><button class="btn primary" data-action="preview-exit">Volver a administrador</button></div>`);
  }
  const perms = u?.role === 'admin' ? ['Todos (administrador)'] : PERMS.filter(([k]) => u?.permissions?.[k]).map(([, l]) => l);
  const cashiers = u?.role === 'admin' ? S.staff.filter((x) => x.role !== 'admin' && x.active && !x.deleted) : [];
  openModal(`<h2><i class="ic ic-user"></i> ${esc(u?.name || sync.status.email)}</h2>
    <p>${esc(sync.status.email)} · <span class="badge ${u?.role === 'admin' ? 'received' : 'sent'}">${u?.role === 'admin' ? 'Administrador' : 'Cajero'}</span></p>
    <h3>Puede:</h3><ul class="perm-list"><li>Vender</li>${perms.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
    ${cashiers.length ? `<h3>Ver la app como cajero</h3><p class="muted"><small>Para comprobar sus permisos sin cerrar tu sesión. No se guarda nada mientras lo ves.</small></p>
      <div class="row gap wrap">${cashiers.map((x) => `<button class="btn sm" data-action="preview-as" data-id="${x.id}">${esc(x.name || x.email)}</button>`).join('')}</div>` : ''}
    <div class="row gap end wrap"><button class="btn ghost" data-action="close">Cerrar</button><button class="btn" data-action="password">Cambiar contraseña</button><button class="btn" data-action="logout"><i class="ic ic-logout"></i> Cerrar sesión</button></div>`);
}

function viewUsersSection() {
  const mode = accessMode();
  if (mode === 'local') {
    return `<section class="card"><h3>Usuarios y permisos</h3>
      <p class="muted">Para crear cajeros y decidir qué puede hacer cada uno, conecta la nube (Supabase) aquí abajo e inicia sesión. El primer usuario que entre queda como <b>administrador</b>.</p></section>`;
  }
  if (!isAdmin()) return '';
  const list = [...S.staff].sort((a, b) => (a.role === b.role ? (a.name || a.email).localeCompare(b.name || b.email, 'es') : a.role === 'admin' ? -1 : 1));
  return `<section class="card"><h3>Usuarios y permisos</h3>
    <div class="list">${list.map((x) => {
      const n = x.role === 'admin' ? 'Todos los permisos' : `${PERMS.filter(([k]) => x.permissions?.[k]).length} de ${PERMS.length} permisos`;
      return `<div class="list-row ${x.active ? '' : 'inactive'}"><div><b>${esc(x.name || x.email)}</b> ${x.id === sync.userId() ? '<small class="muted">(tú)</small>' : ''}<br>
        <small class="muted">${esc(x.email)} · ${x.role === 'admin' ? 'Administrador' : 'Cajero'} · ${n}${x.active ? '' : ' · <b class="low">Desactivado</b>'}</small></div>
        <div class="row gap">${x.role !== 'admin' && x.active ? `<button class="btn sm ghost" data-action="preview-as" data-id="${x.id}" title="Ver la app con sus permisos">Ver como</button>` : ''}<button class="btn sm" data-action="staff-edit" data-id="${x.id}">Permisos</button></div></div>`;
    }).join('')}</div>
    <div class="row gap end"><button class="btn primary" data-action="staff-new">+ Nuevo cajero</button></div>
    <p class="muted"><small>Crear usuarios y cambiar permisos necesita internet. Los permisos se guardan en cada dispositivo, así que se respetan aunque se vaya la conexión.</small></p>
  </section>`;
}

function staffModal(x) {
  if (!isAdmin()) return;
  if (!navigator.onLine) return toast('Necesitas internet para administrar usuarios', 'err');
  const isNew = !x;
  const self = x && x.id === sync.userId();
  x = x || { name: '', email: '', role: 'cashier', active: true, permissions: { ...DEFAULT_CASHIER_PERMS } };
  const PRESETS = {
    basico: DEFAULT_CASHIER_PERMS,
    encargado: Object.fromEntries(PERMS.filter(([k]) => k !== 'settings').map(([k]) => [k, true])),
    ninguno: {},
  };
  openModal(`<h2>${isNew ? 'Nuevo cajero' : `Permisos de ${esc(x.name || x.email)}`}</h2>
    <form id="stForm" class="form-grid">
      <label>Nombre (aparece en tickets y reportes)<input name="name" value="${esc(x.name)}" required></label>
      <label>Correo${isNew ? '' : ' (no se puede cambiar)'}<input name="email" type="email" value="${esc(x.email)}" ${isNew ? 'required' : 'disabled'}></label>
      <label>${isNew ? 'Contraseña (mínimo 6 caracteres)' : 'Nueva contraseña (déjala vacía para no cambiarla)'}<input name="password" type="text" autocomplete="new-password" ${isNew ? 'required minlength="6"' : ''}></label>
      <label>Rol<select name="role" ${self ? 'disabled' : ''}><option value="cashier" ${x.role !== 'admin' ? 'selected' : ''}>Cajero</option><option value="admin" ${x.role === 'admin' ? 'selected' : ''}>Administrador (todo)</option></select></label>
      ${isNew ? '' : `<label class="check span2"><input type="checkbox" name="active" ${x.active ? 'checked' : ''} ${self ? 'disabled' : ''}> Usuario activo (si lo desactivas ya no podrá entrar)</label>`}
    </form>
    <div id="permBox">
      <div class="row gap wrap"><b class="grow">¿Qué puede hacer?</b>
        <button class="btn sm" data-preset="basico">Cajero básico</button><button class="btn sm" data-preset="encargado">Encargado</button><button class="btn sm" data-preset="ninguno">Solo vender</button></div>
      <div class="perm-grid">
        <label class="check"><input type="checkbox" checked disabled> Vender (siempre)</label>
        ${PERMS.map(([k, l]) => `<label class="check"><input type="checkbox" class="permChk" value="${k}" ${x.permissions?.[k] ? 'checked' : ''}> ${esc(l)}</label>`).join('')}
      </div>
    </div>
    <p class="muted hidden" id="adminNote">Los administradores tienen todos los permisos, incluido administrar usuarios.</p>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button><button class="btn primary" id="stSave">Guardar</button></div>`);
  const roleSel = $('#stForm [name=role]');
  const syncRole = () => {
    const admin = roleSel.value === 'admin';
    $('#permBox').classList.toggle('disabled', admin);
    $$('.permChk, [data-preset]').forEach((el) => { el.disabled = admin; });
    $('#adminNote').classList.toggle('hidden', !admin);
  };
  roleSel.addEventListener('change', syncRole);
  syncRole();
  $$('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    const p = PRESETS[b.dataset.preset];
    $$('.permChk').forEach((c) => { c.checked = !!p[c.value]; });
  }));
  $('#stSave').addEventListener('click', async () => {
    const f = $('#stForm');
    if (!f.reportValidity()) return;
    const fd = new FormData(f);
    const permissions = Object.fromEntries($$('.permChk').map((c) => [c.value, c.checked]));
    const body = {
      action: isNew ? 'create' : 'update',
      id: x.id,
      name: String(fd.get('name') || '').trim(),
      email: isNew ? String(fd.get('email') || '').trim() : undefined,
      password: String(fd.get('password') || '') || undefined,
      role: self ? x.role : fd.get('role'),
      active: isNew || self ? true : fd.get('active') === 'on',
      permissions,
    };
    const btn = $('#stSave');
    btn.disabled = true;
    try {
      blockInPreview();
      const res = await sync.callFunction('admin-users', body);
      await db.mergeRemote('staff', [res.staff], new Set());
      closeModal();
      await refresh();
      toast(isNew ? `Usuario creado. Ya puede entrar con ${body.email}` : 'Permisos guardados', 'ok');
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  });
}

async function showRejected() {
  const list = await sync.rejectedChanges();
  const desc = (r) => (r.table === 'tortilla_receipts' ? `Entrega de tortilla: ${r.row.kg} kg × ${r.row.price}` : '') || r.row.name || r.row.folio || `${r.row.type || ''} ${r.row.qty ?? ''}`.trim() || r.row.id;
  openModal(`<h2>Cambios rechazados</h2><p class="muted">La nube no aceptó estos cambios; lo demás sí se subió. Si es una entrega de tortilla equivocada, quítala con la ✕ en <b>Vender → Tortilla</b>.</p>
    <div class="table-wrap"><table class="table compact"><thead><tr><th>Fecha</th><th>Usuario</th><th>Tabla</th><th>Detalle</th><th>Motivo</th></tr></thead>
    <tbody>${list.slice().reverse().map((r) => `<tr><td><small>${dateTime(r.at)}</small></td><td><small>${esc(r.user || '')}</small></td><td>${esc(r.table)}</td><td>${esc(desc(r))}</td><td><small>${r.why === 'data' ? `Dato no válido: ${esc(r.error || '')}` : 'Sin permiso'}</small></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Nada</td></tr>'}</tbody></table></div>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cerrar</button>${isAdmin() ? '<button class="btn" id="rjClear">Limpiar lista</button>' : ''}${list.length ? '<button class="btn primary" id="rjRetry">Volver a intentar</button>' : ''}</div>`, { wide: true });
  $('#rjRetry')?.addEventListener('click', async () => { closeModal(); await sync.retryRejected(); toast(sync.status.rejected ? `${sync.status.rejected} siguen sin aceptarse` : sync.status.error || 'Listo: se subieron', sync.status.rejected || sync.status.error ? 'err' : 'ok'); render(); });
  $('#rjClear')?.addEventListener('click', async () => { await sync.clearRejected(); closeModal(); render(); });
}

// ---------- IMPORTAR PRODUCTOS ----------
const colLetter = (i) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

function downloadTemplate() {
  const rows = [
    ['Nombre', 'Precio de venta', 'Costo', 'SKU', 'Código de barras', 'Existencia', 'Existencia mínima', 'Categoría', 'Unidad'],
    ['Coca Cola 600ml', '20', '14', 'COCA600', '7501055300075', '24', '6', 'Bebidas', 'pz'],
    ['Jitomate', '32', '22', '', '', '15.5', '5', 'Verdulería', 'kg'],
  ];
  download('plantilla-productos.csv', `﻿${rows.map((r) => r.map((v) => `"${v}"`).join(',')).join('\r\n')}`, 'text/csv');
}

function importModal() {
  openModal(`<h2><i class="ic ic-import"></i> Importar productos desde Excel</h2>
    <p>Sube tu archivo <b>.xlsx</b> o <b>.csv</b>. Funciona directo con el Excel que exporta <b>Mercado Pago</b> ("Tus productos") o con cualquier lista que tenga al menos <b>nombre</b> y <b>precio</b>; las columnas se detectan solas y puedes corregirlas.</p>
    <label class="file-drop"><input type="file" id="impFile" accept=".xlsx,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"><span><i class="ic ic-file"></i> Elegir archivo</span></label>
    <p class="muted"><small>¿No tienes un archivo? <a href="#" data-action="import-template">Descarga la plantilla</a>.</small></p>
    <div id="impBody"></div>
    <div class="row gap end"><button class="btn ghost" data-action="close">Cancelar</button></div>`, { wide: true });
  $('#impFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('#impBody').innerHTML = '<p class="center"><span class="spinner"></span> Leyendo archivo…</p>';
    try {
      const sheets = (await imp.readFile(file)).filter((sh) => sh.rows.length);
      if (!sheets.length) throw new Error('El archivo está vacío');
      const det = imp.detect(sheets) || { sheet: 0, header: 0, map: imp.mapHeaders(sheets[0].rows[0]) };
      importMapping(file.name, sheets, det);
    } catch (err) { $('#impBody').innerHTML = `<p class="warn">${esc(err.message)}</p>`; }
  });
}

function importMapping(fileName, sheets, st) {
  const opts = { updateExisting: true, stock: 'new' };
  const draw = () => {
    const rows = sheets[st.sheet].rows;
    const head = rows[st.header] || [];
    const width = Math.max(head.length, ...rows.slice(st.header, st.header + 30).map((r) => r.length));
    const colOpts = (sel) => `<option value="">— No importar —</option>${Array.from({ length: width }, (_, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${colLetter(i)}: ${esc(String(head[i] ?? '').split('\n')[0].slice(0, 40) || '(sin título)')}</option>`).join('')}`;
    const ready = st.map.name !== undefined && st.map.price !== undefined;
    const plan = ready ? imp.buildPlan(rows, st.header, st.map, S.products) : null;
    const withStock = plan ? plan.creates.filter((c) => c.stock !== null).length : 0;
    const changedUpdates = plan ? plan.updates.filter((u) => updatedRecord(u, st.map)).length : 0;
    $('#impBody').innerHTML = `
      <div class="form-grid">
        <label>Hoja<select id="impSheet">${sheets.map((sh, i) => `<option value="${i}" ${i === st.sheet ? 'selected' : ''}>${esc(sh.name)} (${sh.rows.length} filas)</option>`).join('')}</select></label>
        <label>Fila de encabezados<input id="impHeader" type="number" min="1" value="${st.header + 1}"></label>
      </div>
      <details ${ready ? '' : 'open'}><summary><b>Columnas</b> ${ready ? '<small class="muted">(detectadas automáticamente; toca para revisar)</small>' : '<span class="low">Elige al menos Nombre y Precio</span>'}</summary>
        <div class="form-grid">${imp.FIELDS.map(([k, label]) => `<label>${esc(label)}<select class="impCol" data-field="${k}">${colOpts(st.map[k])}</select></label>`).join('')}</div>
      </details>
      ${plan ? `
      <div class="stats">
        <div class="stat"><span>Productos nuevos</span><b>${plan.creates.length}</b></div>
        <div class="stat"><span>Ya existen</span><b>${plan.updates.length}</b><small class="muted">${changedUpdates} con cambios</small></div>
        <div class="stat"><span>Omitidos</span><b>${plan.skipped.length}</b></div>
        <div class="stat"><span>Avisos</span><b>${plan.warnings.length}</b></div>
      </div>
      <div class="form-grid">
        <label class="check span2"><input type="checkbox" id="impUpd" ${opts.updateExisting ? 'checked' : ''}> Actualizar precio, costo y datos de los productos que ya existen (las celdas vacías no borran nada)</label>
        <label class="span2">Existencias<select id="impStock">
          <option value="new" ${opts.stock === 'new' ? 'selected' : ''}>Cargar existencia solo a productos nuevos (${withStock} con existencia)</option>
          <option value="all" ${opts.stock === 'all' ? 'selected' : ''}>Nuevos y existentes: dejar la existencia igual a la del Excel</option>
          <option value="none" ${opts.stock === 'none' ? 'selected' : ''}>No importar existencias</option></select></label>
      </div>
      ${st.map.stock !== undefined ? '<p class="muted"><small>Si la existencia está vacía, el producto queda sin existencia registrada (en Mercado Pago, vacío significa "stock indefinido").</small></p>' : ''}
      <h3>Vista previa</h3>
      <div class="table-wrap"><table class="table compact"><thead><tr><th>Fila</th><th>Nombre</th><th class="r">Precio</th><th class="r">Costo</th><th>Código de barras</th><th class="r">Exist.</th><th>Categoría</th><th></th></tr></thead>
      <tbody>${[...plan.creates.slice(0, 6).map((c) => [c, 'Nuevo']), ...plan.updates.slice(0, 4).map((u) => [u, 'Actualiza'])].map(([c, tag]) => `<tr>
        <td>${c.row}</td><td>${esc(c.name)}</td><td class="r">${c.price === null ? '—' : fmt(c.price)}</td><td class="r">${c.cost === null ? '—' : fmt(c.cost)}</td>
        <td><small>${esc(c.barcode)}</small></td><td class="r">${c.stock ?? '—'} ${c.unit && c.unit !== 'pz' ? esc(c.unit) : ''}</td><td>${esc(c.category)}</td><td><span class="badge ${tag === 'Nuevo' ? 'received' : 'sent'}">${tag}</span></td></tr>`).join('')}</tbody></table></div>
      ${plan.skipped.length ? `<details><summary>${plan.skipped.length} fila(s) omitidas</summary><ul>${plan.skipped.slice(0, 100).map((x) => `<li>Fila ${x.row} "${esc(x.name)}": ${esc(x.reason)}</li>`).join('')}</ul></details>` : ''}
      ${plan.warnings.length ? `<details><summary><i class="ic ic-alert"></i> ${plan.warnings.length} aviso(s)</summary><ul>${plan.warnings.slice(0, 100).map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
      <div class="row gap end"><button class="btn primary big" id="impGo" ${plan.creates.length || changedUpdates || opts.stock === 'all' ? '' : 'disabled'}>Importar ${plan.creates.length} nuevos${opts.updateExisting && changedUpdates ? ` y actualizar ${changedUpdates}` : ''}</button></div>` : ''}`;
    $('#impSheet').addEventListener('change', (e) => {
      st.sheet = Number(e.target.value);
      const det = imp.detect([sheets[st.sheet]]);
      st.header = det ? det.header : 0;
      st.map = det ? det.map : imp.mapHeaders(sheets[st.sheet].rows[0]);
      draw();
    });
    $('#impHeader').addEventListener('change', (e) => { st.header = Math.max(0, Number(e.target.value) - 1); st.map = imp.mapHeaders(sheets[st.sheet].rows[st.header]); draw(); });
    $$('.impCol').forEach((el) => el.addEventListener('change', () => {
      const v = el.value === '' ? undefined : Number(el.value);
      for (const k of Object.keys(st.map)) if (st.map[k] === v) delete st.map[k]; // una columna, un campo
      if (v === undefined) delete st.map[el.dataset.field]; else st.map[el.dataset.field] = v;
      draw();
    }));
    $('#impUpd')?.addEventListener('change', (e) => { opts.updateExisting = e.target.checked; draw(); });
    $('#impStock')?.addEventListener('change', (e) => { opts.stock = e.target.value; draw(); });
    $('#impGo')?.addEventListener('click', () => runImport(plan, st.map, opts, fileName));
  };
  draw();
}

// Devuelve el producto actualizado si el Excel trae algún cambio; si no, null
function updatedRecord(u, map) {
  const e = u.existing;
  const rec = { ...e };
  rec.name = u.name;
  if (u.price !== null) rec.price = r2(u.price);
  if (u.cost !== null) rec.cost = r2(u.cost);
  if (u.sku) rec.sku = u.sku;
  if (u.barcode && !altCodes(e).includes(u.barcode)) rec.barcode = u.barcode; // si coincidió por otro código, el principal no cambia
  if (u.category) rec.category = u.category;
  if (u.unit && map.unit !== undefined) rec.unit = u.unit;
  if (u.min_stock !== null) rec.min_stock = u.min_stock;
  if (u.ext_code) rec.ext_code = u.ext_code;
  const keys = ['name', 'price', 'cost', 'sku', 'barcode', 'category', 'unit', 'min_stock', 'ext_code'];
  return keys.some((k) => String(rec[k] ?? '') !== String(e[k] ?? '')) ? rec : null;
}

async function runImport(plan, map, opts, fileName) {
  const rows = [...plan.creates, ...plan.updates];
  if (!await sensible(rows.map((c) => [opts.stock !== 'none' && c.stock > 300 && `Fila ${c.row}, ${c.name}: existencia de ${c.stock}`, c.price > 1000 && `Fila ${c.row}, ${c.name}: precio de ${fmt(c.price)}`,
    c.cost > 0 && c.price > 0 && c.cost > c.price && `Fila ${c.row}, ${c.name}: cuesta ${fmt(c.cost)} y se vende en ${fmt(c.price)}`]))) return;
  const btn = $('#impGo');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Importando…';
  const note = `Importación ${fileName}`.slice(0, 120);
  const pairs = [];
  let movements = 0;
  for (const c of plan.creates) {
    const p = {
      id: uuid(), name: c.name, price: r2(c.price ?? 0), cost: r2(c.cost ?? 0), sku: c.sku, barcode: c.barcode, ext_code: c.ext_code,
      category: c.category, unit: c.unit || 'pz', min_stock: c.min_stock ?? 0, is_favorite: false, active: true,
    };
    pairs.push(['products', p]);
    if (opts.stock !== 'none' && c.stock) { pairs.push(movement(p.id, c.stock, 'import', null, note)); movements++; }
  }
  let updated = 0;
  for (const u of plan.updates) {
    if (opts.updateExisting) {
      const rec = updatedRecord(u, map);
      if (rec) { pairs.push(['products', rec]); updated++; }
    }
    if (opts.stock === 'all' && u.stock !== null && !noStock(u.existing)) {
      const delta = r2(u.stock - stockOf(u.existing.id));
      if (delta) { pairs.push(movement(u.existing.id, delta, 'import', null, note)); movements++; }
    }
  }
  try {
    // En bloques para no congelar dispositivos lentos
    const all = withHistory(pairs, { source: 'import', note });
    for (let i = 0; i < all.length; i += 1000) await db.saveMany(all.slice(i, i + 1000));
    sync.schedule();
    closeModal();
    await refresh();
    toast(`Listo: ${plan.creates.length} productos nuevos, ${updated} actualizados, ${movements} existencias cargadas`, 'ok');
  } catch (e) {
    toast(`Error al importar: ${e.message}`, 'err');
    btn.disabled = false;
    btn.textContent = 'Reintentar';
  }
}

// ---------- acciones ----------
const actions = {
  'close': closeModal,
  'close-x': closeModalX,
  'add-to-cart': (el) => { const p = product(el.dataset.id); if (p) { addToCart(p); render(); } },
  'cart-inc': (el) => { S.cart[el.dataset.idx].qty += 1; render(); },
  'cart-del': (el) => { S.cart.splice(el.dataset.idx, 1); render(); },
  'perishables': () => perishablesModal(),
  'price-notices': () => noticesModal(),
  'tortilla': () => tortillaModal(),
  'quick-count': () => quickCountModal(),
  'unused-products': () => (isAdmin() ? unusedModal() : toast('Solo el administrador puede hacer esto', 'err')),
  'day-go': () => { closeModal(); S.view = 'day'; render(); window.scrollTo(0, 0); },
  'shortcuts': () => shortcutsModal(),
  'debts': () => debtsModal(),
  'debt-new': () => debtEntryModal(),
  'acct-open': (el) => accountModal(el.dataset.id, el.dataset.from),
  'customers-go': () => { closeModal(); S.view = 'customers'; render(); window.scrollTo(0, 0); },
  'debt-entry': (el) => debtEntryModal({ id: el.dataset.id, kind: el.dataset.kind, type: el.dataset.type }),
  'debt-void': (el) => voidDebtMove(el.dataset.id),
  'debt-print': (el) => { const c = customer(el.dataset.id); if (c) printHtml(accountStatementHtml(c)); },
  'customer-new': () => { S.acctFrom = 'view'; customerModal(null); },
  'customer-edit': (el) => { if (el.dataset.from === 'table') S.acctFrom = 'view'; customerModal(customer(el.dataset.id), { fromTable: el.dataset.from === 'table' }); },
  'bulk-add': (el) => { const p = product(el.dataset.id); if (!p) return; if (isBulk(p)) bulkModal(p); else { closeModal(); addToCart(p); render(); toast(`${p.name} agregado`, 'ok'); } },
  'bulk-new': guard('products_edit', () => productModal(null, { preset: { unit: 'kg' }, onSaved: () => perishablesModal() })),
  'fx-edit': () => fxModal(),
  'categories': () => categoriesModal(),
  'counter-pick': () => counterModal(),
  'fav-order': () => favOrderModal(),
  'scale-test': async () => {
    const box = $('#scRead');
    const prev = S.settings.scale;
    S.settings.scale = readScaleForm(); // se prueba con lo que está en pantalla
    try {
      await scaleConnect(true);
      scaleTestStop?.();
      scaleTestStop = scaleWatch((w, raw) => { const b = $('#scRead'); if (!b) { scaleTestStop?.(); return; } b.textContent = kgFmt(w); $('#scRaw').textContent = raw ? `Recibido: ${String(raw).trim().slice(0, 40)}` : ''; });
      box.textContent = 'Esperando lectura…';
    } catch (e) { if (e.name !== 'NotFoundError') toast(e.message, 'err'); }
    finally { S.settings.scale = prev; }
  },
  'scale-save': guard('settings', async () => { await saveSettings({ scale: readScaleForm() }); toast('Báscula guardada', 'ok'); }),
  'cart-dec': (el) => { const i = S.cart[el.dataset.idx]; i.qty -= 1; if (i.qty <= 0) S.cart.splice(el.dataset.idx, 1); render(); },
  'cart-clear': () => {
    // Sin confirmación; por si fue un error, el aviso permite deshacer unos segundos
    const prev = S.cart;
    S.cart = [];
    render();
    toast('Venta vaciada', '', { label: 'Deshacer', run: () => { if (!S.cart.length) { S.cart = prev; render(); } } });
  },
  'go-cart': () => $('.cart').scrollIntoView({ behavior: 'smooth' }),
  'checkout': checkoutModal,
  'quick-item': guard('free_amount', quickItemModal),
  'scan-camera': () => scanCamera(async (code) => {
    const p = S.products.find((x) => x.barcode === code) || S.products.find((x) => hasCode(x, code));
    if (p) { addToCart(p); render(); toast(`${p.name} agregado`, 'ok'); }
    else if (await ask(`El código ${code} no existe. ¿Crear producto?`)) productModal(null, { preset: { barcode: code } });
  }),
  'print-ticket': (el) => { const s = S.sales.find((x) => x.id === el.dataset.id); if (s) printTicket(s); },
  'product-card': (el) => productCard(product(el.dataset.id)),
  'product-new': guard('products_edit', () => productModal(null)),
  'product-edit': guard('products_edit', (el) => productModal(product(el.dataset.id))),
  'stock-adjust': guard('stock_adjust', (el) => stockAdjustModal(product(el.dataset.id))),
  'toggle-fav': guard('products_edit', async (el) => { const p = product(el.dataset.id); await saveMany([['products', { ...p, is_favorite: !p.is_favorite }]]); }),
  'import-products': guard('import_products', () => importModal()),
  'import-template': downloadTemplate,
  'po-new': guard('purchases', () => poModal(null)),
  'exp-new': guard('purchases', () => expenseModal(null)),
  'exp-open': guard('purchases', (el) => { const e = S.expenses.find((x) => x.id === el.dataset.id); if (e) expenseModal(e); }),
  'purchases-go': () => { S.view = 'purchases'; render(); window.scrollTo(0, 0); },
  'po-open': guard('purchases', (el) => poModal(S.pos.find((o) => o.id === el.dataset.id))),
  'po-suggest': guard('purchases', () => suggestModal()),
  'po-nosup': guard('purchases', () => noSupplierModal()),
  'suppliers': guard('purchases', suppliersModal),
  'ticket-ai': guard('ai_tickets', ticketAIModal),
  'sale-open': (el) => saleModal(S.sales.find((x) => x.id === el.dataset.id)),
  'sale-return': (el) => returnModal(S.sales.find((x) => x.id === el.dataset.id)),
  'sales-more': () => { S.salesLimit += 100; render(); },
  'sales-go': () => { S.view = 'sales'; render(); },
  'cash-go': () => { S.view = 'cash'; render(); },
  'cash-open': () => openCashModal(),
  // Productos: escanear filtra la lista a ese producto (sin otros filtros que lo puedan esconder)
  'prod-scan': () => scanCamera(async (code) => {
    const p = productByScan(code);
    if (p) { S.prodSearch = hasCode(p, code.trim()) ? code.trim() : (p.sku || code.trim()); S.prodCat = ''; S.prodStock = 'all'; render(); return toast(p.name, 'ok'); }
    if (can('products_edit') && await ask(`El código ${code} no existe. ¿Crear producto?`)) productModal(null, { preset: { barcode: code } });
    else if (!can('products_edit')) toast(`No hay ningún producto con el código ${code}`, 'err');
  }),
  'prod-filters-clear': () => { S.prodSearch = ''; S.prodCat = ''; S.prodStock = 'all'; S.prodCost = 'all'; S.prodLimit = 0; render(); },
  'prod-more': () => { S.prodLimit = (S.prodLimit || PROD_PAGE) + PROD_PAGE; updateProductList(); },
  'bulk-images': guard('products_edit', () => bulkImagesModal()),
  'cash-in': guard('cash_moves', () => cashMoveModal('in')),
  'cash-out': guard('cash_moves', () => cashMoveModal('out')),
  'cash-x': guard('cash_cut', () => S.session && printHtml(corteHtml(S.session, sessionSummary(S.session), { partial: true }))),
  'cash-close': guard('cash_cut', () => closeCashModal()),
  'cash-close-other': guard('cash_cut', (el) => closeCashModal(S.cashSessions.find((x) => x.id === el.dataset.id))),
  'cash-view': (el) => cashViewModal(S.cashSessions.find((x) => x.id === el.dataset.id)),
  'export-sales': exportSalesCSV,
  'save-settings': guard('settings', async () => { await saveSettings({ business_name: $('#setName').value.trim() || DEFAULT_NAME, ticket_footer: $('#setFooter').value }); toast('Guardado', 'ok'); render(); }),
  'save-supabase': async () => { if (!isAdmin()) return; await sync.setConfig($('#sbUrl').value, $('#sbKey').value); toast('Conexión guardada', 'ok'); render(); },
  'login': async () => { try { await sync.login($('#lgEmail').value.trim(), $('#lgPass').value); toast('Sesión iniciada', 'ok'); render(); } catch (e) { toast(e.message, 'err'); } },
  'signup': async () => {
    try { const r = await sync.signUp($('#lgEmail').value.trim(), $('#lgPass').value); toast(r.confirmed ? 'Cuenta creada' : 'Revisa tu correo para confirmar la cuenta y luego inicia sesión', 'ok'); render(); }
    catch (e) { toast(e.message, 'err'); }
  },
  'logout': async () => {
    if (!await ask('¿Cerrar la sesión de este usuario? Los datos se conservan y otro usuario podrá entrar.')) return;
    S.previewAs = null;
    await pushDetach(); // este dispositivo deja de recibir avisos a nombre de este usuario
    try { await sync.logout(); S.cart = []; closeModal(); render(); } catch (e) { toast(e.message, 'err'); pushRefresh(); }
  },
  'user-menu': userMenu,
  'password': () => passwordModal(),
  'preview-as': (el) => {
    if (realMe()?.role !== 'admin') return;
    S.previewAs = el.dataset.id;
    S.cart = [];
    closeModal();
    if (!VIEW_ALLOWED[S.view]()) S.view = 'sell';
    render();
    window.scrollTo(0, 0);
    toast(`Viendo la app como ${previewStaff()?.name || 'cajero'}`, 'ok');
  },
  'preview-exit': () => { S.previewAs = null; S.cart = []; closeModal(); render(); toast('De vuelta como administrador', 'ok'); },
  'go-view': (el) => goView(el.dataset.view),
  'sched-week': (el) => { const d = Number(el.dataset.d); S.schedWeek = d ? schAdd(S.schedWeek || schMonday(), d) : schMonday(); render(); },
  'shift-edit': (el) => shiftModal(el.dataset.id || '', el.dataset.day),
  'make-new': guard('stock_adjust', () => makeModal()),
  'make-again': guard('stock_adjust', (el) => makeModal(makeRecipes().find((x) => x.key === el.dataset.key))),
  'make-undo': guard('stock_adjust', (el) => undoMake(el.dataset.id)),
  'shift-hours': (el) => shiftHoursModal(el.dataset.id),
  'shift-close': (el) => closeShiftOpen(el.dataset.key, el.dataset.name),
  'shift-color': (el) => shiftColorModal(el.dataset.key, el.dataset.name),
  'missing-list': () => missingModal(),
  'negatives': () => negativesModal(),
  'rep-tab': (el) => { S.repTab = el.dataset.tab; render(); },
  'rep-untracked': () => { S.view = 'products'; S.prodSearch = ''; S.prodCat = ''; S.prodStock = 'untracked'; S.prodCost = 'all'; S.prodLimit = 0; render(); window.scrollTo(0, 0); },
  'cost-fix': (el) => { S.view = 'products'; S.prodSearch = ''; S.prodCat = ''; S.prodStock = 'all'; S.prodCost = el.dataset.f; S.prodLimit = 0; render(); window.scrollTo(0, 0); },
  'export-spend': guard('purchases', () => exportSpendCSV()),
  'export-margin': guard('reports', guard('see_costs', () => exportMarginCSV())),
  'mg-cat': (el) => { S.mg = { ...S.mg, cat: el.dataset.cat, q: '', limit: 100 }; render(); $('#mgProducts')?.scrollIntoView({ block: 'start' }); },
  'mg-loss': () => { S.mg = { ...S.mg, cat: null, q: '', sort: 'low', scope: 'sold', limit: 100 }; render(); $('#mgProducts')?.scrollIntoView({ block: 'start' }); },
  'mg-more': () => { S.mg.limit += 200; updateMarginList(); },
  'mg-product': (el) => { const p = product(el.dataset.id); if (p) productCard(p); },
  'calculator': () => calculatorModal(),
  'sched-copy': () => copyPrevWeek(),
  'visit-new': guard('purchases', (el) => visitModal({ day: el.dataset.day })),
  'visit-open': guard('purchases', (el) => visitModal({ day: el.dataset.day, supId: el.dataset.sup })),
  'visit-orders': guard('purchases', () => supplierOrdersModal()),
  'go-settings': () => { S.view = 'settings'; closeModal(); render(); window.scrollTo(0, 0); },
  'app-install': async () => { if (!installPrompt) return; installPrompt.prompt(); await installPrompt.userChoice.catch(() => {}); installPrompt = null; render(); },
  'push-on': () => pushEnable(),
  'push-off': () => pushDisable(),
  'push-test': async () => { try { const r = await sync.callFunction('push-notify', { test: true, channel: 'push' }); toast(r.sent ? 'Prueba enviada: debe llegar en unos segundos' : 'No hay dispositivos activos para tu usuario', r.sent ? 'ok' : 'err'); } catch (e) { toast(e.message, 'err'); } },
  'staff-new': () => staffModal(null),
  'staff-edit': (el) => staffModal(S.staff.find((x) => x.id === el.dataset.id)),
  'show-rejected': showRejected,
  'sync-now': async () => {
    if (!sync.status.loggedIn) { S.view = 'settings'; render(); return; }
    await sync.syncNow();
    if (sync.status.failSince) toast(`No se pudo sincronizar: ${sync.status.online ? sync.status.error : 'sin internet'}. Se sigue intentando.`, 'err');
  },
  'mp-terminals': guard('settings', loadTerminals),
  'mp-unlink': guard('settings', unlinkTerminal),
  'backup': guard('settings', async () => download(`respaldo-pos-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await db.exportAll()), 'application/json')),
};

// Después de una búsqueda, cualquier acción de la pantalla (agregar, editar, ajustar, abrir una ventana…) vacía la
// búsqueda de Vender o de Productos. Devuelve true si había algo escrito.
// Búsquedas que, mientras tienen el cursor, solo actualizan su lista al llegar datos de la nube
const SEARCH_LISTS = { sellSearch: () => updateSellResults(), prodSearch: () => updateProductList(), cuSearch: () => updateCustomerList(), mgSearch: () => updateMarginList() };
const KEEP_SEARCH = new Set(['prod-more', 'missing-list', 'negatives', 'calculator']); // acciones que no vacían la búsqueda
function clearSearchAfterAction() {
  if (S.view === 'sell' && S.search) { S.search = ''; S.resIdx = -1; const i = $('#sellSearch'); if (i) i.value = ''; return true; }
  if (S.view === 'products' && S.prodSearch) { S.prodSearch = ''; const i = $('#prodSearch'); if (i) i.value = ''; return true; }
  return false;
}
document.addEventListener('click', (e) => {
  const nav = e.target.closest('#nav button');
  if (nav) { if (nav.id === 'navMore') navMoreMenu(); else goView(nav.dataset.view); return; }
  const el = e.target.closest('[data-action]');
  if (el && !el.disabled && actions[el.dataset.action]) {
    e.preventDefault();
    // Las acciones dentro de una ventana no cuentan; las de la pantalla sí
    const cleared = !el.closest('#modal') && !KEEP_SEARCH.has(el.dataset.action) && clearSearchAfterAction();
    actions[el.dataset.action](el, e);
    if (cleared) render(); // la lista de atrás se actualiza (no toca la ventana que se haya abierto)
    return;
  }
  if (e.target.id === 'modal') nudgeModalX();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#modal').classList.contains('hidden')) return;
  if (modalIsDirty()) nudgeModalX(); else closeModal();
});

// ---------- atajos de teclado (Vender, en computadora) ----------
// Ctrl + letra (Cmd en Mac). Se evitan las que el navegador no deja cambiar (Ctrl+N, T, W) y las de
// editar texto (Ctrl+A, C, V, X, Z), para que sigan funcionando en las casillas.
const SHORTCUTS = [
  ['Vender', [
    ['Ctrl+K', 'Ir a la búsqueda / escanear'],
    ['↑ ↓ y Enter', 'Elegir entre los resultados y agregarlo'],
    ['3*código + Enter', 'Agregar 3 piezas de un producto'],
    ['Ctrl+1 … Ctrl+9, Ctrl+0', 'Agregar el favorito 1 al 10 (de izquierda a derecha)'],
    ['Ctrl+L', 'Cobrar monto libre'],
    ['Ctrl+G', 'Perecederos (granel)'],
    ['Ctrl+I', 'Tortilla: anotar lo recibido o pagarla'],
    ['Ctrl+Y', 'Conteo rápido (Enter pasa al siguiente producto)'],
    ['Ctrl+D', 'Deudas y envases'],
    ['↑ ↓', 'Con la búsqueda vacía: elegir un renglón de la venta'],
    ['+ / −', 'Sumar o restar una pieza al renglón elegido'],
    ['Enter', 'Con la búsqueda vacía: cambiar la cantidad del renglón elegido'],
    ['Supr', 'Quitar el renglón elegido'],
    ['Ctrl+Supr', 'Vaciar la venta'],
    ['Ctrl+Enter', 'Cobrar'],
    ['Esc', 'Borrar la búsqueda o cerrar la ventana abierta'],
  ]],
  ['Cobrar', [
    ['Ctrl+E', 'Efectivo (escribe lo recibido y Enter)'],
    ['Ctrl+M', 'Tarjeta Mercado Pago Point'],
    ['Ctrl+O', 'Tarjeta en otra terminal'],
    ['Ctrl+B', 'Transferencia bancaria'],
    ['Ctrl+F', 'A cuenta (fiado): busca al cliente, Enter lo elige'],
    ['Ctrl+D', 'Dividir el pago (p. ej. efectivo + tarjeta)'],
    ['Enter', 'Confirmar la venta'],
  ]],
  ['Venta registrada', [
    ['Ctrl+P', 'Imprimir el ticket'],
    ['Enter', 'Nueva venta'],
  ]],
  ['Otras ventanas', [
    ['Enter', 'Aceptar (granel, monto libre, abrir caja, deudas)'],
    ['Tab', 'Pasar al siguiente botón o casilla'],
    ['Ctrl+/', 'Ver esta lista'],
  ]],
];
function shortcutsModal() {
  openModal(`<h2><i class="ic ic-keyboard"></i> Atajos de teclado</h2>
    ${SHORTCUTS.map(([t, rows]) => `<h3>${t}</h3><table class="table compact">${rows.map(([k, d]) => `<tr><td class="nowrap" style="width:170px"><kbd>${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('')}</table>`).join('')}
    <p class="muted"><small>Funcionan en la pantalla Vender, en computadora con teclado. En Mac usa Cmd en lugar de Ctrl.</small></p>
    <div class="row end"><button class="btn primary" data-action="close">Entendido ${sc('Enter')}</button></div>`);
  $('#modal .btn.primary').focus();
}
const PAY_KEYS = { e: 'cash', m: 'mp_point', o: 'card_other', b: 'transfer', f: 'credit', d: 'split' };
const typing = (el) => el?.matches?.('input, textarea, select') && el.id !== 'sellSearch';
document.addEventListener('keydown', (e) => {
  if (!['local', 'ok'].includes(accessMode()) || e.altKey) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const modal = $('#modal');
  const modalOpen = !modal.classList.contains('hidden');
  if (!modalOpen && S.view !== 'sell') return;
  if (modalOpen) {
    // Ventana de cobro: Ctrl + letra elige el método
    if (ctrl && $('.pay-methods', modal) && PAY_KEYS[k]) {
      e.preventDefault();
      $(`.pay[data-method="${PAY_KEYS[k]}"]`, modal)?.click();
      return;
    }
    // Venta registrada: Ctrl+P imprime
    if (ctrl && k === 'p' && $('#ticketDone', modal)) { e.preventDefault(); $('[data-action="print-ticket"]', modal).click(); return; }
    // Enter en una casilla acepta la ventana (botón marcado con data-enter)
    if (e.key === 'Enter' && !ctrl && e.target.matches?.('input:not([type=checkbox])') && !e.defaultPrevented) {
      const ok = $('[data-enter]', modal);
      if (ok && !ok.disabled) { e.preventDefault(); ok.click(); }
    }
    return;
  }
  if (ctrl && !e.shiftKey && /^(Digit|Numpad)[0-9]$/.test(e.code || '')) {
    e.preventDefault();
    const d = Number(e.code.slice(-1));
    const cleared = clearSearchAfterAction();
    addFavoriteAt(d === 0 ? 9 : d - 1);
    if (cleared) render();
    return;
  }
  if (ctrl) {
    const go = {
      k: () => { const s = $('#sellSearch'); s?.focus(); s?.select(); },
      l: () => (can('free_amount') ? quickItemModal() : toast('No tienes permiso para cobrar monto libre', 'err')),
      g: () => perishablesModal(),
      i: () => tortillaModal(),
      y: () => quickCountModal(),
      d: () => debtsModal(),
      '/': () => shortcutsModal(),
      Enter: () => (S.cart.length ? checkoutModal() : toast('Agrega productos para cobrar')),
      Delete: () => { if (S.cart.length) actions['cart-clear'](); },
    }[k];
    if (go) {
      e.preventDefault();
      // Los atajos que hacen algo (no Ctrl+K ni la lista de atajos) también vacían la búsqueda
      const cleared = !['k', '/'].includes(k) && clearSearchAfterAction();
      go();
      if (cleared) render();
    }
    return;
  }
  if (typing(document.activeElement)) return;
  const search = $('#sellSearch');
  const onButton = document.activeElement?.matches?.('button, a, [tabindex]') && document.activeElement !== document.body;
  if (search && document.activeElement !== search && !onButton && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
    search.focus();
    search.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: false, cancelable: true }));
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && search?.value) { e.preventDefault(); S.search = ''; S.resIdx = -1; render(); $('#sellSearch')?.focus(); return; }
  if (search?.value || !S.cart.length) return;
  const idx = cartSelIdx();
  const item = S.cart[idx];
  if (e.key === '+' || e.key === '-') {
    e.preventDefault();
    if (item.unit === 'kg') return toast('Los productos por kilo se capturan por peso: Enter para cambiar los kilos', 'err');
    item.qty += e.key === '+' ? 1 : -1;
    if (item.qty <= 0) { S.cart.splice(idx, 1); S.cartSel = -1; }
    render();
  } else if (e.key === 'Delete') {
    e.preventDefault();
    S.cart.splice(idx, 1);
    S.cartSel = -1;
    render();
    toast(`Se quitó ${item.name}`, '', { label: 'Deshacer', run: () => { S.cart.splice(idx, 0, item); render(); } });
  }
});

// ---------- instalar la app y notificaciones push ----------
let installPrompt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; if (S.view === 'settings') render(); });
addEventListener('appinstalled', () => { installPrompt = null; toast('App instalada. Ya puedes abrirla desde tu pantalla de inicio.', 'ok'); });
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!VAPID_PUBLIC_KEY;
const canNotify = () => sync.status.loggedIn && can('reports');
const PUSH_EVENTS = [['cash_cut', 'Cada corte de caja'], ['purchase_received', 'Cada vez que se recibe mercancía'], ['purchase_pending', 'Productos de un ticket que quedaron pendientes de alta (solo administradores)'], ['low_margin', 'Productos comprados con margen menor a 35% (solo administradores)'], ['purchase_edited', 'Cambios a una compra ya recibida (solo administradores)'], ['cash_move', 'Cada apertura, ingreso o egreso de efectivo de la caja (solo administradores)'], ['no_sales', 'Hora y media sin ventas, de 7 a. m. a 12 a. m. (solo administradores)'], ['shift_changed', 'Un cajero cambió las horas de un turno (solo administradores)']];
const pushEvents = async () => ({ cash_cut: true, purchase_received: true, purchase_pending: true, low_margin: true, purchase_edited: true, cash_move: true, no_sales: true, shift_changed: true, ...((await db.getMeta('pushEvents')) || {}) });
async function pushSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
function b64ToU8(b64) {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
async function pushRegister(sub) {
  const j = sub.toJSON();
  await sync.rpc('pos_push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_device_id: S.device.id, p_events: await pushEvents(), p_user_agent: navigator.userAgent.slice(0, 200) });
}
async function pushEnable() {
  if (!pushSupported()) return toast('Este navegador no permite notificaciones', 'err');
  if (isIOS() && !isStandalone()) return toast('En iPhone primero instala la app (Safari → Compartir → Agregar a inicio) y ábrela desde el ícono', 'err');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { render(); return toast('No se dio permiso. Actívalo en los ajustes de notificaciones del celular o del navegador.', 'err'); }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(VAPID_PUBLIC_KEY) });
    await pushRegister(sub);
    toast('Notificaciones activadas', 'ok');
    sync.callFunction('push-notify', { test: true, channel: 'push' }).catch(() => {});
  } catch (e) { toast(`No se pudieron activar: ${e.message}`, 'err'); }
  render();
}
async function pushDisable() {
  const sub = await pushSub();
  if (sub) {
    try { await sync.rpc('pos_push_unsubscribe', { p_endpoint: sub.endpoint }); } catch { /* sin conexión: el servidor la borra cuando falle el envío */ }
    await sub.unsubscribe();
  }
  toast('Notificaciones desactivadas en este dispositivo');
  render();
}
// La suscripción de este dispositivo queda a nombre de quien tiene la sesión (al cambiar de usuario se reasigna;
// el servidor solo avisa a administradores y a quien puede ver reportes)
let pushUser = '';
async function pushRefresh() {
  try {
    if (!sync.status.loggedIn || accessMode() !== 'ok' || previewStaff() || pushUser === sync.userId()) return;
    const sub = await pushSub();
    if (!sub || !navigator.onLine) return;
    await pushRegister(sub);
    pushUser = sync.userId();
  } catch { /* se reintenta en la siguiente sincronización */ }
}
async function pushDetach() {
  try { const sub = await pushSub(); if (sub) await sync.rpc('pos_push_unsubscribe', { p_endpoint: sub.endpoint }); } catch { /* sin conexión */ }
  pushUser = '';
}

function viewAppSection() {
  const ios = isIOS();
  const install = isStandalone() ? '<p><i class="ic ic-check"></i> Estás usando la app instalada.</p>'
    : installPrompt ? '<p class="muted">Instálala para abrirla desde un ícono, a pantalla completa y sin la barra del navegador.</p><button class="btn primary" data-action="app-install">Instalar app en este dispositivo</button>'
      : ios ? '<p>En iPhone/iPad: abre esta página en <b>Safari</b> → botón <b>Compartir</b> (cuadro con flecha) → <b>Agregar a inicio</b>. Luego ábrela desde el ícono.</p>'
        : '<p>En el menú del navegador (⋮) elige <b>Instalar app</b> o <b>Agregar a la pantalla principal</b>. Luego ábrela desde el ícono.</p>';
  return `<section class="card"><h3>App en este dispositivo</h3>${install}
    ${canNotify() ? '<h3>Notificaciones</h3><div id="pushBody"><span class="spinner"></span></div><h3>Telegram</h3><div id="tgBody"><span class="spinner"></span></div>' : ''}
    ${canTicketsBot() ? '<h3>Bot de tickets de compra</h3><div id="tkBotBody"><span class="spinner"></span></div>' : ''}</section>`;
}
async function fillPush() {
  const box = $('#pushBody');
  if (!box) return;
  if (!pushSupported()) { box.innerHTML = '<p class="muted">Este navegador no permite notificaciones. Usa Chrome en Android o la app instalada en iPhone (iOS 16.4 o más nuevo).</p>'; return; }
  if (isIOS() && !isStandalone()) { box.innerHTML = '<p class="muted">En iPhone las notificaciones solo funcionan con la app instalada: primero agrégala a inicio (ver arriba) y ábrela desde el ícono.</p>'; return; }
  if (Notification.permission === 'denied') { box.innerHTML = '<p class="low">Las notificaciones están bloqueadas para esta app. Actívalas en los ajustes del celular (Aplicaciones → Abarrotes Aracely / Chrome → Notificaciones) y vuelve aquí.</p>'; return; }
  const sub = await pushSub();
  const ev = await pushEvents();
  box.innerHTML = sub && Notification.permission === 'granted'
    ? `<p><i class="ic ic-check"></i> <b>Activadas</b> en este dispositivo. Avisar de:</p>
      ${PUSH_EVENTS.map(([k, l]) => `<label class="check"><input type="checkbox" class="pushEv" data-k="${k}" ${ev[k] !== false ? 'checked' : ''}> ${l}</label>`).join('')}
      <div class="row gap wrap"><button class="btn" data-action="push-test">Enviar prueba</button><button class="btn ghost" data-action="push-off">Desactivar</button></div>`
    : `<p class="muted">Recibe un aviso en este dispositivo con cada <b>corte de caja</b> (ventas, esperado, contado, faltante o sobrante) y cada vez que se <b>recibe mercancía</b>, aunque la app esté cerrada.</p>
      <button class="btn primary" data-action="push-on">Activar notificaciones</button>`;
  $$('.pushEv', box).forEach((el) => el.addEventListener('change', async () => {
    const cur = await pushEvents();
    cur[el.dataset.k] = el.checked;
    await db.setMeta('pushEvents', cur);
    try { await pushRegister(await pushSub()); toast('Guardado', 'ok'); } catch (e) { toast(`No se pudo guardar: ${e.message}`, 'err'); }
  }));
}

// ---------- Telegram: bot de avisos y bot de tickets de compra ----------
// Son dos bots del negocio (sus claves viven solo en Supabase):
// - Avisos ("Abarrotes Aracely"): las notificaciones del administrador y de quien ve reportes.
// - Tickets: quien maneja compras le manda fotos de tickets y llegan a Compras → Tickets recibidos.
// Cada persona vincula su chat con un enlace al bot que lleva un código de un solo uso; al tocar "Iniciar" en
// Telegram, el servidor (webhook telegram-bot) guarda su chat y la app lo detecta en unos segundos.
const canTicketsBot = () => sync.status.loggedIn && (can('purchases') || can('ai_tickets'));
const TG_BOTS = {
  avisos: { box: 'tgBody', label: 'Telegram', linked: (c) => c?.linked, name: (c) => c?.chat_name, clear: 'pos_telegram_clear',
    intro: 'Recibe los mismos avisos en <b>tu Telegram</b> (gratis). Necesitas la app de Telegram en tu celular o computadora.' },
  tickets: { box: 'tkBotBody', label: 'el bot de tickets', linked: (c) => c?.tickets_linked, name: (c) => c?.tickets_chat_name, clear: 'pos_telegram_tickets_clear',
    intro: 'Manda <b>fotos de tickets de compra</b> a un bot de Telegram y aparecen en <b>Compras → Tickets recibidos</b> para analizarlas con IA. Es un bot aparte del de avisos.' },
};
const tgWait = {};
const fillTelegram = () => { fillTgBot('avisos'); if (canTicketsBot()) fillTgBot('tickets'); };
async function fillTgBot(kind) {
  const B = TG_BOTS[kind];
  const box = $(`#${B.box}`);
  clearInterval(tgWait[kind]);
  if (!box) return;
  const again = () => fillTgBot(kind);
  if (!sync.status.loggedIn) { box.innerHTML = '<p class="muted">Inicia sesión para configurar Telegram.</p>'; return; }
  if (!navigator.onLine) { box.innerHTML = '<p class="muted">Necesitas internet para configurar Telegram.</p>'; return; }
  let cur = null;
  try { cur = await sync.rpc('pos_telegram_get'); } catch (e) { box.innerHTML = `<p class="warn">No se pudo leer la configuración: ${esc(e.message)}</p>`; return; }
  if (!box.isConnected) return; // la pantalla se volvió a dibujar mientras se consultaba: esa otra carga se encarga
  const id = (s) => `${kind}-${s}`;
  if (!B.linked(cur)) {
    box.innerHTML = `<p class="muted">${B.intro}</p>
      <div class="row gap wrap"><button class="btn primary" id="${id('link')}">Activar ${kind === 'tickets' ? 'bot de tickets' : 'Telegram'}</button></div>`;
    $(`#${id('link')}`).addEventListener('click', async () => {
      const b = $(`#${id('link')}`); const txt = b.textContent; b.disabled = true; b.textContent = 'Preparando…';
      let r;
      try { blockInPreview(); r = await sync.callFunction('push-notify', { telegram: 'link', bot: kind }); if (!box.isConnected) return; } catch (e) {
        b.disabled = false; b.textContent = txt;
        if (!(e instanceof PreviewBlocked)) toast(`No se pudo: ${e.message}`, 'err');
        return;
      }
      // En la computadora: QR para escanear con el celular, o Telegram Web (sin Telegram Desktop, t.me no abre nada)
      const startCode = new URL(r.url).searchParams.get('start') || '';
      const webUrl = r.bot ? `https://web.telegram.org/k/#?tgaddr=${encodeURIComponent(`tg://resolve?domain=${r.bot}&start=${startCode}`)}` : '';
      let qrSvg = '';
      if (isDesktop()) { try { const q = qrcode(0, 'M'); q.addData(r.url); q.make(); qrSvg = q.createSvgTag({ cellSize: 5, margin: 2 }); } catch { /* sin QR */ } }
      box.innerHTML = `${qrSvg ? `<div class="tg-qr"><div class="tg-qr-img">${qrSvg}</div><div><b>Escanéalo con la cámara de tu celular</b><br><small class="muted">Se abre Telegram en el teléfono; ahí toca <b>Iniciar</b>.</small></div></div><p class="muted"><small>O desde esta computadora:</small></p>` : ''}
        <ol class="tg-steps"><li>Abre ${kind === 'tickets' ? 'el bot de tickets' : 'el bot del negocio'}${r.bot ? ` (<b>@${esc(r.bot)}</b>)` : ''}:
            <span class="row gap wrap tg-open"><a class="btn sm primary" href="${esc(r.url)}" target="_blank" rel="noopener">Abrir Telegram</a>${isDesktop() && webUrl ? `<a class="btn sm" href="${esc(webUrl)}" target="_blank" rel="noopener">Abrir en Telegram Web</a>` : ''}<button type="button" class="btn sm ghost" id="${id('copy')}">Copiar enlace</button></span></li>
          <li>En Telegram toca <b>Iniciar</b> (o <b>Start</b>).</li>
          <li>Regresa aquí: se activa solo en unos segundos.</li></ol>
        <p class="muted" id="${id('state')}"><span class="spinner"></span> Esperando a que toques Iniciar…</p>
        <div class="row gap wrap"><button class="btn" id="${id('check')}">Ya lo toqué</button><button class="btn ghost" id="${id('cancel')}">Cancelar</button></div>`;
      let tries = 0;
      const check = async () => {
        tries++;
        try {
          const c = await sync.callFunction('push-notify', { telegram: 'check', bot: kind });
          if (c.linked) { clearInterval(tgWait[kind]); toast(kind === 'tickets' ? 'Bot de tickets activado ✓' : 'Telegram activado ✓', 'ok'); again(); return true; }
        } catch (e) { const st = $(`#${id('state')}`); if (st) st.textContent = `No se pudo revisar: ${e.message}`; }
        if (tries >= 40) { clearInterval(tgWait[kind]); const st = $(`#${id('state')}`); if (st) st.textContent = 'No llegó la confirmación. Abre el bot, toca Iniciar y luego "Ya lo toqué".'; }
        return false;
      };
      tgWait[kind] = setInterval(() => { if (!$(`#${B.box}`)) clearInterval(tgWait[kind]); else check(); }, 4000);
      $(`#${id('check')}`).addEventListener('click', async () => { if (!(await check())) toast('Todavía no llega: en Telegram toca Iniciar en el bot', 'err'); });
      $(`#${id('cancel')}`).addEventListener('click', again);
      $(`#${id('copy')}`).addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(r.url); toast('Enlace copiado: pégalo en Telegram o ábrelo en el celular', 'ok'); } catch { showCopy('Copia este enlace y ábrelo en Telegram:', r.url); }
      });
    });
    return;
  }
  const who = B.name(cur) ? ` para <b>${esc(B.name(cur))}</b>` : '';
  if (kind === 'tickets') {
    box.innerHTML = `<p><i class="ic ic-check"></i> <b>Activado</b>${who}. Mándale fotos de tickets al bot y aparecerán en <b>Compras → Tickets recibidos</b>.</p>
      <div class="row gap wrap"><button class="btn ghost" id="${id('off')}">Desactivar</button></div>`;
  } else {
    const ev = { cash_cut: true, purchase_received: true, purchase_pending: true, low_margin: true, purchase_edited: true, cash_move: true, no_sales: true, shift_changed: true, ...(cur.events || {}) };
    box.innerHTML = `<p><i class="ic ic-check"></i> <b>Activado</b>${who}. Avisar de:</p>
      ${PUSH_EVENTS.map(([k, l]) => (k === 'cash_move' && isAdmin() ? `<label class="check"><input type="checkbox" class="tgEv" data-k="${k}" checked disabled> ${l} <small class="muted">· al administrador siempre le llegan por Telegram</small></label>`
        : `<label class="check"><input type="checkbox" class="tgEv" data-k="${k}" ${ev[k] !== false ? 'checked' : ''}> ${l}</label>`)).join('')}
      <div class="row gap wrap"><button class="btn" id="${id('test')}">Enviar prueba</button><button class="btn ghost" id="${id('off')}">Desactivar</button></div>`;
    $$('.tgEv', box).forEach((el) => el.addEventListener('change', async () => {
      const events = Object.fromEntries($$('.tgEv', box).map((x) => [x.dataset.k, x.checked]));
      try { blockInPreview(); await sync.rpc('pos_telegram_set_events', { p_events: events }); toast('Guardado', 'ok'); } catch (e) { if (!(e instanceof PreviewBlocked)) toast(`No se pudo guardar: ${e.message}`, 'err'); }
    }));
    $(`#${id('test')}`).addEventListener('click', async () => {
      const b = $(`#${id('test')}`); b.disabled = true; b.textContent = 'Enviando…';
      try {
        const r = await sync.callFunction('push-notify', { test: true, channel: 'telegram' });
        if (r.tg_sent) toast('Prueba enviada a tu Telegram: debe llegar en unos segundos', 'ok');
        else { toast(`No se pudo enviar por Telegram${r.errors?.length ? `: ${r.errors[0]}` : ''}`, 'err'); again(); }
      } catch (e) { toast(`No se pudo enviar: ${e.message}`, 'err'); }
      b.disabled = false; b.textContent = 'Enviar prueba';
    });
  }
  $(`#${id('off')}`).addEventListener('click', async () => {
    if (!await ask(kind === 'tickets' ? '¿Desactivar el bot de tickets para tu usuario?' : '¿Dejar de recibir avisos por Telegram?')) return;
    try { blockInPreview(); await sync.rpc(B.clear); toast(kind === 'tickets' ? 'Bot de tickets desactivado' : 'Telegram desactivado', 'ok'); again(); } catch (e) { if (!(e instanceof PreviewBlocked)) toast(`No se pudo: ${e.message}`, 'err'); }
  });
}

// ---------- actualizaciones de la app ----------
// La app abre siempre desde la versión guardada en el dispositivo (funciona sin internet).
// Con conexión revisa si hay versión nueva: al abrir, al volver la conexión, al regresar a la app
// y cada 30 minutos. La nueva se descarga completa en segundo plano y se aplica (recargando)
// cuando no hay venta ni ventana abierta, para no interrumpir a nadie.
let updatePending = false;
const safeToReload = () => !S.cart.length && $('#modal').classList.contains('hidden')
  && (!document.activeElement?.matches?.('input, textarea, select') || (document.activeElement.id === 'sellSearch' && !document.activeElement.value));
function applyUpdateWhenSafe() {
  if (!updatePending) return;
  if (safeToReload() || document.hidden) { sessionStorage.setItem('pos-updated', '1'); location.reload(); return; }
  setTimeout(applyUpdateWhenSafe, 10000);
}
function setupUpdates() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    addEventListener('online', check);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
  // Una versión nueva tomó el control: se recarga en cuanto sea seguro
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || updatePending) return; // primera instalación: ya corre la versión actual
    updatePending = true;
    toast('Hay una versión nueva de la app: se aplicará en cuanto termines lo que estás haciendo');
    applyUpdateWhenSafe();
  });
  if (sessionStorage.getItem('pos-updated')) { sessionStorage.removeItem('pos-updated'); setTimeout(() => toast('App actualizada a la versión más reciente', 'ok'), 800); }
}

// Fotos que no cargan (sin internet, borradas): se quitan. Se maneja aquí y no con onerror="…"
// dentro del HTML porque la política de seguridad (CSP) del sitio no permite código incrustado.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.onerr) return;
  if (img.dataset.onerr === 'parent') { img.parentNode?.remove(); return; }
  if (img.dataset.onerr === 'tile') img.parentNode?.classList.remove('has-photo');
  img.remove();
}, true);

// ---------- arranque ----------
(async () => {
  if (navigator.storage?.persist) navigator.storage.persist();
  await initDevice();
  await loadAll();
  await fixFolioCounter();
  // Primero se lee la sesión y la conexión guardadas: así la app nunca se dibuja en "modo local"
  // (sin nube y con todos los permisos) en un dispositivo que pertenece a la nube.
  await sync.init();
  const openView = (url) => {
    const q = new URL(url, location.href).searchParams;
    const v = q.get('v');
    if (!v || !VIEW_ALLOWED[v]) return;
    if (v === 'schedule' && /^\d{4}-\d{2}-\d{2}$/.test(q.get('w') || '')) S.schedWeek = q.get('w'); // ?v=schedule&w=AAAA-MM-DD abre esa semana
    S.view = v; closeModal(); render();
  };
  openView(location.href);
  if (location.search) history.replaceState(null, '', location.pathname);
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'open') openView(e.data.url); });
  render();
  let lastMode = accessMode();
  sync.onStatus((st) => {
    renderSyncBadge(st);
    // Re-dibuja si cambió la sesión o llegaron los permisos
    const m = accessMode();
    if (m !== lastMode) {
      lastMode = m;
      // Si cambió el acceso (se cerró la sesión, llegaron los permisos) se redibuja aunque haya una ventana abierta
      if (['locked', 'noaccess'].includes(m)) closeModal();
      if ($('#modal').classList.contains('hidden')) render();
    }
    if (m === 'ok') pushRefresh();
    // Una vez por sesión, el administrador consulta el espacio de la nube (para el aviso en Vender)
    if (m === 'ok' && isAdmin() && !S.healthAsked) {
      S.healthAsked = true;
      loadHealth().then((h) => { if (h && Math.max(...Object.values(usagePct(h))) >= HEALTH_WARN && $('#modal').classList.contains('hidden')) render(); });
    }
  });
  sync.onData(async () => {
    const before = priceSnapshot();
    // Mientras se escribe en una búsqueda solo se actualiza su lista (redibujar todo cerraría el teclado del celular)
    const typingIn = $('#modal').classList.contains('hidden') && SEARCH_LISTS[document.activeElement?.id];
    if (typingIn) { await loadAll(); typingIn(); }
    else if (document.activeElement?.dataset.cost) await loadAll(); // capturando costos: redibujar borraría lo escrito
    else if ($('#modal').classList.contains('hidden')) await refresh();
    else await loadAll();
    lastMode = accessMode();
    priceNotices(before);
  });
  renderSyncBadge(sync.status);
  noticeBadge();
  setupUpdates();
})();
