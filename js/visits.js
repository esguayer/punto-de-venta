// Visitas de proveedores: predicción a partir de las compras recibidas y pedido sugerido según ventas e inventario.
// Solo cálculos (sin pantalla ni base de datos); los días son textos 'AAAA-MM-DD' en la hora del dispositivo.
const DAY = 864e5;
const toMs = (d) => { const [y, m, x] = d.split('-').map(Number); return Date.UTC(y, m - 1, x); };
const toDay = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => toDay(toMs(d) + n * DAY);
export const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
const weekday = (d) => new Date(toMs(d)).getUTCDay();
const WD = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Cada cuánto viene un proveedor. days: días en que vino o se recibió mercancía suya.
// → null si no hay un patrón, { mode: 'week', days: [{ wd, hits, of, sure }] } o { mode: 'gap', gap, last, wd, sure }
export function visitPattern(days, today) {
  const d = [...new Set(days)].filter((x) => x <= today && daysBetween(x, today) <= 120).sort();
  if (d.length < 2) return null;
  const last = d[d.length - 1];
  const gaps = d.slice(1).map((x, i) => daysBetween(d[i], x));
  const gap = Math.round(median(gaps));
  const near = gaps.filter((g) => Math.abs(g - gap) <= Math.max(1, Math.round(gap * 0.2))).length / gaps.length;
  const byGap = () => {
    if (gaps.length < 2 || near < 0.8 || daysBetween(last, today) > gap * 3) return null;
    const n = Array(7).fill(0); d.forEach((x) => { n[weekday(x)]++; });
    const wd = n.indexOf(Math.max(...n));
    return { mode: 'gap', gap, last, wd: gap >= 12 && n[wd] / d.length >= 0.6 ? wd : null, sure: gaps.length >= 3 };
  };
  if (gap > 9) return byGap(); // cada quincena, cada mes…
  // Semanal: qué días de la semana se repiten (en las últimas 8 semanas). El día de hoy no cuenta como falta: aún puede venir.
  const start = d.find((x) => daysBetween(x, today) <= 56);
  if (start && daysBetween(last, today) <= 28) {
    const recent = d.filter((x) => x >= start);
    const found = [];
    for (let wd = 0; wd < 7; wd++) {
      const hits = recent.filter((x) => weekday(x) === wd).length;
      let of = 0;
      for (let x = start; x <= today; x = addDays(x, 1)) if (weekday(x) === wd && (x < today || recent.includes(x))) of++;
      if (hits >= 2 && hits / of >= 0.6) found.push({ wd, hits, of, sure: hits >= 3 && hits / of >= 0.75 });
    }
    // Si esos días explican menos de la mitad de las compras, son coincidencias (p. ej. una tienda a la que se va cuando hace falta)
    if (found.length && found.reduce((t, x) => t + x.hits, 0) / recent.length >= 0.5) return { mode: 'week', days: found };
  }
  return byGap();
}

// Próximas visitas probables, de hoy a "to": [{ day, sure, why }]
export function forecast(pattern, today, to) {
  const out = [];
  if (!pattern) return out;
  if (pattern.mode === 'week') {
    for (let x = today; x <= to; x = addDays(x, 1)) {
      const w = pattern.days.find((y) => y.wd === weekday(x));
      if (w) out.push({ day: x, sure: w.sure, why: `Vino ${w.hits} de los últimos ${w.of} ${WD[w.wd]}` });
    }
    return out;
  }
  for (let k = 1; k <= 200; k++) {
    let x = addDays(pattern.last, pattern.gap * k);
    if (pattern.wd !== null) { let m = (pattern.wd - weekday(x) + 7) % 7; if (m > 3) m -= 7; x = addDays(x, m); }
    if (x > to) break;
    if (x >= today && x > pattern.last) out.push({ day: x, sure: pattern.sure, why: `Viene cada ${pattern.gap} días aproximadamente` });
  }
  return out;
}

// Venta diaria de cada producto en las últimas 4 semanas, sin contar los días en que estuvo agotado.
// movements: movimientos de existencia; stock: existencia actual; since: día en que empieza el historial del negocio.
const USE = { sale: 1, sale_cancel: 1, sale_return: 1 };
export function dailySales(ids, movements, stockOf, today, localDay, windowDays = 28) {
  const want = new Set(ids);
  const from = addDays(today, 1 - windowDays);
  let first = today;
  const by = new Map();
  for (const m of movements) {
    const day = localDay(m.created_at);
    if (day < first) first = day;
    if (day < from || !want.has(m.product_id)) continue;
    if (!by.has(m.product_id)) by.set(m.product_id, []);
    by.get(m.product_id).push({ day, qty: Number(m.qty) || 0, use: USE[m.type] || (m.type === 'make' && m.qty < 0) ? -Number(m.qty) || 0 : 0 });
  }
  const start = first > from ? first : from;
  const total = daysBetween(start, today) + 1;
  const res = new Map();
  for (const id of want) {
    const ms = by.get(id) || [];
    const sold = Math.max(0, ms.reduce((t, x) => t + x.use, 0));
    const day = new Map();
    for (const x of ms) { const y = day.get(x.day) || { q: 0, u: 0 }; y.q += x.qty; y.u += x.use; day.set(x.day, y); }
    let end = stockOf(id), out = 0;
    for (let x = today; x >= start; x = addDays(x, -1)) {
      const y = day.get(x);
      const open = end - (y?.q || 0);
      if (!y && Math.abs(end) < 0.005) out++;
      end = open;
    }
    const days = Math.max(Math.min(7, total), total - out);
    res.set(id, { sold: Math.round(sold * 100) / 100, days, out, rate: days ? sold / days : 0 });
  }
  return res;
}

// Tamaño de paquete: si siempre se compra en múltiplos (12, 24…), el pedido se redondea a ese múltiplo
export function packSize(qtys) {
  const q = qtys.slice(0, 8).map(Number).filter((x) => x > 0);
  if (q.length < 2 || q.some((x) => !Number.isInteger(x))) return 1;
  return q.reduce((a, b) => { while (b) [a, b] = [b, a % b]; return a; });
}

// Cuánto pedir para que alcance desde que llega el proveedor hasta su siguiente visita, con 3 días de colchón
// (o la existencia mínima, si es mayor). wait: días que faltan para que llegue; cover: días hasta la visita que sigue.
export function suggestQty({ stock, min = 0, rate, wait, cover, coming = 0, pack = 1, bulk = false }) {
  const left = Math.max(0, Math.max(0, stock) - rate * wait);
  const need = rate * cover + Math.max(Number(min) || 0, rate * 3) - left - coming;
  if (need < (bulk ? 0.05 : 0.5)) return 0;
  if (bulk) return Math.ceil(need * 10 - 1e-9) / 10;
  return Math.ceil(Math.ceil(need - 1e-9) / pack) * pack;
}

// ¿De qué proveedor parece una compra? Cada producto reparte un voto entre los proveedores a los que se les ha comprado,
// según cuántas veces: lo que solo vende uno pesa mucho y lo que se compra en todos lados (p. ej. huevo) casi nada.
// orders: [{ supplier, products: [ids] }] → { list: [{ supplier, hits, score }], known, total, sure } (sure: el primero es claro)
export function rankSuppliers(products, orders) {
  const ids = [...new Set(products)];
  const by = new Map(ids.map((id) => [id, new Map()]));
  for (const o of orders) for (const id of new Set(o.products)) { const m = by.get(id); if (m) m.set(o.supplier, (m.get(o.supplier) || 0) + 1); }
  const tot = new Map();
  let known = 0;
  for (const m of by.values()) {
    const n = [...m.values()].reduce((a, b) => a + b, 0);
    if (!n) continue;
    known++;
    for (const [s, c] of m) { const t = tot.get(s) || { supplier: s, hits: 0, score: 0 }; t.hits++; t.score += c / n; tot.set(s, t); }
  }
  const list = [...tot.values()].sort((a, b) => b.score - a.score || b.hits - a.hits);
  const [a, b] = list;
  const sure = !!a && known >= ids.length * 0.3 && a.score >= known * 0.5 && (!b || a.score >= b.score * 1.5);
  return { list, known, total: ids.length, sure };
}
