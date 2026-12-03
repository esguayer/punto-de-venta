// Lectura de Excel (.xlsx) y CSV sin librerías externas (funciona sin internet),
// y conversión de filas a productos con detección automática de columnas.

// ---------- ZIP + XLSX ----------
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('El archivo no es un Excel (.xlsx) válido');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    files.set(name, { method, csize, off });
    p += 46 + nlen + elen + clen;
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.off + 30 + dv.getUint16(f.off + 26, true) + dv.getUint16(f.off + 28, true);
    const data = u8.subarray(start, start + f.csize);
    const out = f.method === 0 ? data : await inflateRaw(data);
    return new TextDecoder('utf-8').decode(out);
  };
}

const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

async function readXlsx(buf) {
  const read = await unzip(buf);
  const shared = [];
  const ssXml = await read('xl/sharedStrings.xml');
  if (ssXml) {
    for (const si of tags(xml(ssXml), 'si')) {
      // Concatena los textos, sin la guía fonética (rPh)
      shared.push(tags(si, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join(''));
    }
  }
  const wb = xml(await read('xl/workbook.xml'));
  const rels = xml(await read('xl/_rels/workbook.xml.rels'));
  const target = {};
  for (const r of tags(rels, 'Relationship')) target[r.getAttribute('Id')] = r.getAttribute('Target');
  const sheets = [];
  for (const sh of tags(wb, 'sheet')) {
    const rid = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let t = target[rid] || '';
    t = t.startsWith('/') ? t.slice(1) : `xl/${t}`;
    const sx = await read(t);
    if (!sx) continue;
    const rows = [];
    for (const row of tags(xml(sx), 'row')) {
      const ri = Number(row.getAttribute('r')) - 1;
      const cells = [];
      for (const c of tags(row, 'c')) {
        const ref = c.getAttribute('r');
        const type = c.getAttribute('t');
        const v = tags(c, 'v')[0]?.textContent;
        let val = '';
        if (type === 's') val = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') val = tags(c, 't').map((x) => x.textContent).join('');
        else if (type === 'b') val = v === '1' ? 'VERDADERO' : 'FALSO';
        else if (type === 'e') val = '';
        else val = v ?? '';
        cells[ref ? colIndex(ref) : cells.length] = val;
      }
      rows[ri] = Array.from(cells, (x) => x ?? '');
    }
    sheets.push({ name: sh.getAttribute('name'), rows: Array.from(rows, (r) => r || []) });
  }
  return sheets;
}

// ---------- CSV ----------
function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const delim = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : (first.includes('\t') ? '\t' : ',');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export async function readFile(file) {
  const buf = await file.arrayBuffer();
  if (/\.xls$/i.test(file.name)) throw new Error('El formato .xls antiguo no es compatible. En Excel usa "Guardar como" → Libro de Excel (.xlsx) o CSV.');
  if (/\.(csv|txt)$/i.test(file.name)) {
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf); // CSV guardado por Excel en Windows
    return [{ name: file.name, rows: parseCSV(text) }];
  }
  if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador no puede leer .xlsx; actualízalo o guarda el archivo como CSV.');
  return readXlsx(buf);
}

// ---------- columnas ----------
export const FIELDS = [
  ['name', 'Nombre *', ['nombre del producto', 'nombre', 'producto', 'descripcion', 'articulo', 'descripcion del producto']],
  ['price', 'Precio de venta *', ['precio de venta', 'precio venta', 'precio', 'precio publico', 'pvp']],
  ['cost', 'Costo', ['costo', 'costo unitario', 'precio de compra', 'precio compra']],
  ['sku', 'SKU / clave', ['codigo del produto (sku)', 'codigo del producto (sku)', 'sku', 'clave', 'clave del producto']],
  ['barcode', 'Código de barras', ['ean / gtin', 'codigo de barras', 'ean', 'gtin', 'upc', 'barcode', 'codigo barras']],
  ['stock', 'Existencia', ['stock', 'existencia', 'existencias', 'inventario', 'cantidad', 'stock actual']],
  ['min_stock', 'Existencia mínima', ['alerta de stock minimo', 'stock minimo', 'existencia minima', 'minimo', 'inventario minimo']],
  ['category', 'Categoría', ['categoria', 'departamento', 'familia', 'linea']],
  ['unit', 'Unidad', ['unidad de medida', 'unidad', 'um']],
  ['ext_code', 'Código interno (Mercado Pago)', ['codigo interno', 'id', 'codigo mercado pago']],
];
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

export function detect(sheets) {
  // Busca la hoja y la fila de encabezados que mejor coincidan
  let best = null;
  for (const [si, sh] of sheets.entries()) {
    for (let r = 0; r < Math.min(25, sh.rows.length); r++) {
      const map = mapHeaders(sh.rows[r]);
      const score = Object.keys(map).length;
      if (map.name !== undefined && score >= 2 && (!best || score > best.score)) best = { sheet: si, header: r, map, score };
    }
  }
  return best;
}
export function mapHeaders(row) {
  const heads = (row || []).map(norm);
  const map = {};
  const used = new Set();
  for (const pass of ['exact', 'includes']) {
    for (const [key, , syn] of FIELDS) {
      if (map[key] !== undefined) continue;
      const idx = heads.findIndex((h, i) => h && !used.has(i) && syn.some((s) => (pass === 'exact' ? h === s : h.includes(s) && s.length > 3)));
      if (idx >= 0) { map[key] = idx; used.add(idx); }
    }
  }
  return map;
}

export function parseNum(v) {
  let s = String(v ?? '').trim();
  if (!s) return null;
  s = s.replace(/[$\s]/g, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else if (/^-?\d+,\d+$/.test(s)) s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
export function parseBarcode(v) {
  let s = String(v ?? '').trim();
  if (/^\d+(\.\d+)?e\+\d+$/i.test(s)) { try { s = BigInt(Math.round(Number(s))).toString(); } catch { /* deja el texto */ } }
  return s.replace(/\.0$/, '').replace(/\s/g, '');
}
export function parseUnit(v) {
  const s = norm(v);
  if (!s) return 'pz';
  const inParens = s.match(/\(([^)]+)\)/)?.[1]?.replace(/\.$/, '');
  const u = inParens || s;
  if (/^(u|un|unidad|pieza|pz|pza|pzas|piezas)$/.test(u) || u.startsWith('unidad') || u.startsWith('pieza')) return 'pz';
  if (u === 'kg' || u.startsWith('kilo')) return 'kg';
  if (u === 'g' || u === 'gr' || u.startsWith('gramo')) return 'g';
  if (u === 'l' || u === 'lt' || u.startsWith('litro')) return 'lt';
  if (u === 'ml' || u.startsWith('mililitro')) return 'ml';
  if (u === 'm' || u.startsWith('metro')) return 'm';
  return u.slice(0, 10);
}

/**
 * Convierte filas en un plan de importación comparando contra los productos actuales.
 * Coincidencia con existentes: código interno → código de barras → SKU → nombre.
 */
export function buildPlan(rows, header, map, existing) {
  const cell = (row, k) => (map[k] === undefined || map[k] === '' ? '' : String(row[map[k]] ?? '').trim());
  const byExt = new Map(), byBc = new Map(), bySku = new Map(), byName = new Map();
  for (const p of existing) {
    if (p.ext_code) byExt.set(p.ext_code, p);
    if (p.barcode) byBc.set(p.barcode, p);
    // Otros códigos de barras del producto (p. ej. pieza y caja): también lo identifican
    for (const c of Array.isArray(p.alt_barcodes) ? p.alt_barcodes : []) if (c && !byBc.has(String(c))) byBc.set(String(c), p);
    if (p.sku) bySku.set(norm(p.sku), p);
    byName.set(norm(p.name), p);
  }
  const creates = [], updates = [], skipped = [], warnings = [];
  const seenBarcode = new Map();
  const seenKey = new Set();
  for (let r = header + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const name = cell(row, 'name');
    if (!name) continue;
    const priceRaw = cell(row, 'price');
    const price = parseNum(priceRaw);
    if (Number.isNaN(price)) {
      if (r !== header + 1) skipped.push({ row: r + 1, name, reason: `precio no válido ("${priceRaw}")` }); // la fila justo debajo del encabezado suele ser de instrucciones
      continue;
    }
    const num = (k) => { const n = parseNum(cell(row, k)); return n === null || Number.isNaN(n) ? null : n; };
    const item = {
      row: r + 1,
      name: name.slice(0, 120),
      price,
      cost: num('cost'),
      sku: cell(row, 'sku'),
      barcode: parseBarcode(cell(row, 'barcode')),
      stock: num('stock'),
      min_stock: num('min_stock'),
      category: cell(row, 'category'),
      unit: map.unit !== undefined ? parseUnit(cell(row, 'unit')) : null,
      ext_code: cell(row, 'ext_code'),
    };
    const match = (item.ext_code && byExt.get(item.ext_code)) || (item.barcode && byBc.get(item.barcode)) || (item.sku && bySku.get(norm(item.sku))) || byName.get(norm(item.name));
    const key = match ? match.id : `new:${norm(item.name)}`;
    if (seenKey.has(key)) { skipped.push({ row: r + 1, name, reason: 'repetido en el archivo' }); continue; }
    seenKey.add(key);
    if (item.barcode) {
      const prev = seenBarcode.get(item.barcode);
      const owner = byBc.get(item.barcode);
      if (prev) { warnings.push(`Fila ${r + 1} "${name}": el código de barras ${item.barcode} ya lo usa "${prev}" (fila anterior); se importa sin código de barras.`); item.barcode = ''; }
      else if (owner && owner.id !== match?.id) { warnings.push(`Fila ${r + 1} "${name}": el código de barras ${item.barcode} ya pertenece a "${owner.name}"; se importa sin código de barras.`); item.barcode = ''; }
      else seenBarcode.set(item.barcode, name);
    }
    (match ? updates : creates).push({ ...item, existing: match || null });
  }
  return { creates, updates, skipped, warnings };
}
