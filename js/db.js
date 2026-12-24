// Base de datos local (IndexedDB). Todo se guarda primero aquí para que la app
// funcione sin internet; cada cambio también entra a la "outbox" para subirse
// a Supabase cuando haya conexión.

const DB_NAME = 'pos-db';
const DB_VERSION = 14;

// Columnas de cada tabla (deben coincidir con supabase/schema.sql).
export const COLUMNS = {
  products: ['id', 'name', 'sku', 'ext_code', 'barcode', 'category', 'price', 'cost', 'unit', 'min_stock', 'is_favorite', 'active', 'perishable', 'image_path', 'alt_barcodes', 'priority', 'no_stock', 'created_at', 'updated_at', 'deleted'],
  suppliers: ['id', 'name', 'contact', 'phone', 'email', 'notes', 'no_visits', 'created_at', 'updated_at', 'deleted'],
  sales: ['id', 'folio', 'device_id', 'session_id', 'items', 'subtotal', 'total', 'payment_method', 'payments', 'cash_received', 'change_given', 'mp_order_id', 'status', 'seller', 'customer_id', 'customer_name', 'created_at', 'updated_at', 'deleted'],
  purchase_orders: ['id', 'folio', 'supplier_id', 'supplier_name', 'status', 'items', 'subtotal', 'discount_type', 'discount_value', 'discount_amount', 'discount_prorate', 'tax_type', 'tax_value', 'tax_amount', 'tax_prorate', 'total', 'cash_paid', 'cash_session_id', 'notes', 'expected_date', 'received_at', 'source', 'ticket_ref', 'ticket_photo', 'no_ticket', 'edited_at', 'edited_by', 'edit_log', 'created_at', 'updated_at', 'deleted'],
  stock_movements: ['id', 'product_id', 'qty', 'type', 'ref_id', 'note', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Historial de cambios de precio de venta y costo (solo se agregan registros, nunca se editan)
  product_changes: ['id', 'product_id', 'field', 'old_value', 'new_value', 'source', 'ref_id', 'note', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Caja: turnos (apertura con fondo → corte) y entradas/salidas de efectivo
  cash_sessions: ['id', 'folio', 'device_id', 'status', 'opened_by', 'opened_at', 'opening_amount', 'closed_by', 'closed_at', 'counted_amount', 'expected_amount', 'difference', 'summary', 'notes', 'created_at', 'updated_at', 'deleted'],
  cash_movements: ['id', 'session_id', 'type', 'kind', 'amount', 'reason', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Devoluciones de ventas (totales o parciales); una venta puede tener varias
  sale_returns: ['id', 'folio', 'sale_id', 'sale_folio', 'items', 'amount', 'refund_method', 'session_id', 'reason', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Ajustes del negocio compartidos entre dispositivos (id = nombre del ajuste, p. ej. 'usd_rate')
  app_settings: ['id', 'value', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Cuentas de deudas y envases: clientes frecuentes (los da de alta el administrador) y deudas ocasionales
  customers: ['id', 'name', 'phone', 'notes', 'frequent', 'credit_limit', 'active', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Movimientos de cada cuenta (solo se agregan): cargos y abonos de dinero o de envases
  debt_moves: ['id', 'customer_id', 'kind', 'type', 'amount', 'item', 'method', 'sale_id', 'ref', 'session_id', 'cash_move_id', 'note', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Tortilla recibida en el día (varias entregas). Al pagarla se crea una orden de compra (po_id) con todas las pendientes.
  tortilla_receipts: ['id', 'kg', 'price', 'amount', 'note', 'po_id', 'paid_at', 'paid_by', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Conteos rápidos desde Vender: lo que decía el sistema, lo contado y la diferencia (que se aplica como movimiento 'count')
  stock_counts: ['id', 'batch_id', 'product_id', 'product_name', 'unit', 'expected', 'counted', 'difference', 'movement_id', 'session_id', 'note', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Tickets de compra recibidos por Telegram (la foto vive en el bucket privado ticket-photos)
  purchase_inbox: ['id', 'photo_path', 'source', 'sender_name', 'user_id', 'caption', 'status', 'po_id', 'created_at', 'updated_at', 'deleted'],
  // Horarios: un turno por fila (day = 'AAAA-MM-DD', horas 'HH:MM'); etiqueta libre y, si se quiere, un usuario (staff_id)
  work_shifts: ['id', 'day', 'start_time', 'end_time', 'label', 'staff_id', 'staff_name', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Gastos (Compras y Gastos): renta, luz, sueldos… lo que no es mercancía. Si se pagó con efectivo de la caja,
  // cash_paid / cash_session_id dicen cuánto y de qué caja (el egreso es un cash_movement de kind 'expense').
  expenses: ['id', 'folio', 'expense_date', 'category', 'description', 'amount', 'supplier_id', 'supplier_name', 'payment_method', 'cash_paid', 'cash_session_id', 'notes', 'edited_at', 'edited_by', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
  // Visitas de proveedores en el calendario (day = 'AAAA-MM-DD', visit_time 'HH:MM' o vacío; status: planned | done | skipped)
  supplier_visits: ['id', 'supplier_id', 'supplier_name', 'day', 'visit_time', 'status', 'notes', 'user_name', 'device_id', 'created_at', 'updated_at', 'deleted'],
};
export const TABLES = Object.keys(COLUMNS);
// Tablas que solo se descargan (las administra el servidor): usuarios y permisos
export const PULL_ONLY = ['staff'];
export const PULL_TABLES = [...TABLES, ...PULL_ONLY];

let dbPromise;
function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const t of PULL_TABLES) if (!db.objectStoreNames.contains(t)) db.createObjectStore(t, { keyPath: 'id' });
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      // Fotos de productos tomadas en este dispositivo y cola de fotos por subir/borrar en la nube
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'path' });
      if (!db.objectStoreNames.contains('image_queue')) db.createObjectStore('image_queue', { keyPath: 'seq', autoIncrement: true });
    };
    // Si el navegador cierra la base (p. ej. por falta de espacio), la siguiente operación la vuelve a abrir
    req.onsuccess = () => { const db = req.result; db.onclose = () => { dbPromise = null; }; resolve(db); };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

const p = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

async function run(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(tx)).then((v) => { result = v; }, (e) => { try { tx.abort(); } catch { /* ya terminó */ } reject(e); });
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transacción cancelada'));
  });
}

// Columnas "not null" con valor por defecto en schema.sql: si un registro viejo no las trae
// se manda el valor por defecto (un null hace que Supabase rechace el lote y se trabe la cola).
const DEFAULTS = {
  products: { perishable: false, alt_barcodes: [], priority: false }, // los productos viejos no traen alt_barcodes ni priority
  // (no_stock no va aquí a propósito: si falta se manda null y el servidor conserva el valor que tenía)
  customers: { frequent: false, active: true },
  sales: { items: [] },
  purchase_orders: { items: [], edit_log: [], no_ticket: false },
  sale_returns: { items: [], amount: 0 },
  cash_sessions: { status: 'open' },
  cash_movements: { kind: 'manual' },
  debt_moves: { kind: 'money' },
  tortilla_receipts: { price: 0, amount: 0 },
  stock_counts: { expected: 0, difference: 0 },
  purchase_inbox: { source: 'telegram', status: 'new' },
  expenses: { amount: 0, cash_paid: 0 },
};

export function normalize(table, rec) {
  const out = {};
  const defs = DEFAULTS[table] || {};
  // Vacíos en fechas/ids se mandan como null (Postgres no acepta '' en uuid/timestamptz)
  for (const c of COLUMNS[table]) {
    out[c] = rec[c] === undefined || (rec[c] === '' && /_date$|_at$|_id$/.test(c)) ? null : rec[c];
    if (out[c] === null && c in defs) out[c] = Array.isArray(defs[c]) ? [] : defs[c];
  }
  if (out.deleted === null) out.deleted = false;
  return out;
}

export const getAll = (table) => run([table], 'readonly', (tx) => p(tx.objectStore(table).getAll()));
export const get = (table, id) => run([table], 'readonly', (tx) => p(tx.objectStore(table).get(id)));

// Guarda varios registros de forma atómica: [[tabla, registro], ...]
export function saveMany(pairs) {
  const now = new Date().toISOString();
  const tables = [...new Set(pairs.map(([t]) => t))];
  return run([...tables, 'outbox'], 'readwrite', async (tx) => {
    const ob = tx.objectStore('outbox');
    for (const [table, rec] of pairs) {
      rec.updated_at = now;
      if (!rec.created_at) rec.created_at = now;
      if (rec.deleted === undefined) rec.deleted = false;
      const row = normalize(table, rec);
      tx.objectStore(table).put(row);
      ob.add({ table, record: row });
    }
  });
}
export const save = (table, rec) => saveMany([[table, rec]]);

// Aplica registros que vienen del servidor (gana el más reciente; si hay cambios
// locales pendientes de subir para ese registro, se conserva el local).
export function mergeRemote(table, rows, pendingIds) {
  return run([table], 'readwrite', async (tx) => {
    const st = tx.objectStore(table);
    let changed = 0;
    for (const row of rows) {
      if (pendingIds.has(row.id)) continue;
      const local = await p(st.get(row.id));
      const newer = !local || String(row.updated_at) > String(local.updated_at);
      if (newer || String(row.updated_at) === String(local.updated_at)) {
        delete row.server_updated_at;
        st.put(row);
        // Lo que vuelve a llegar igual (traslape de 2 minutos) se guarda pero no cuenta como cambio,
        // para no recargar y redibujar toda la app en cada sincronización
        if (newer) changed++;
      }
    }
    return changed;
  });
}

export const listOutbox = () => run(['outbox'], 'readonly', (tx) => p(tx.objectStore('outbox').getAll()));
export const outboxCount = () => run(['outbox'], 'readonly', (tx) => p(tx.objectStore('outbox').count()));
// Devuelve a la cola registros que la nube había rechazado (sin cambiar su fecha)
export const requeue = (items) => run(['outbox'], 'readwrite', (tx) => { const st = tx.objectStore('outbox'); items.forEach(({ table, row }) => st.add({ table, record: row })); });
export const deleteOutbox = (seqs) => run(['outbox'], 'readwrite', (tx) => { const st = tx.objectStore('outbox'); seqs.forEach((s) => st.delete(s)); });

// ---------- fotos ----------
export const putImage = (path, blob) => run(['images'], 'readwrite', (tx) => { tx.objectStore('images').put({ path, blob }); });
export const getImage = (path) => run(['images'], 'readonly', async (tx) => (await p(tx.objectStore('images').get(path)))?.blob || null);
export const imagePaths = () => run(['images'], 'readonly', (tx) => p(tx.objectStore('images').getAllKeys()));
export const queueImage = (item) => run(['image_queue'], 'readwrite', (tx) => { tx.objectStore('image_queue').add(item); });
export const listImageQueue = () => run(['image_queue'], 'readonly', (tx) => p(tx.objectStore('image_queue').getAll()));
export const imageQueueCount = () => run(['image_queue'], 'readonly', (tx) => p(tx.objectStore('image_queue').count()));
export const deleteImageQueue = (seq) => run(['image_queue'], 'readwrite', (tx) => { tx.objectStore('image_queue').delete(seq); });

export const getMeta = (key) => run(['meta'], 'readonly', async (tx) => (await p(tx.objectStore('meta').get(key)))?.value ?? null);
export const setMeta = (key, value) => run(['meta'], 'readwrite', (tx) => { tx.objectStore('meta').put({ key, value }); });
// Lee y cambia un valor en un solo paso: si la app está abierta en dos ventanas, la segunda espera a que termine la primera
export const updateMeta = (key, fn) => run(['meta'], 'readwrite', async (tx) => {
  const st = tx.objectStore('meta');
  const value = fn((await p(st.get(key)))?.value ?? null);
  st.put({ key, value });
  return value;
});

// Respaldo completo en JSON
export async function exportAll() {
  const out = {};
  for (const t of TABLES) out[t] = await getAll(t);
  return out;
}
export async function importAll(data) {
  const pairs = [];
  for (const t of TABLES) for (const r of data[t] || []) pairs.push([t, { ...r }]);
  // Se conserva updated_at original para no pisar datos más nuevos del servidor
  return run([...TABLES, 'outbox'], 'readwrite', async (tx) => {
    for (const [t, r] of pairs) {
      const row = normalize(t, r);
      tx.objectStore(t).put(row);
      tx.objectStore('outbox').add({ table: t, record: row });
    }
  });
}
