// Análisis interpretado de las ventas (Reportes → Análisis). Compara el periodo elegido con los días anteriores y busca
// señales de gestión (horario, faltantes, precios, terminal, caja) que puedan explicar una baja.
// Solo hace cuentas con lo que ya está en el dispositivo: no guarda nada ni usa internet. app.js dibuja el resultado.
const BASE_DAYS = 28; // días anteriores con los que se compara
const MIN_BASE = 3; // con menos días no se concluye nada
const DAY_START = 5 * 60; // las ventas de 0:00 a 5:00 son del cierre de la noche anterior, no la apertura

const num = (v) => Number(v) || 0;
const r2 = (n) => Math.round(num(n) * 100) / 100;
const sum = (list, f) => list.reduce((t, x) => t + f(x), 0);
const median = (list) => { const s = [...list].sort((a, b) => a - b); const i = s.length >> 1; return !s.length ? 0 : s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (k, n) => { const [y, m, d] = k.split('-').map(Number); return key(new Date(y, m - 1, d + n)); };
const daysBetween = (from, to) => { const out = []; for (let k = from; k <= to; k = addDays(k, 1)) out.push(k); return out; };
const minute = (d) => d.getHours() * 60 + d.getMinutes();
export const clock = (m) => `${Math.floor(m / 60) % 24}:${String(Math.round(m % 60)).padStart(2, '0')}`;
const isCard = (s) => ['mp_point', 'card_other'].includes(s.payment_method) || (Array.isArray(s.payments) && s.payments.some((x) => ['mp_point', 'card_other'].includes(x.method)));

// data: { sales, returns, changes, sessions, products, stock (Map), tracked (Set) } · range: [inicio, fin) en ms
export function analyze(data, range, { now = new Date(), fmt, dayFmt }) {
  const today = key(now);
  const days = new Map();
  const day = (k) => { if (!days.has(k)) days.set(k, { tickets: [], cancelled: 0, cancelledAmt: 0, returned: [] }); return days.get(k); };
  for (const s of data.sales) {
    const d = new Date(s.created_at);
    if (!(d <= now)) continue; // fecha inválida o reloj adelantado
    const x = day(key(d));
    if (s.status === 'cancelled') { x.cancelled++; x.cancelledAmt += num(s.total); continue; }
    if (s.status !== 'completed') continue;
    x.tickets.push({ m: minute(d), total: num(s.total), card: isCard(s), ids: new Map((s.items || []).filter((i) => i.product_id).map((i) => [i.product_id, num(i.qty) * num(i.price)])) });
  }
  for (const r of data.returns) { const d = new Date(r.created_at); if (d <= now) day(key(d)).returned.push({ m: minute(d), amount: num(r.amount) }); }
  for (const x of days.values()) x.tickets.sort((a, b) => a.m - b.m);

  // Días de verdad: los de prueba antes de abrir (una o dos ventas) no sirven para comparar
  const usual = median([...days].filter(([k, x]) => k !== today && x.tickets.length >= 10).map(([, x]) => x.tickets.length));
  const valid = (k) => k !== today && usual > 0 && (days.get(k)?.tickets.length || 0) >= usual / 4;
  const first = [...days.keys()].filter(valid).sort()[0];
  if (!first) return { ok: false, have: 0 };
  const from = key(new Date(range[0])), to = key(new Date(Math.min(range[1] - 1, now.getTime())));
  let target = to < first ? [] : daysBetween(from < first ? first : from, to);
  if (!target.length) return { ok: false, have: 0 };
  let base = daysBetween(addDays(target[0], -BASE_DAYS), addDays(target[0], -1)).filter(valid);
  let split = false;
  if (base.length < MIN_BASE && target.length >= 6) {
    // No hay historia antes del periodo: se compara su parte final con su parte inicial
    const n = Math.min(7, Math.floor(target.length / 2));
    base = target.slice(0, -n).filter(valid); target = target.slice(-n); split = true;
  }
  if (base.length < MIN_BASE) return { ok: false, have: base.length };

  const empty = { tickets: [], cancelled: 0, cancelledAmt: 0, returned: [] };
  // Una venta enorme (más del 15% de un día común) movería lo "normal": no cuenta en los días de comparación
  const dayTotal = median(base.map((k) => sum(days.get(k).tickets, (t) => t.total)));
  const odd = [];
  for (const k of base) {
    const x = days.get(k), big = x.tickets.filter((t) => t.total > dayTotal * 0.15);
    if (!big.length) continue;
    odd.push(...big.map((t) => ({ k, total: t.total })));
    days.set(k, { ...x, tickets: x.tickets.filter((t) => !big.includes(t)) });
  }
  const D = (k) => days.get(k) || empty;
  const cut = (k) => (k === today ? minute(now) + 1 : 1440); // hoy se compara solo hasta esta hora
  const inside = (k, m0, m1) => D(k).tickets.filter((t) => t.m >= m0 && t.m < m1);
  const money = (k, m0, m1) => sum(inside(k, m0, m1), (t) => t.total);
  const netOf = (k, m1) => money(k, 0, m1) - sum(D(k).returned.filter((r) => r.m < m1), (r) => r.amount);
  // Lo normal en un horario = promedio de los días de comparación
  const avgN = (m0, m1) => (m1 > m0 ? sum(base, (k) => inside(k, m0, m1).length) / base.length : 0);
  const avgMoney = (m0, m1) => (m1 > m0 ? sum(base, (k) => money(k, m0, m1)) / base.length : 0);

  const actual = r2(sum(target, (k) => netOf(k, cut(k))));
  const expected = r2(sum(target, (k) => sum(base, (b) => netOf(b, cut(k))) / base.length));
  const n = sum(target, (k) => inside(k, 0, cut(k)).length);
  const nExp = sum(target, (k) => avgN(0, cut(k)));
  const avg = n ? actual / n : 0, avgExp = nExp ? expected / nExp : 0;
  const diff = r2(actual - expected);
  const pct = expected ? diff / expected : 0;
  // Qué tanto varía un día cualquiera: para no llamar "problema" a una variación común
  const last = cut(target[target.length - 1]);
  const samples = base.map((b) => netOf(b, target.length === 1 ? last : 1440));
  const mean = sum(samples, (x) => x) / samples.length;
  const sd = Math.sqrt(sum(samples, (x) => (x - mean) ** 2) / Math.max(1, samples.length - 1)) * Math.sqrt(target.length);
  const level = Math.abs(pct) < 0.05 ? 'normal' : pct > 0 ? 'up' : sd > 0 && -diff < 1.5 * sd ? 'low' : 'verylow';
  const down = pct <= -0.05;

  const findings = [];
  const add = (f) => findings.push({ impact: 0, strong: false, ...f });
  const many = target.length > 1;
  const dl = (list) => list.slice(0, 4).map(dayFmt).join(', ') + (list.length > 4 ? ` y ${list.length - 4} más` : '');

  // 1) Horario: apertura tardía, cierre temprano y días sin abrir
  const firstOf = (k) => D(k).tickets.find((t) => t.m >= DAY_START)?.m;
  const lastOf = (k) => D(k).tickets[D(k).tickets.length - 1]?.m;
  const opens = median(base.map(firstOf).filter((m) => m !== undefined));
  const closes = median(base.map(lastOf).filter((m) => m !== undefined));
  const closedDays = target.filter((k) => k !== today && !D(k).tickets.length);
  if (closedDays.length) add({ id: 'closed', strong: true, impact: closedDays.length * avgMoney(0, 1440), title: closedDays.length === 1 ? 'Un día sin ninguna venta' : `${closedDays.length} días sin ninguna venta`, text: `No hay ventas registradas: ${dl(closedDays)}.`, todo: 'Confirmar si la tienda no abrió o si faltan ventas por subir desde algún dispositivo.' });
  const openDays = target.filter((k) => !closedDays.includes(k));
  const late = openDays.map((k) => ({ k, m: firstOf(k) ?? cut(k) })).filter((x) => x.m - opens >= 45 && avgN(opens, x.m) >= 1);
  if (late.length) add({ id: 'late', strong: late.length >= 2 || late[0].m - opens >= 90, impact: sum(late, (x) => avgMoney(opens, x.m)), title: many ? `Primera venta tarde en ${late.length} de ${openDays.length} días` : 'La primera venta fue más tarde de lo normal', text: `Normalmente la primera venta es cerca de las ${clock(opens)}; ${many ? `fue tarde: ${late.slice(0, 4).map((x) => `${dayFmt(x.k)} (${clock(x.m)})`).join(', ')}` : D(late[0].k).tickets.length ? `fue a las ${clock(late[0].m)}` : `a las ${clock(late[0].m)} aún no hay ninguna`}.`, todo: 'Preguntar a qué hora se abrió. Si se abrió a tiempo, fue falta de clientes y no de gestión.' });
  const early = openDays.filter((k) => k !== today).map((k) => ({ k, m: lastOf(k) })).filter((x) => closes - x.m >= 45 && avgN(x.m + 1, closes + 1) >= 2);
  if (early.length) add({ id: 'early', strong: early.length >= 2 || closes - early[0].m >= 90, impact: sum(early, (x) => avgMoney(x.m + 1, 1440)), title: many ? `Última venta temprano en ${early.length} de ${openDays.length} días` : 'La última venta fue más temprano de lo normal', text: `Normalmente se vende hasta cerca de las ${clock(closes)}; ${many ? `terminó antes: ${early.slice(0, 4).map((x) => `${dayFmt(x.k)} (${clock(x.m)})`).join(', ')}` : `la última fue a las ${clock(early[0].m)}`}.`, todo: 'Confirmar a qué hora se cerró y por qué.' });

  // 2) Huecos largos en horas en que normalmente sí se vende
  const gaps = [];
  for (const k of openDays) {
    const end = Math.min(cut(k), closes);
    const ms = D(k).tickets.map((t) => t.m).filter((m) => m >= DAY_START && m < end);
    if (!ms.length) continue;
    if (k === today) ms.push(end);
    for (let i = 1; i < ms.length; i++) if (ms[i] - ms[i - 1] >= 45 && avgN(ms[i - 1] + 1, ms[i]) >= 5) gaps.push({ k, a: ms[i - 1], b: ms[i], n: avgN(ms[i - 1] + 1, ms[i]), money: avgMoney(ms[i - 1] + 1, ms[i]) });
  }
  if (gaps.length) {
    gaps.sort((x, y) => y.money - x.money);
    add({ id: 'gaps', strong: gaps.some((g) => g.n >= 8), impact: sum(gaps, (g) => g.money), title: gaps.length === 1 ? 'Un periodo largo sin ventas' : `${gaps.length} periodos largos sin ventas`, text: `${gaps.slice(0, 4).map((g) => `${many ? `${dayFmt(g.k)}, ` : ''}${clock(g.a)} a ${clock(g.b)} (lo normal son unas ${Math.round(g.n)} ventas)`).join('; ')}.`, todo: 'Preguntar qué pasó: si la caja quedó sola, falló la app o la luz, o hay ventas sin subir o sin registrar.' });
  }

  // 3) Productos que se venden seguido y dejaron de venderse. Se cuentan tickets, no piezas.
  const expTickets = new Map();
  for (const k of target) for (const b of base) for (const t of inside(b, 0, cut(k))) for (const [id, amt] of t.ids) { const e = expTickets.get(id) || { n: 0, amt: 0 }; e.n += 1 / base.length; e.amt += amt / base.length; expTickets.set(id, e); }
  const gotTickets = new Map();
  for (const k of target) for (const t of inside(k, 0, cut(k))) for (const [id, amt] of t.ids) { const e = gotTickets.get(id) || { n: 0, amt: 0 }; e.n++; e.amt += amt; gotTickets.set(id, e); }
  const byId = new Map(data.products.map((p) => [p.id, p]));
  const soldOut = [], stopped = [];
  for (const [id, e] of expTickets) {
    const p = byId.get(id), got = gotTickets.get(id) || { n: 0, amt: 0 };
    if (!p || e.n - got.n < 2 * Math.sqrt(e.n)) continue;
    const x = { name: p.name, exp: e.n, got: got.n, lost: Math.max(0, e.amt - got.amt), off: p.active === false };
    if (x.off || (data.tracked.has(id) && num(data.stock.get(id)) <= 0)) { if (e.n >= 2 && got.n <= e.n / 2) soldOut.push(x); } else if (e.n >= 5 && got.n <= e.n * 0.3) stopped.push(x);
  }
  const names = (list) => list.slice(0, 6).map((x) => `${x.name}${x.off ? ' (desactivado)' : ''}: ${x.got} de ~${Math.round(x.exp)} ventas`).join('; ') + (list.length > 6 ? `; y ${list.length - 6} más` : '');
  for (const list of [soldOut, stopped]) list.sort((x, y) => y.lost - x.lost);
  if (soldOut.length) add({ id: 'soldout', strong: true, impact: sum(soldOut, (x) => x.lost), title: soldOut.length === 1 ? 'Un producto de venta frecuente sin existencia' : `${soldOut.length} productos de venta frecuente sin existencia`, text: `Hoy el sistema los marca en cero, en negativo o desactivados, y se vendieron mucho menos: ${names(soldOut)}.`, todo: 'Revisar el estante y resurtir. Si sí hay producto, corregir la existencia con un conteo.' });
  if (stopped.length) add({ id: 'stopped', impact: sum(stopped, (x) => x.lost), title: stopped.length === 1 ? 'Un producto casi dejó de venderse' : `${stopped.length} productos casi dejaron de venderse`, text: `El sistema no los marca agotados, pero se vendieron mucho menos: ${names(stopped)}.`, todo: 'Revisar si de verdad hay en el estante, si están a la vista y en buen estado, y si cambió el precio.' });

  // 4) Aumentos de precio recientes tras los que el producto se vende menos
  const raises = new Map();
  const recent = addDays(target[0], -14);
  const lastDay = target[target.length - 1];
  for (const c of data.changes) {
    const d = new Date(c.created_at), k = key(d);
    if (c.field !== 'price' || !(num(c.old_value) > 0) || num(c.new_value) <= num(c.old_value) || !(d <= now) || k < recent || k > lastDay) continue;
    const prev = raises.get(c.product_id);
    if (!prev || d > prev.d) raises.set(c.product_id, { c, d, k });
  }
  const rate = (id, list) => sum(list, (k) => D(k).tickets.filter((t) => t.ids.has(id)).length);
  const hit = [];
  for (const [id, { c, k }] of raises) {
    if (!byId.has(id)) continue;
    const before = daysBetween(addDays(k, -BASE_DAYS), addDays(k, -1)).filter(valid), after = daysBetween(addDays(k, 1), lastDay).filter(valid);
    if (before.length < MIN_BASE || after.length < 2) continue;
    const exp = (rate(id, before) / before.length) * after.length, got = rate(id, after);
    if (exp >= 5 && got <= exp * 0.6 && exp - got >= 2 * Math.sqrt(exp)) hit.push({ name: byId.get(id).name, c, exp, got, lost: (exp - got) * num(c.old_value) });
  }
  hit.sort((x, y) => y.lost - x.lost);
  if (hit.length) add({ id: 'price', strong: hit.length >= 3, title: hit.length === 1 ? 'Un producto se vende menos desde que subió de precio' : `${hit.length} productos se venden menos desde que subieron de precio`, text: `${hit.slice(0, 5).map((x) => `${x.name} (${fmt(x.c.old_value)} → ${fmt(x.c.new_value)}): ${x.got} ventas, antes serían ~${Math.round(x.exp)}`).join('; ')}.`, todo: 'Comparar el precio con las tiendas cercanas y valorar si conviene ajustarlo.' });

  // 5) Cobros con tarjeta: si casi desaparecen, pudo fallar la terminal
  const cardExp = sum(target, (k) => sum(base, (b) => inside(b, 0, cut(k)).filter((t) => t.card).length) / base.length);
  const cardGot = sum(target, (k) => inside(k, 0, cut(k)).filter((t) => t.card).length);
  if (cardExp >= 5 && cardGot <= cardExp * 0.3) add({ id: 'card', strong: cardGot === 0, title: cardGot ? 'Muy pocos cobros con tarjeta' : 'Ningún cobro con tarjeta', text: `Hubo ${cardGot} y lo normal son unos ${Math.round(cardExp)}.`, todo: 'Revisar si la terminal tuvo batería, internet y papel, y si se aceptó tarjeta.' });

  // 6) Caja: un sobrante puede ser venta cobrada sin registrar; las cancelaciones de más también bajan el total
  const cortes = data.sessions.filter((s) => s.status === 'closed' && s.closed_at && target.includes(key(new Date(s.closed_at))));
  const over = cortes.filter((s) => num(s.difference) >= 50);
  const overT = sum(over, (s) => num(s.difference)), short = cortes.filter((s) => num(s.difference) <= -50);
  if (overT >= 50 && overT >= actual * 0.01) add({ id: 'over', strong: overT >= actual * 0.03, impact: overT, title: 'Sobró dinero en la caja', text: `${over.length === 1 ? 'Un corte tuvo' : `${over.length} cortes tuvieron`} sobrante, ${fmt(overT)} en total: ${over.slice(0, 4).map((s) => `${s.folio} ${fmt(s.difference)}`).join(', ')}.`, todo: 'Un sobrante puede ser venta cobrada sin registrar en la app, un ingreso sin anotar o cambio mal dado. Conviene registrar cada venta al momento.' });
  if (short.length) add({ id: 'short', strong: true, title: 'Faltó dinero en la caja', text: `${short.length === 1 ? 'Un corte tuvo' : `${short.length} cortes tuvieron`} faltante, ${fmt(-sum(short, (s) => num(s.difference)))} en total. No baja las ventas registradas, pero sí el dinero del negocio.`, todo: 'Revisar egresos sin anotar y el cambio que se entrega.' });
  // (las cancelaciones se comparan por día completo; hoy aún puede haber más)
  const canN = sum(target, (k) => D(k).cancelled), canT = sum(target, (k) => D(k).cancelledAmt), canExp = (sum(base, (k) => D(k).cancelled) / base.length) * target.length;
  if (canN >= 3 && canN >= 2 * canExp && canT >= expected * 0.02) add({ id: 'cancel', strong: canT >= expected * 0.05, impact: canT, title: 'Más ventas canceladas de lo normal', text: `${canN} canceladas por ${fmt(canT)}; lo normal serían ${Math.round(canExp)}.`, todo: 'Abrirlas en Ventas y ver quién las canceló y por qué.' });

  findings.sort((x, y) => Number(y.strong) - Number(x.strong) || y.impact - x.impact);

  // Cuándo se vendió menos: horas seguidas muy por debajo de lo normal
  const hours = [];
  for (let h = 0; h < 24; h++) {
    const w = (k) => Math.min((h + 1) * 60, cut(k));
    const e = sum(target, (k) => avgMoney(h * 60, w(k))), g = sum(target, (k) => money(k, h * 60, w(k)));
    const en = sum(target, (k) => avgN(h * 60, w(k))), gn = sum(target, (k) => inside(k, h * 60, w(k)).length);
    if (e > 0 || g > 0) hours.push({ h, exp: r2(e), got: r2(g), nExp: en, n: gn });
  }
  const bands = [];
  if (down) {
    for (const x of hours) {
      if (!(x.got < x.exp * 0.75 && x.exp - x.got >= expected * 0.02)) continue;
      const p = bands[bands.length - 1];
      if (p && p.to === x.h) { p.to++; p.exp += x.exp; p.got += x.got; p.nExp += x.nExp; p.n += x.n; } else bands.push({ from: x.h, to: x.h + 1, exp: x.exp, got: x.got, nExp: x.nExp, n: x.n });
    }
    bands.sort((x, y) => (y.exp - y.got) - (x.exp - x.got)).splice(3);
  }
  return {
    ok: true, split, target, base, odd, actual, expected, diff, pct, n, nExp, avg, avgExp, level, down, findings, hours,
    partial: target.includes(today) ? minute(now) : null,
    low: r2(Math.min(...samples)), high: r2(Math.max(...samples)),
    byCount: r2((n - nExp) * avgExp), byTicket: r2(n * (avg - avgExp)),
    bands: bands.map((x) => ({ ...x, why: x.n < x.nExp * 0.8 ? 'menos ventas' : 'compras más pequeñas' })),
  };
}
