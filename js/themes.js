// Temas de temporada: celebraciones de México y estaciones del año, con su personaje.
// El personaje (un capibara o una bolsita de mandado, a elegir) cambia de accesorios según la temporada.
// Todo se dibuja aquí mismo en SVG (sin imágenes externas, funciona sin internet).

// ---------- fechas ----------
// Domingo de Pascua (algoritmo de Gauss/Meeus para el calendario gregoriano)
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}
const dayOnly = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
// Fecha fija (mes, día) de inicio y fin; si el fin es antes que el inicio, cruza el año
const fixed = (fm, fd, tm, td) => (d) => {
  const md = (d.getMonth() + 1) * 100 + d.getDate(), a = fm * 100 + fd, b = tm * 100 + td;
  return a <= b ? md >= a && md <= b : md >= a || md <= b;
};
const between = (from, to) => (d) => { const x = dayOnly(d); return x >= from(x.getFullYear()) && x <= to(x.getFullYear()); };
// Día del Padre: tercer domingo de junio
const fathersDay = (y) => { const first = new Date(y, 5, 1); return new Date(y, 5, 1 + ((7 - first.getDay()) % 7) + 14); };

// ---------- piezas de dibujo ----------
const P = (pts) => pts.map((p) => p.map((n) => Math.round(n * 100) / 100).join(' ')).join(' L');
const star = (cx, cy, R, fill, ratio = 0.45) => `<path d="M${P(Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + i * Math.PI / 5; const r = i % 2 ? R * ratio : R; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; }))}Z" fill="${fill}"/>`;
const heart = (x, y, s, fill, op = 1, rot = 0) => `<path transform="translate(${x} ${y}) rotate(${rot}) scale(${s})" d="M0 -3C-2 -7.5 -9 -7 -9 -1.5C-9 3 -3.5 6.5 0 9.5C3.5 6.5 9 3 9 -1.5C9 -7 2 -7.5 0 -3Z" fill="${fill}" fill-opacity="${op}"/>`;
const flake = (cx, cy, s, color = '#fff', op = 0.5) => `<path d="${[0, 1, 2, 3, 4, 5].map((i) => { const a = i * Math.PI / 3; return `M${cx} ${cy}l${(s * Math.cos(a)).toFixed(2)} ${(s * Math.sin(a)).toFixed(2)}`; }).join('')}" stroke="${color}" stroke-opacity="${op}" stroke-width="1.3" stroke-linecap="round"/>`;
const flower = (cx, cy, r, petal, center = '#facc15', n = 5) => Array.from({ length: n }, (_, i) => { const a = i * 2 * Math.PI / n - Math.PI / 2; return `<circle cx="${(cx + r * Math.cos(a)).toFixed(2)}" cy="${(cy + r * Math.sin(a)).toFixed(2)}" r="${(r * 0.8).toFixed(2)}" fill="${petal}"/>`; }).join('') + `<circle cx="${cx}" cy="${cy}" r="${(r * 0.6).toFixed(2)}" fill="${center}"/>`;
const marigold = (cx, cy, r) => Array.from({ length: 10 }, (_, i) => { const a = i * Math.PI / 5; return `<circle cx="${(cx + r * 0.62 * Math.cos(a)).toFixed(2)}" cy="${(cy + r * 0.62 * Math.sin(a)).toFixed(2)}" r="${(r * 0.45).toFixed(2)}" fill="#ea580c"/>`; }).join('') + `<circle cx="${cx}" cy="${cy}" r="${(r * 0.55).toFixed(2)}" fill="#fb923c"/><circle cx="${cx}" cy="${cy}" r="${(r * 0.25).toFixed(2)}" fill="#facc15"/>`;
const leaf = (x, y, s, fill, rot = 0) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><path d="M0 -8Q8 -2 0 8Q-8 -2 0 -8Z" fill="${fill}"/><path d="M0 -6V7" stroke="#7c2d12" stroke-opacity=".5" stroke-width="1"/></g>`;
const confetti = (x, y, fill, rot) => `<rect x="${x - 1.5}" y="${y - 4}" width="3" height="8" rx="1" fill="${fill}" transform="rotate(${rot} ${x} ${y})"/>`;
const egg = (x, y, s, fill, stripe) => `<g transform="translate(${x} ${y}) scale(${s})"><ellipse rx="6" ry="8" fill="${fill}"/><path d="M-6 0l2 -2 2 2 2 -2 2 2 2 -2 2 2" stroke="${stripe}" stroke-width="1.6" fill="none"/></g>`;
const balloon = (x, y, s, fill) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 9Q-2 14 1 19" stroke="#fff" stroke-opacity=".6" fill="none"/><ellipse rx="6.5" ry="8" fill="${fill}"/><ellipse cx="-2.2" cy="-3" rx="1.6" ry="2.4" fill="#fff" fill-opacity=".55"/><path d="M-1.5 8.2h3l-1.5 2z" fill="${fill}"/></g>`;
const sun = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><circle r="5" fill="#facc15"/>${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const a = i * Math.PI / 4; return `<path d="M${(7 * Math.cos(a)).toFixed(1)} ${(7 * Math.sin(a)).toFixed(1)}L${(10 * Math.cos(a)).toFixed(1)} ${(10 * Math.sin(a)).toFixed(1)}" stroke="#fde047" stroke-width="2" stroke-linecap="round"/>`; }).join('')}</g>`;
const pencil = (x, y, s, rot) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><rect x="-2.5" y="-9" width="5" height="14" fill="#facc15"/><rect x="-2.5" y="-11" width="5" height="2.5" fill="#f472b6"/><path d="M-2.5 5h5l-2.5 5z" fill="#fde68a"/><path d="M-0.8 8.4h1.6l-0.8 1.6z" fill="#1f2937"/></g>`;
const crown = (x, y, s, fill = '#facc15') => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-8 5L-9 -5L-4 0L0 -7L4 0L9 -5L8 5Z" fill="${fill}"/><circle cy="2" r="1.4" fill="#ef4444"/></g>`;
const mustache = (x, y, s, fill = '#fff') => `<path transform="translate(${x} ${y}) scale(${s})" d="M-9 1Q-5 -4 0 0Q5 -4 9 1Q5 3 0 1Q-5 3 -9 1Z" fill="${fill}"/>`;
const tie = (x, y, s, fill) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-2.5 -8h5l-1 3h-3z" fill="${fill}"/><path d="M-1.5 -5h3l2 9-3.5 4-3.5-4z" fill="${fill}"/></g>`;
const flagMx = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><rect x="-9" y="-6" width="6" height="12" fill="#16a34a"/><rect x="-3" y="-6" width="6" height="12" fill="#fff"/><rect x="3" y="-6" width="6" height="12" fill="#dc2626"/></g>`;
const candle = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><rect x="-2.5" y="-3" width="5" height="11" rx="1" fill="#fef3c7"/><path d="M0 -9Q3 -5 0 -3Q-3 -5 0 -9Z" fill="#fbbf24"/></g>`;
const tamal = (x, y, s, rot = 0) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><path d="M-9 -2Q-2 -10 9 -6Q7 6 -3 7Q-9 4 -9 -2Z" fill="#84cc16"/><path d="M-5 -1Q0 -6 5 -4Q3 3 -2 4Z" fill="#fde047"/></g>`;
const wave = (x, y, s) => `<path transform="translate(${x} ${y}) scale(${s})" d="M-10 0q2.5 -4 5 0t5 0t5 0t5 0" stroke="#fff" stroke-opacity=".55" stroke-width="2" fill="none" stroke-linecap="round"/>`;

// Franja ilustrada de la barra de arriba: motivos repartidos en un mosaico de 240×48
const SPOTS = [[20, 15, 1, -12], [60, 33, 1.15, 8], [100, 12, 0.8, 0], [140, 30, 1.05, -6], [182, 14, 0.9, 12], [222, 34, 0.75, -4]];
const scatter = (motifs) => `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="48" viewBox="0 0 240 48">${SPOTS.map(([x, y, s, r], i) => motifs[i % motifs.length](x, y, s, r)).join('')}</svg>`;
// Navidad: esferas y estrellas colgando de hilos
const bauble = (x, y, r, fill) => `<path d="M${x} 0V${y - r - 2}" stroke="#fde68a" stroke-opacity=".7"/><rect x="${x - 2.5}" y="${y - r - 3}" width="5" height="3.5" rx="1" fill="#e5e7eb"/><circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/><path d="M${x - r} ${y}Q${x} ${y + r * 0.55} ${x + r} ${y}" stroke="#fff" stroke-opacity=".45" stroke-width="1.3" fill="none"/><circle cx="${x - r * 0.38}" cy="${y - r * 0.4}" r="${r * 0.28}" fill="#fff" fill-opacity=".7"/>`;
const xmasBand = () => `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="48" viewBox="0 0 220 48">${bauble(18, 16, 7, '#facc15')}${bauble(70, 27, 8.5, '#22c55e')}${bauble(122, 13, 6, '#f8fafc')}${bauble(168, 24, 7.5, '#facc15')}${bauble(204, 34, 6, '#38bdf8')}<path d="M96 0V20" stroke="#fde68a" stroke-opacity=".7"/>${star(96, 25, 6, '#fde047')}${flake(45, 38, 4)}${flake(146, 40, 3.5)}${flake(190, 8, 3)}</svg>`;
// Papel picado colgando de un hilo
const picado = (colors, string = '#111827') => {
  const w = 46, gap = 8, total = colors.length * (w + gap);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="34" viewBox="0 0 ${total} 34"><path d="M0 3H${total}" stroke="${string}" stroke-opacity=".55" stroke-width="1.2"/>${colors.map((c, i) => {
    const x = i * (w + gap) + gap / 2, cx = x + w / 2;
    const zig = Array.from({ length: 8 }, (_, k) => `L${(x + w - (k + 1) * w / 8).toFixed(1)} ${k % 2 ? 24 : 28}`).join('');
    const holes = `M${cx} 8.5l3.2 3.2-3.2 3.2-3.2-3.2Z M${cx - 13} 10a2.2 2.2 0 1 0 .01 0Z M${cx + 13} 10a2.2 2.2 0 1 0 .01 0Z M${cx - 7} 18a1.8 1.8 0 1 0 .01 0Z M${cx + 7} 18a1.8 1.8 0 1 0 .01 0Z M${cx} 19a1.5 1.5 0 1 0 .01 0Z`;
    return `<path fill-rule="evenodd" d="M${x} 3H${x + w}V24${zig}Z ${holes}" fill="${c}"/>`;
  }).join('')}</svg>`;
};

// ---------- el personaje ----------
const INK = '#4a2e17', FUR = '#a8704a', FUR_D = '#7d4f2f', SNOUT = '#c08a5f';
// Capibara de frente: cabeza-cuerpo cuadradita y plana arriba, orejitas pequeñas, hocico ancho y alto
// con nariz oscura de rayitas, y ojos medio cerrados (siempre tranquilo)
function capy(o = {}) {
  const blush = o.blush || '#f0a08a';
  return `<ellipse cx="38" cy="49" rx="6" ry="4.5" fill="${FUR_D}" stroke="${INK}" stroke-width="2"/><ellipse cx="82" cy="49" rx="6" ry="4.5" fill="${FUR_D}" stroke="${INK}" stroke-width="2"/>
    <path d="M40 46H80Q92 46 92 59V93Q92 107 78 107H42Q28 107 28 93V59Q28 46 40 46Z" fill="${FUR}" stroke="${INK}" stroke-width="2.5"/>
    <path d="M36 52Q60 48 84 52" stroke="${FUR_D}" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-opacity=".55"/>
    <path d="M30 78Q22 80 20 88" stroke="${INK}" stroke-width="4.5" stroke-linecap="round" fill="none"/><circle cx="20" cy="89" r="4" fill="${FUR_D}" stroke="${INK}" stroke-width="2"/>
    <path d="M90 74Q99 70 101 61" stroke="${INK}" stroke-width="4.5" stroke-linecap="round" fill="none"/><circle cx="101" cy="59" r="4" fill="${FUR_D}" stroke="${INK}" stroke-width="2"/>
    <ellipse cx="46" cy="107" rx="8" ry="3.8" fill="${FUR_D}" stroke="${INK}" stroke-width="2"/><ellipse cx="74" cy="107" rx="8" ry="3.8" fill="${FUR_D}" stroke="${INK}" stroke-width="2"/>
    <rect x="40" y="73" width="40" height="25" rx="12" fill="${SNOUT}"/>
    <ellipse cx="36" cy="79" rx="4" ry="2.6" fill="${blush}" fill-opacity=".75"/><ellipse cx="84" cy="79" rx="4" ry="2.6" fill="${blush}" fill-opacity=".75"/>
    ${o.eyes || `<circle cx="47" cy="66" r="3.4" fill="#2b1a0d"/><circle cx="73" cy="66" r="3.4" fill="#2b1a0d"/><path d="M42.5 64.2Q47 61.8 51.5 64.2L51.5 65H42.5Z M68.5 64.2Q73 61.8 77.5 64.2L77.5 65H68.5Z" fill="${FUR}"/><path d="M42.5 64.6H51.5M68.5 64.6H77.5" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>`}
    <path d="M49 77Q60 73 71 77Q71 83 60 83.5Q49 83 49 77Z" fill="#2b1a0d"/><path d="M55 77.3V80.5M65 77.3V80.5" stroke="#8a5a3a" stroke-width="1.6" stroke-linecap="round"/>
    ${o.mouth ?? `<path d="M60 83.5V87M54 88.5Q60 92 66 88.5" stroke="#2b1a0d" stroke-width="2" stroke-linecap="round" fill="none"/>`}`;
}
const scarf = (c, stripe = '#fff') => `<path d="M32 94Q60 103 88 94L89 100Q60 109 31 100Z" fill="${c}"/><rect x="74" y="99" width="8" height="13" rx="2" fill="${c}" transform="rotate(-8 78 105)"/><path d="M74.5 104h7.5M75 108h7.5" stroke="${stripe}" stroke-width="1.4" transform="rotate(-8 78 105)"/>`;
const shades = '<rect x="41" y="65" width="17" height="11" rx="4" fill="#111827"/><rect x="62" y="65" width="17" height="11" rx="4" fill="#111827"/><path d="M58 69h4" stroke="#111827" stroke-width="2.5"/><path d="M44 68l4 0M65 68l4 0" stroke="#fff" stroke-opacity=".6" stroke-width="1.5" stroke-linecap="round"/>';
const strawHat = (brim = '#fcd34d', crownC = '#fde68a', band = '#ef4444', w = 34) => `<ellipse cx="60" cy="48" rx="${w}" ry="7" fill="${brim}" stroke="#b45309" stroke-width="2"/><path d="M44 48Q46 29 60 29Q74 29 76 48Z" fill="${crownC}" stroke="#b45309" stroke-width="2"/><rect x="45" y="41" width="30" height="5" fill="${band}"/>`;
const bigMustache = '<path d="M46 88Q53 82 60 86.5Q67 82 74 88Q67 92 60 89Q53 92 46 88Z" fill="#2b1a0d"/>';
const MASCOT_CAPIBARA = {
  navidad: { front: `${scarf('#16a34a')}<path d="M36 50Q40 24 64 20Q80 19 88 34L82 48Z" fill="#dc2626"/><circle cx="89" cy="35" r="6" fill="#fff"/><rect x="32" y="42" width="56" height="10" rx="5" fill="#fff" stroke="#e5e7eb"/>` },
  anio_nuevo: { front: `<path d="M50 48L60 12L70 48Z" fill="#facc15" stroke="#a16207" stroke-width="2" stroke-linejoin="round"/><path d="M54 36L66 36M57 25L63 25" stroke="#2563eb" stroke-width="3"/><circle cx="60" cy="11" r="4.5" fill="#ec4899"/>${confetti(14, 40, '#ec4899', 20)}${confetti(106, 34, '#22d3ee', -25)}${confetti(24, 60, '#facc15', 50)}${confetti(100, 94, '#a3e635', -10)}${star(98, 18, 5, '#facc15')}<path d="M20 89L6 97" stroke="#ec4899" stroke-width="4" stroke-linecap="round"/><path d="M6 97l-3 -5 6 1z" fill="#facc15"/>` },
  reyes: { front: `<path d="M38 48L40 26L50 38L60 22L70 38L80 26L82 48Z" fill="#facc15" stroke="#a16207" stroke-width="2" stroke-linejoin="round"/><circle cx="50" cy="44" r="2.6" fill="#ef4444"/><circle cx="60" cy="42" r="3" fill="#2563eb"/><circle cx="70" cy="44" r="2.6" fill="#16a34a"/><ellipse cx="103" cy="56" rx="11" ry="7" fill="none" stroke="#d97706" stroke-width="6"/><path d="M95 52l3 -2M104 49l3 1M110 55l1 3M99 62l3 1" stroke="#dc2626" stroke-width="2.4" stroke-linecap="round"/><path d="M98 55l2 2M108 60l2 -1" stroke="#16a34a" stroke-width="2.4" stroke-linecap="round"/>` },
  candelaria: { front: `${tamal(104, 52, 1.35, -15)}<path d="M98 34q3 -4 0 -8M106 36q3 -4 0 -8" stroke="#94a3b8" stroke-width="2" fill="none" stroke-linecap="round"/>${candle(14, 74, 1.3)}` },
  amor: { blush: '#fb7185', front: `${heart(103, 56, 1.15, '#f43f5e')}${heart(18, 44, 0.55, '#fda4af')}${heart(96, 28, 0.45, '#fb7185')}${heart(28, 26, 0.35, '#f43f5e')}` },
  bandera: { front: `<path d="M104 64V14" stroke="#78350f" stroke-width="3" stroke-linecap="round"/>${flagMx(93, 22, 1.25)}${star(104, 12, 3, '#facc15')}` },
  primavera: { front: `${flower(40, 47, 4, '#f9a8d4')}${flower(52, 44, 4.4, '#c084fc')}${flower(65, 44, 4.4, '#fde047', '#f97316')}${flower(78, 47, 4, '#f9a8d4')}<g transform="translate(104 34)"><ellipse cx="-5" cy="-3" rx="6" ry="4.5" fill="#a855f7" transform="rotate(-25 -5 -3)"/><ellipse cx="5" cy="-3" rx="6" ry="4.5" fill="#ec4899" transform="rotate(25 5 -3)"/><ellipse cx="-3.5" cy="3.5" rx="3.6" ry="3" fill="#c084fc"/><ellipse cx="3.5" cy="3.5" rx="3.6" ry="3" fill="#f9a8d4"/><rect x="-1" y="-6" width="2" height="12" rx="1" fill="#3b2412"/></g>` },
  pascua: { back: '<ellipse cx="47" cy="28" rx="7.5" ry="19" fill="#fff" stroke="#e5e7eb" stroke-width="2"/><ellipse cx="47" cy="29" rx="3.6" ry="13" fill="#fbcfe8"/><ellipse cx="73" cy="28" rx="7.5" ry="19" fill="#fff" stroke="#e5e7eb" stroke-width="2"/><ellipse cx="73" cy="29" rx="3.6" ry="13" fill="#fbcfe8"/>', front: `${egg(103, 54, 1.25, '#22d3ee', '#ec4899')}${egg(14, 76, 0.9, '#facc15', '#a855f7')}${confetti(96, 30, '#ec4899', 30)}${confetti(110, 40, '#a3e635', -20)}${confetti(22, 54, '#22d3ee', 15)}` },
  nino: { back: `<path d="M101 59Q106 44 108 32" stroke="#64748b" stroke-width="1.4" fill="none"/>${balloon(108, 20, 1.5, '#ef4444')}`, front: '<path d="M38 50A22 18 0 0 1 82 50Z" fill="#facc15"/><path d="M60 32V50M38 50A22 18 0 0 1 49 35L60 50ZM82 50A22 18 0 0 0 71 35L60 50Z" fill="#ef4444"/><path d="M49 35A22 18 0 0 1 60 32L60 50Z" fill="#2563eb"/><rect x="36" y="47" width="48" height="6" rx="3" fill="#2563eb"/><path d="M60 32V24" stroke="#3b2412" stroke-width="2"/><ellipse cx="52" cy="23" rx="8" ry="2.5" fill="#22c55e"/><ellipse cx="68" cy="23" rx="8" ry="2.5" fill="#a855f7"/><circle cx="60" cy="23" r="2.2" fill="#3b2412"/>' },
  madres: { front: `<path d="M99 62L95 44M101 62L103 40M103 62L111 46" stroke="#16a34a" stroke-width="2" stroke-linecap="round"/>${flower(95, 42, 4.2, '#f43f5e', '#fde047')}${flower(103, 37, 4.5, '#f9a8d4', '#fde047')}${flower(111, 44, 4, '#fff', '#f59e0b')}<path d="M92 54L112 54L102 70Z" fill="#fde68a" stroke="#d97706" stroke-width="1.5" stroke-linejoin="round"/>${heart(20, 40, 0.55, '#f43f5e')}` },
  padre: { mouth: '', front: `${bigMustache}<path d="M56 95h8l-1.2 3.5h-5.6z" fill="#1e3a8a"/><path d="M57.5 98.5h5l2 7-4.5 3.5-4.5-3.5z" fill="#2563eb"/>${star(104, 30, 6, '#facc15')}` },
  verano: { eyes: shades, front: `${strawHat()}${sun(104, 20, 1.2)}` },
  regreso: { eyes: '<circle cx="50" cy="71" r="3.6" fill="#3b2412"/><circle cx="70" cy="71" r="3.6" fill="#3b2412"/><circle cx="51.2" cy="69.8" r="1.2" fill="#fff"/><circle cx="71.2" cy="69.8" r="1.2" fill="#fff"/><circle cx="50" cy="71" r="8" fill="#fff" fill-opacity=".25" stroke="#1f2937" stroke-width="2.4"/><circle cx="70" cy="71" r="8" fill="#fff" fill-opacity=".25" stroke="#1f2937" stroke-width="2.4"/><path d="M58 70h4" stroke="#1f2937" stroke-width="2.4"/>', front: `<path d="M38 56V100M82 56V100" stroke="#2563eb" stroke-width="4" stroke-linecap="round"/>${pencil(106, 52, 1.4, 25)}<rect x="8" y="80" width="16" height="20" rx="2" fill="#ef4444" stroke="#991b1b" stroke-width="1.5"/><path d="M11 85h10M11 89h10" stroke="#fff" stroke-width="1.4"/>` },
  patrias: { mouth: '', front: `<ellipse cx="60" cy="46" rx="40" ry="8" fill="#1f2937" stroke="#ca8a04" stroke-width="2"/><path d="M44 46Q46 23 60 21Q74 23 76 46Z" fill="#1f2937" stroke="#ca8a04" stroke-width="2"/><path d="M46 40l4 -3 4 3 4 -3 4 3 4 -3 4 3 4 -3" stroke="#ca8a04" stroke-width="1.6" fill="none"/>${bigMustache}<circle cx="60" cy="100" r="5.5" fill="#16a34a"/><circle cx="60" cy="100" r="3.6" fill="#fff"/><circle cx="60" cy="100" r="1.8" fill="#dc2626"/><path d="M104 64V20" stroke="#78350f" stroke-width="2.6" stroke-linecap="round"/>${flagMx(94, 27, 1.1)}` },
  otono: { front: `${scarf('#ea580c', '#fde68a')}${leaf(70, 40, 1.1, '#f97316', 30)}${leaf(16, 48, 0.9, '#dc2626', -30)}${leaf(106, 36, 1, '#facc15', 50)}${leaf(104, 94, 0.8, '#ea580c', -60)}` },
  muertos: { eyes: '<circle cx="50" cy="71" r="8.5" fill="#fff" fill-opacity=".9" stroke="#7c3aed" stroke-width="2"/><circle cx="70" cy="71" r="8.5" fill="#fff" fill-opacity=".9" stroke="#7c3aed" stroke-width="2"/><circle cx="50" cy="71" r="4.4" fill="#3b2412"/><circle cx="70" cy="71" r="4.4" fill="#3b2412"/><circle cx="51.5" cy="69.5" r="1.5" fill="#fff"/><circle cx="71.5" cy="69.5" r="1.5" fill="#fff"/>', mouth: '<path d="M52 89H68" stroke="#3b2412" stroke-width="2.2" stroke-linecap="round"/><path d="M55 86.5V91.5M60 86.5V91.5M65 86.5V91.5" stroke="#3b2412" stroke-width="1.6" stroke-linecap="round"/>', front: `${heart(60, 80, 0.32, '#7c3aed')}${marigold(40, 46, 7)}${marigold(53, 42, 7.5)}${marigold(67, 42, 7.5)}${marigold(80, 46, 7)}${marigold(103, 56, 7)}` },
  revolucion: { mouth: '', front: `${strawHat('#e7c27d', '#f1d59b', '#7c2d12', 40)}${bigMustache}<path d="M33 93L87 104M87 93L33 104" stroke="#78350f" stroke-width="5" stroke-linecap="round"/><path d="M33 93L87 104M87 93L33 104" stroke="#facc15" stroke-width="2.2" stroke-dasharray="1.5 4.5" stroke-linecap="round"/>` },
  invierno: { front: `${scarf('#dc2626')}<path d="M38 50Q38 25 60 25Q82 25 82 50Z" fill="#2563eb"/><path d="M48 30Q46 40 48 48M60 26V48M72 30Q74 40 72 48" stroke="#1d4ed8" stroke-width="2"/><rect x="36" y="44" width="48" height="9" rx="4" fill="#1e40af"/><circle cx="60" cy="23" r="6.5" fill="#fff" stroke="#e5e7eb"/>${flake(16, 40, 5, '#60a5fa', 0.9)}${flake(106, 30, 6, '#60a5fa', 0.9)}${flake(108, 92, 4, '#60a5fa', 0.9)}` },
};
// ---------- la bolsita de mandado (el primer personaje) ----------
const B_INK = '#7a4b22', B_BAG = '#ecc995', B_BAG2 = '#dcb176';
function bolsita(o = {}) {
  const blush = o.blush || '#f4a3a3';
  return `<path d="M34 50Q34 46 38 46H82Q86 46 86 50L89 98Q89 104 83 104H37Q31 104 31 98Z" fill="${B_BAG}" stroke="${B_INK}" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M34 46H86L86.6 55H33.4Z" fill="${B_BAG2}" stroke="${B_INK}" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M32 76Q22 78 20 88" stroke="${B_INK}" stroke-width="4" stroke-linecap="round" fill="none"/><circle cx="20" cy="89" r="3.6" fill="${B_BAG}" stroke="${B_INK}" stroke-width="2"/>
    <path d="M88 74Q99 70 101 61" stroke="${B_INK}" stroke-width="4" stroke-linecap="round" fill="none"/><circle cx="101" cy="59" r="3.6" fill="${B_BAG}" stroke="${B_INK}" stroke-width="2"/>
    <ellipse cx="48" cy="106" rx="7" ry="3.5" fill="${B_INK}"/><ellipse cx="72" cy="106" rx="7" ry="3.5" fill="${B_INK}"/>
    <ellipse cx="43" cy="80" rx="5" ry="3" fill="${blush}" fill-opacity=".75"/><ellipse cx="77" cy="80" rx="5" ry="3" fill="${blush}" fill-opacity=".75"/>
    ${o.eyes || `<circle cx="50" cy="71" r="5" fill="#3b2412"/><circle cx="51.7" cy="69.2" r="1.7" fill="#fff"/><circle cx="70" cy="71" r="5" fill="#3b2412"/><circle cx="71.7" cy="69.2" r="1.7" fill="#fff"/>`}
    ${o.mouth || `<path d="M54 80Q60 86 66 80" stroke="#3b2412" stroke-width="2.6" stroke-linecap="round" fill="none"/>`}`;
}
const bScarf = (c, stripe = '#fff') => `<rect x="33" y="55" width="54" height="7" rx="3" fill="${c}"/><rect x="79" y="58" width="8" height="17" rx="2" fill="${c}"/><path d="M79 66h8M79 70h8" stroke="${stripe}" stroke-width="1.4"/>`;
const bMustache = '<path d="M47 78Q53 72 60 77Q67 72 73 78Q66 82 60 79Q54 82 47 78Z" fill="#3b2412"/>';
const MASCOT_BOLSITA = {
  navidad: { front: `${bScarf('#16a34a')}<path d="M36 50Q40 24 64 20Q80 19 88 34L82 48Z" fill="#dc2626"/><circle cx="89" cy="35" r="6" fill="#fff"/><rect x="32" y="42" width="56" height="10" rx="5" fill="#fff" stroke="#e5e7eb"/>` },
  anio_nuevo: { front: `<path d="M50 48L60 12L70 48Z" fill="#facc15" stroke="#a16207" stroke-width="2" stroke-linejoin="round"/><path d="M54 36L66 36M57 25L63 25" stroke="#2563eb" stroke-width="3"/><circle cx="60" cy="11" r="4.5" fill="#ec4899"/>${confetti(14, 40, '#ec4899', 20)}${confetti(106, 34, '#22d3ee', -25)}${confetti(24, 60, '#facc15', 50)}${confetti(100, 94, '#a3e635', -10)}${star(98, 18, 5, '#facc15')}<path d="M20 89L6 97" stroke="#ec4899" stroke-width="4" stroke-linecap="round"/><path d="M6 97l-3 -5 6 1z" fill="#facc15"/>` },
  reyes: { front: `<path d="M38 48L40 26L50 38L60 22L70 38L80 26L82 48Z" fill="#facc15" stroke="#a16207" stroke-width="2" stroke-linejoin="round"/><circle cx="50" cy="44" r="2.6" fill="#ef4444"/><circle cx="60" cy="42" r="3" fill="#2563eb"/><circle cx="70" cy="44" r="2.6" fill="#16a34a"/><ellipse cx="103" cy="56" rx="11" ry="7" fill="none" stroke="#d97706" stroke-width="6"/><path d="M95 52l3 -2M104 49l3 1M110 55l1 3M99 62l3 1" stroke="#dc2626" stroke-width="2.4" stroke-linecap="round"/><path d="M98 55l2 2M108 60l2 -1" stroke="#16a34a" stroke-width="2.4" stroke-linecap="round"/>` },
  candelaria: { front: `${tamal(104, 52, 1.35, -15)}<path d="M98 34q3 -4 0 -8M106 36q3 -4 0 -8" stroke="#94a3b8" stroke-width="2" fill="none" stroke-linecap="round"/>${candle(14, 74, 1.3)}` },
  amor: { blush: '#fb7185', front: `${heart(103, 56, 1.15, '#f43f5e')}${heart(18, 44, 0.55, '#fda4af')}${heart(96, 28, 0.45, '#fb7185')}${heart(28, 26, 0.35, '#f43f5e')}` },
  bandera: { front: `<path d="M104 64V14" stroke="#78350f" stroke-width="3" stroke-linecap="round"/>${flagMx(93, 22, 1.25)}${star(104, 12, 3, '#facc15')}` },
  primavera: { front: `${flower(40, 47, 4, '#f9a8d4')}${flower(52, 44, 4.4, '#c084fc')}${flower(65, 44, 4.4, '#fde047', '#f97316')}${flower(78, 47, 4, '#f9a8d4')}<g transform="translate(104 34)"><ellipse cx="-5" cy="-3" rx="6" ry="4.5" fill="#a855f7" transform="rotate(-25 -5 -3)"/><ellipse cx="5" cy="-3" rx="6" ry="4.5" fill="#ec4899" transform="rotate(25 5 -3)"/><ellipse cx="-3.5" cy="3.5" rx="3.6" ry="3" fill="#c084fc"/><ellipse cx="3.5" cy="3.5" rx="3.6" ry="3" fill="#f9a8d4"/><rect x="-1" y="-6" width="2" height="12" rx="1" fill="#3b2412"/></g>` },
  pascua: { back: '<ellipse cx="47" cy="28" rx="7.5" ry="19" fill="#fff" stroke="#e5e7eb" stroke-width="2"/><ellipse cx="47" cy="29" rx="3.6" ry="13" fill="#fbcfe8"/><ellipse cx="73" cy="28" rx="7.5" ry="19" fill="#fff" stroke="#e5e7eb" stroke-width="2"/><ellipse cx="73" cy="29" rx="3.6" ry="13" fill="#fbcfe8"/>', front: `${egg(103, 54, 1.25, '#22d3ee', '#ec4899')}${egg(14, 76, 0.9, '#facc15', '#a855f7')}${confetti(96, 30, '#ec4899', 30)}${confetti(110, 40, '#a3e635', -20)}${confetti(22, 54, '#22d3ee', 15)}` },
  nino: { back: `<path d="M101 59Q106 44 108 32" stroke="#64748b" stroke-width="1.4" fill="none"/>${balloon(108, 20, 1.5, '#ef4444')}`, front: '<path d="M38 50A22 18 0 0 1 82 50Z" fill="#facc15"/><path d="M60 32V50M38 50A22 18 0 0 1 49 35L60 50ZM82 50A22 18 0 0 0 71 35L60 50Z" fill="#ef4444"/><path d="M49 35A22 18 0 0 1 60 32L60 50Z" fill="#2563eb"/><rect x="36" y="47" width="48" height="6" rx="3" fill="#2563eb"/><path d="M60 32V24" stroke="#3b2412" stroke-width="2"/><ellipse cx="52" cy="23" rx="8" ry="2.5" fill="#22c55e"/><ellipse cx="68" cy="23" rx="8" ry="2.5" fill="#a855f7"/><circle cx="60" cy="23" r="2.2" fill="#3b2412"/>' },
  madres: { front: `<path d="M99 62L95 44M101 62L103 40M103 62L111 46" stroke="#16a34a" stroke-width="2" stroke-linecap="round"/>${flower(95, 42, 4.2, '#f43f5e', '#fde047')}${flower(103, 37, 4.5, '#f9a8d4', '#fde047')}${flower(111, 44, 4, '#fff', '#f59e0b')}<path d="M92 54L112 54L102 70Z" fill="#fde68a" stroke="#d97706" stroke-width="1.5" stroke-linejoin="round"/>${heart(20, 40, 0.55, '#f43f5e')}` },
  padre: { mouth: '<path d="M55 84Q60 87 65 84" stroke="#3b2412" stroke-width="2.4" stroke-linecap="round" fill="none"/>', front: `${bMustache}<path d="M56 88h8l-1.2 4h-5.6z" fill="#1e3a8a"/><path d="M57.5 92h5l2.5 9-5 4.5-5-4.5z" fill="#2563eb"/><path d="M59 95l3 3M58 99l4 3" stroke="#93c5fd" stroke-width="1.2"/>${star(104, 30, 6, '#facc15')}` },
  verano: { eyes: shades, front: `${strawHat()}${sun(104, 20, 1.2)}` },
  regreso: { eyes: '<circle cx="50" cy="71" r="3.6" fill="#3b2412"/><circle cx="70" cy="71" r="3.6" fill="#3b2412"/><circle cx="51.2" cy="69.8" r="1.2" fill="#fff"/><circle cx="71.2" cy="69.8" r="1.2" fill="#fff"/><circle cx="50" cy="71" r="8" fill="#fff" fill-opacity=".25" stroke="#1f2937" stroke-width="2.4"/><circle cx="70" cy="71" r="8" fill="#fff" fill-opacity=".25" stroke="#1f2937" stroke-width="2.4"/><path d="M58 70h4" stroke="#1f2937" stroke-width="2.4"/>', front: `<path d="M38 56V100M82 56V100" stroke="#2563eb" stroke-width="4" stroke-linecap="round"/>${pencil(106, 52, 1.4, 25)}<rect x="8" y="80" width="16" height="20" rx="2" fill="#ef4444" stroke="#991b1b" stroke-width="1.5"/><path d="M11 85h10M11 89h10" stroke="#fff" stroke-width="1.4"/>` },
  patrias: { mouth: '<path d="M55 84Q60 87 65 84" stroke="#3b2412" stroke-width="2.4" stroke-linecap="round" fill="none"/>', front: `<ellipse cx="60" cy="46" rx="40" ry="8" fill="#1f2937" stroke="#ca8a04" stroke-width="2"/><path d="M44 46Q46 23 60 21Q74 23 76 46Z" fill="#1f2937" stroke="#ca8a04" stroke-width="2"/><path d="M46 40l4 -3 4 3 4 -3 4 3 4 -3 4 3 4 -3" stroke="#ca8a04" stroke-width="1.6" fill="none"/>${bMustache}<circle cx="60" cy="96" r="6" fill="#16a34a"/><circle cx="60" cy="96" r="4" fill="#fff"/><circle cx="60" cy="96" r="2" fill="#dc2626"/><path d="M104 64V20" stroke="#78350f" stroke-width="2.6" stroke-linecap="round"/>${flagMx(94, 27, 1.1)}` },
  otono: { front: `${bScarf('#ea580c', '#fde68a')}${leaf(70, 40, 1.1, '#f97316', 30)}${leaf(16, 48, 0.9, '#dc2626', -30)}${leaf(106, 36, 1, '#facc15', 50)}${leaf(104, 94, 0.8, '#ea580c', -60)}` },
  muertos: { eyes: '<circle cx="50" cy="71" r="8.5" fill="#fff" fill-opacity=".9" stroke="#7c3aed" stroke-width="2"/><circle cx="70" cy="71" r="8.5" fill="#fff" fill-opacity=".9" stroke="#7c3aed" stroke-width="2"/><circle cx="50" cy="71" r="4.4" fill="#3b2412"/><circle cx="70" cy="71" r="4.4" fill="#3b2412"/><circle cx="51.5" cy="69.5" r="1.5" fill="#fff"/><circle cx="71.5" cy="69.5" r="1.5" fill="#fff"/>', mouth: '<path d="M52 83H68" stroke="#3b2412" stroke-width="2.2" stroke-linecap="round"/><path d="M55 80V86M60 80V86M65 80V86" stroke="#3b2412" stroke-width="1.6" stroke-linecap="round"/>', front: `${heart(60, 77, 0.28, '#3b2412')}${marigold(40, 46, 7)}${marigold(53, 42, 7.5)}${marigold(67, 42, 7.5)}${marigold(80, 46, 7)}${marigold(103, 56, 7)}` },
  revolucion: { mouth: '<path d="M55 84Q60 87 65 84" stroke="#3b2412" stroke-width="2.4" stroke-linecap="round" fill="none"/>', front: `${strawHat('#e7c27d', '#f1d59b', '#7c2d12', 40)}${bMustache}<path d="M32 86L88 101M88 86L32 101" stroke="#78350f" stroke-width="5" stroke-linecap="round"/><path d="M40 88.2l1 3.6M48 90.4l1 3.6M70 96.4l1 3.6M78 98.6l1 3.6M80 88.2l-1 3.6M72 90.4l-1 3.6M50 96.4l-1 3.6M42 98.6l-1 3.6" stroke="#facc15" stroke-width="1.8" stroke-linecap="round"/>` },
  invierno: { front: `${bScarf('#dc2626')}<path d="M38 50Q38 25 60 25Q82 25 82 50Z" fill="#2563eb"/><path d="M48 30Q46 40 48 48M60 26V48M72 30Q74 40 72 48" stroke="#1d4ed8" stroke-width="2"/><rect x="36" y="44" width="48" height="9" rx="4" fill="#1e40af"/><circle cx="60" cy="23" r="6.5" fill="#fff" stroke="#e5e7eb"/>${flake(16, 40, 5, '#60a5fa', 0.9)}${flake(106, 30, 6, '#60a5fa', 0.9)}${flake(108, 92, 4, '#60a5fa', 0.9)}` },
};
// Personajes disponibles: cada uno con su dibujo base y sus accesorios por tema
export const MASCOTS = {
  capibara: { name: 'Capibara', draw: (o) => capy(o), acc: MASCOT_CAPIBARA },
  bolsita: { name: 'Bolsita de mandado', draw: (o) => bolsita(o), acc: MASCOT_BOLSITA },
};
export function mascotSVG(key, cls = '', who = 'capibara') {
  const ch = MASCOTS[who] || MASCOTS.capibara;
  const m = ch.acc[key] || {};
  return `<svg class="${cls}" viewBox="0 0 120 112" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${m.back || ''}${ch.draw(m)}${m.front || ''}</svg>`;
}

// ---------- los temas ----------
// kind: 'fiesta' (tiene prioridad) o 'estacion' (rellena el resto del año).
// c: [principal, oscuro, claro, muy claro, anillo]; top: fondo de la barra; strip: tira bajo la barra; band(): franja ilustrada
const T = (o) => o;
export const THEMES = {
  navidad: T({ kind: 'fiesta', name: 'Navidad', when: '1 al 25 de diciembre', on: fixed(12, 1, 12, 25), hello: '¡Feliz Navidad!', c: ['#b91c1c', '#991b1b', '#fdecec', '#fff7f7', '#fca5a5'], top: 'linear-gradient(90deg, #7f1d1d, #b91c1c 55%, #166534)', band: xmasBand, bandSize: '220px 48px' }),
  anio_nuevo: T({ kind: 'fiesta', name: 'Año Nuevo', when: '26 de diciembre al 1 de enero', on: fixed(12, 26, 1, 1), hello: '¡Feliz Año Nuevo!', c: ['#1e40af', '#1e3a8a', '#e0e7ff', '#eef2ff', '#a5b4fc'], top: 'linear-gradient(90deg, #0f172a, #1e3a8a 60%, #a16207)', strip: ['#facc15', '#e5e7eb', '#f472b6'], band: () => scatter([(x, y, s) => star(x, y, 6 * s, '#facc15'), (x, y, s, r) => confetti(x, y, '#f472b6', r * 4), (x, y, s) => star(x, y, 4 * s, '#e5e7eb'), (x, y, s, r) => confetti(x, y, '#22d3ee', -r * 4)]) }),
  reyes: T({ kind: 'fiesta', name: 'Día de Reyes', when: '2 al 6 de enero', on: fixed(1, 2, 1, 6), hello: '¡Feliz Día de Reyes!', c: ['#a16207', '#854d0e', '#fef3c7', '#fffbeb', '#fcd34d'], top: 'linear-gradient(90deg, #713f12, #a16207 55%, #b91c1c)', strip: ['#facc15', '#dc2626', '#16a34a'], band: () => scatter([(x, y, s) => crown(x, y, s * 1.2), (x, y, s) => star(x, y, 5 * s, '#fde047'), (x, y, s) => crown(x, y, s, '#fde68a')]) }),
  candelaria: T({ kind: 'fiesta', name: 'Día de la Candelaria', when: '27 de enero al 2 de febrero', on: fixed(1, 27, 2, 2), hello: '¡A quien le salió el niño, le tocan los tamales!', c: ['#4d7c0f', '#3f6212', '#ecfccb', '#f7fee7', '#bef264'], top: 'linear-gradient(90deg, #365314, #4d7c0f 60%, #ca8a04)', strip: ['#84cc16', '#fde047', '#fef3c7'], band: () => scatter([(x, y, s, r) => tamal(x, y, s * 1.1, r), (x, y, s) => candle(x, y, s * 1.2)]) }),
  amor: T({ kind: 'fiesta', name: 'Día del Amor y la Amistad', when: '3 al 14 de febrero', on: fixed(2, 3, 2, 14), hello: '¡Feliz Día del Amor y la Amistad!', c: ['#be185d', '#9d174d', '#fce7f3', '#fdf2f8', '#f9a8d4'], top: 'linear-gradient(90deg, #9d174d, #db2777)', strip: ['#f9a8d4', '#fff', '#f43f5e'], band: () => scatter([(x, y, s, r) => heart(x, y, s, '#fff', 0.55, r), (x, y, s, r) => heart(x, y, s * 1.2, '#fda4af', 0.8, r), (x, y, s, r) => heart(x, y, s * 0.8, '#fecdd3', 0.7, r)]) }),
  bandera: T({ kind: 'fiesta', name: 'Día de la Bandera', when: '20 al 24 de febrero', on: fixed(2, 20, 2, 24), hello: '¡Feliz Día de la Bandera!', c: ['#15803d', '#166534', '#dcfce7', '#f0fdf4', '#86efac'], top: 'linear-gradient(90deg, #14532d, #166534 60%, #15803d)', strip: ['#16a34a', '#fff', '#dc2626'], band: () => scatter([(x, y, s) => flagMx(x, y, s * 1.1), (x, y, s) => star(x, y, 4 * s, '#fde047')]) }),
  pascua: T({ kind: 'fiesta', name: 'Semana Santa y Pascua', when: 'del Domingo de Ramos al Domingo de Pascua (cambia cada año)', on: between((y) => addDays(easter(y), -7), (y) => easter(y)), hello: '¡Felices Pascuas!', c: ['#0e7490', '#155e75', '#cffafe', '#ecfeff', '#67e8f9'], top: 'linear-gradient(90deg, #155e75, #0891b2 55%, #db2777)', strip: ['#22d3ee', '#f472b6', '#facc15', '#a3e635'], band: () => scatter([(x, y, s) => egg(x, y, s, '#f472b6', '#fff'), (x, y, s, r) => confetti(x, y, '#facc15', r * 4), (x, y, s) => egg(x, y, s * 0.9, '#a3e635', '#2563eb'), (x, y, s) => egg(x, y, s, '#facc15', '#ec4899')]) }),
  nino: T({ kind: 'fiesta', name: 'Día del Niño', when: '24 al 30 de abril', on: fixed(4, 24, 4, 30), hello: '¡Feliz Día del Niño!', c: ['#2563eb', '#1d4ed8', '#dbeafe', '#eff6ff', '#93c5fd'], top: 'linear-gradient(90deg, #1d4ed8, #7c3aed 55%, #db2777)', strip: ['#facc15', '#ef4444', '#22c55e', '#38bdf8'], band: () => scatter([(x, y, s) => balloon(x, y - 4, s, '#ef4444'), (x, y, s) => star(x, y, 5 * s, '#facc15'), (x, y, s) => balloon(x, y - 4, s, '#22c55e'), (x, y, s) => balloon(x, y - 4, s, '#facc15')]) }),
  madres: T({ kind: 'fiesta', name: 'Día de las Madres', when: '1 al 10 de mayo', on: fixed(5, 1, 5, 10), hello: '¡Feliz Día de las Madres!', c: ['#be123c', '#9f1239', '#ffe4e6', '#fff1f2', '#fda4af'], top: 'linear-gradient(90deg, #9f1239, #e11d48 55%, #f472b6)', strip: ['#fda4af', '#fff', '#fb7185'], band: () => scatter([(x, y, s) => flower(x, y, 4 * s, '#fda4af'), (x, y, s, r) => heart(x, y, s * 0.8, '#fff', 0.6, r), (x, y, s) => flower(x, y, 3.6 * s, '#fff', '#f43f5e')]) }),
  padre: T({ kind: 'fiesta', name: 'Día del Padre', when: 'la semana del tercer domingo de junio', on: between((y) => addDays(fathersDay(y), -6), fathersDay), hello: '¡Feliz Día del Padre!', c: ['#1e40af', '#1e3a8a', '#dbeafe', '#eff6ff', '#93c5fd'], top: 'linear-gradient(90deg, #172554, #1e40af 60%, #0f766e)', strip: ['#93c5fd', '#facc15', '#fff'], band: () => scatter([(x, y, s) => mustache(x, y, s * 1.2), (x, y, s) => tie(x, y, s * 1.2, '#facc15'), (x, y, s) => star(x, y, 4.5 * s, '#93c5fd')]) }),
  regreso: T({ kind: 'fiesta', name: 'Regreso a clases', when: '17 al 31 de agosto', on: fixed(8, 17, 8, 31), hello: '¡Feliz regreso a clases!', c: ['#4338ca', '#3730a3', '#e0e7ff', '#eef2ff', '#a5b4fc'], top: 'linear-gradient(90deg, #3730a3, #4338ca 55%, #ca8a04)', strip: ['#facc15', '#ef4444', '#38bdf8'], band: () => scatter([(x, y, s, r) => pencil(x, y, s * 1.2, r * 3), (x, y, s) => star(x, y, 4 * s, '#facc15'), (x, y, s, r) => pencil(x, y, s, -r * 3)]) }),
  patrias: T({ kind: 'fiesta', name: 'Fiestas Patrias', when: '1 al 16 de septiembre', on: fixed(9, 1, 9, 16), hello: '¡Viva México!', c: ['#15803d', '#166534', '#dcfce7', '#f0fdf4', '#86efac'], top: 'linear-gradient(90deg, #14532d, #166534 60%, #15803d)', strip: ['#16a34a', '#fff', '#dc2626'], band: () => picado(['#16a34a', '#fff', '#dc2626'], '#fff'), bandSize: '162px 34px' }),
  muertos: T({ kind: 'fiesta', name: 'Día de Muertos', when: '25 de octubre al 2 de noviembre', on: fixed(10, 25, 11, 2), hello: '¡Feliz Día de Muertos!', c: ['#c2410c', '#9a3412', '#ffedd5', '#fff7ed', '#fdba74'], top: 'linear-gradient(90deg, #6b21a8, #c2410c 60%, #ea580c)', strip: ['#f472b6', '#facc15', '#22d3ee', '#c084fc'], band: () => picado(['#f472b6', '#facc15', '#22d3ee', '#a3e635', '#c084fc']), bandSize: '270px 34px' }),
  revolucion: T({ kind: 'fiesta', name: 'Revolución Mexicana', when: '14 al 20 de noviembre', on: fixed(11, 14, 11, 20), hello: '¡Viva la Revolución!', c: ['#854d0e', '#713f12', '#fef3c7', '#fefce8', '#fde047'], top: 'linear-gradient(90deg, #422006, #854d0e 60%, #15803d)', strip: ['#16a34a', '#fff', '#dc2626'], band: () => scatter([(x, y, s) => star(x, y, 5 * s, '#fde047'), (x, y, s) => flagMx(x, y, s), (x, y, s) => mustache(x, y, s * 1.1, '#fde68a')]) }),
  invierno: T({ kind: 'estacion', name: 'Invierno', when: '21 de diciembre al 19 de marzo (cuando no hay otra fiesta)', on: fixed(12, 21, 3, 19), hello: '¡Abríguense bien!', c: ['#075985', '#0c4a6e', '#e0f2fe', '#f0f9ff', '#7dd3fc'], top: 'linear-gradient(90deg, #0c4a6e, #075985 55%, #0284c7)', strip: ['#e0f2fe', '#7dd3fc', '#fff'], band: () => scatter([(x, y, s) => flake(x, y, 7 * s, '#fff', 0.7), (x, y, s) => flake(x, y, 5 * s, '#bae6fd', 0.8)]) }),
  primavera: T({ kind: 'estacion', name: 'Primavera', when: '20 de marzo al 20 de junio (cuando no hay otra fiesta)', on: fixed(3, 20, 6, 20), hello: '¡Llegó la primavera!', c: ['#7e22ce', '#6b21a8', '#f3e8ff', '#faf5ff', '#d8b4fe'], top: 'linear-gradient(90deg, #6b21a8, #9333ea 55%, #c084fc)', strip: ['#d8b4fe', '#a3e635', '#f9a8d4'], band: () => scatter([(x, y, s) => flower(x, y, 4 * s, '#d8b4fe'), (x, y, s) => flower(x, y, 3.4 * s, '#f9a8d4'), (x, y, s, r) => leaf(x, y, s * 0.8, '#a3e635', r * 4)]) }),
  verano: T({ kind: 'estacion', name: 'Verano', when: '21 de junio al 22 de septiembre (cuando no hay otra fiesta)', on: fixed(6, 21, 9, 22), hello: '¡Feliz verano!', c: ['#0369a1', '#075985', '#e0f2fe', '#f0f9ff', '#7dd3fc'], top: 'linear-gradient(90deg, #075985, #0284c7 55%, #f59e0b)', strip: ['#fde047', '#38bdf8', '#fff'], band: () => scatter([(x, y, s) => sun(x, y, s), (x, y, s) => wave(x, y, s), (x, y, s) => wave(x, y, s * 0.8)]) }),
  otono: T({ kind: 'estacion', name: 'Otoño', when: '23 de septiembre al 30 de noviembre (cuando no hay otra fiesta)', on: fixed(9, 23, 11, 30), hello: '¡Llegó el otoño!', c: ['#9a3412', '#7c2d12', '#ffedd5', '#fff7ed', '#fdba74'], top: 'linear-gradient(90deg, #7c2d12, #9a3412 55%, #ca8a04)', strip: ['#f97316', '#facc15', '#dc2626'], band: () => scatter([(x, y, s, r) => leaf(x, y, s, '#f97316', r * 5), (x, y, s, r) => leaf(x, y, s * 0.9, '#facc15', -r * 4), (x, y, s, r) => leaf(x, y, s * 0.8, '#dc2626', r * 3)]) }),
};
// Lo que toca hoy: primero las fiestas, luego la estación
export function seasonTheme(d = new Date()) {
  const keys = Object.keys(THEMES);
  return keys.find((k) => THEMES[k].kind === 'fiesta' && THEMES[k].on(d)) || keys.find((k) => THEMES[k].kind === 'estacion' && THEMES[k].on(d)) || '';
}
const dataUri = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
const bandCache = {};
// Variables CSS del tema (se ponen en <body>)
export function themeVars(key) {
  const t = THEMES[key];
  if (!t) return null;
  const [p, d, l, xl, ring] = t.c;
  const s = t.strip || [p, l, d];
  const strip = `repeating-linear-gradient(90deg, ${s.map((c, i) => `${c} ${i * 16}px ${(i + 1) * 16}px`).join(', ')})`;
  bandCache[key] ||= dataUri(t.band());
  return { '--primary': p, '--primary-d': d, '--primary-l': l, '--primary-xl': xl, '--primary-ring': ring, '--top-bg': t.top, '--band': bandCache[key], '--band-size': t.bandSize || '240px 48px', '--strip': strip };
}
export const THEME_VAR_NAMES = ['--primary', '--primary-d', '--primary-l', '--primary-xl', '--primary-ring', '--top-bg', '--band', '--band-size', '--strip'];

// Capibara feliz en su caja registradora, con palomita: se muestra al registrar una venta, cerrar la caja o
// registrar una devolución. Se viste con los accesorios del tema (los mismos del personaje: gorro, sombrero,
// lentes, bigote…). Esos accesorios están dibujados para el personaje chico (cabeza en x 28–92, y 46–107);
// aquí se escalan a la cabeza grande (x 126–386, y 92–300).
const REG_S = 260 / 64;
const REG_T = `translate(${(126 - 28 * REG_S).toFixed(2)} ${(92 - 46 * REG_S).toFixed(2)}) scale(${REG_S})`;
// Cabeza grande del capibara feliz (con los accesorios del tema); la usan la caja registradora y el portapapeles
function bigCapyHead(themeKey = '') {
  const acc = (themeKey && MASCOT_CAPIBARA[themeKey]) || {};
  const big = (svg) => (svg ? `<g transform="${REG_T}">${svg}</g>` : '');
  const eyes = acc.eyes ? big(acc.eyes) : '<path d="M186 184Q206 162 226 184M286 184Q306 162 326 184" stroke="#2b1a0d" stroke-width="10" fill="none" stroke-linecap="round"/>';
  const mouth = acc.mouth ? big(acc.mouth) : '<path d="M222 252Q256 296 290 252Z" fill="#7f1d1d" stroke="#2b1a0d" stroke-width="7" stroke-linejoin="round"/><path d="M238 266Q256 282 274 266" fill="#fb7185"/>';
  return `<g class="sd-capy">
    ${big(acc.back)}
    <ellipse cx="160" cy="104" rx="28" ry="21" fill="${FUR_D}" stroke="${INK}" stroke-width="9"/>
    <ellipse cx="352" cy="104" rx="28" ry="21" fill="${FUR_D}" stroke="${INK}" stroke-width="9"/>
    <path d="M176 92H336Q386 92 386 150V300H126V150Q126 92 176 92Z" fill="${FUR}" stroke="${INK}" stroke-width="10" stroke-linejoin="round"/>
    <path d="M150 118Q256 100 362 118" stroke="${FUR_D}" stroke-width="9" fill="none" stroke-linecap="round" stroke-opacity=".55"/>
    <ellipse cx="160" cy="222" rx="24" ry="14" fill="${acc.blush || '#f08a7a'}" fill-opacity=".85"/>
    <ellipse cx="352" cy="222" rx="24" ry="14" fill="${acc.blush || '#f08a7a'}" fill-opacity=".85"/>
    ${eyes}
    <rect x="180" y="200" width="152" height="104" rx="46" fill="${SNOUT}"/>
    <path d="M216 212Q256 198 296 212Q296 232 256 234Q216 232 216 212Z" fill="#2b1a0d"/>
    <path d="M238 214V224M274 214V224" stroke="#8a5a3a" stroke-width="6" stroke-linecap="round"/>
    ${mouth}
    ${big(acc.front)}
  </g>`;
}
const checkBadge = `<g class="sd-check">
    <circle cx="438" cy="402" r="70" fill="#16a34a" stroke="#fff" stroke-width="12"/>
    <path d="M404 404L427 427L474 380" stroke="#fff" stroke-width="18" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`;
// Con diferencias en el conteo: insignia ámbar con "!" (la existencia ya se ajustó, pero hubo que corregir)
const warnBadge = `<g class="sd-check">
    <circle cx="438" cy="402" r="70" fill="#f59e0b" stroke="#fff" stroke-width="12"/>
    <path d="M438 362V412" stroke="#fff" stroke-width="20" stroke-linecap="round"/><circle cx="438" cy="440" r="11" fill="#fff"/>
  </g>`;
export function registerSVG(themeKey = '', cls = '') {
  // Lienzo más alto que ancho (empieza en y = -76) para que quepan los gorros, globos y orejas de los temas
  return `<svg class="${cls}" viewBox="0 -76 512 588" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <ellipse cx="256" cy="470" rx="190" ry="16" fill="#000" fill-opacity=".12"/>
  ${bigCapyHead(themeKey)}
  <path d="M104 296H408L436 446Q438 458 426 458H86Q74 458 76 446Z" fill="#fbbf24" stroke="#92400e" stroke-width="10" stroke-linejoin="round"/>
  <rect x="80" y="414" width="352" height="44" rx="10" fill="#f59e0b" stroke="#92400e" stroke-width="10"/>
  <rect x="226" y="430" width="60" height="12" rx="6" fill="#92400e"/>
  <g fill="#fff7ed" stroke="#b45309" stroke-width="4">
    <rect x="236" y="320" width="34" height="24" rx="6"/><rect x="280" y="320" width="34" height="24" rx="6"/><rect x="324" y="320" width="34" height="24" rx="6"/>
    <rect x="240" y="354" width="34" height="24" rx="6"/><rect x="284" y="354" width="34" height="24" rx="6"/><rect x="328" y="354" width="34" height="24" rx="6"/>
  </g>
  <rect x="368" y="320" width="34" height="58" rx="6" fill="#16a34a" stroke="#14532d" stroke-width="4"/>
  <rect x="112" y="314" width="108" height="62" rx="10" fill="#1f2937" stroke="#92400e" stroke-width="8"/>
  <path d="M168 326v40M178 334q-10-8-20 0q-6 8 4 12l12 4q10 4 4 12q-10 8-20 0" stroke="#4ade80" stroke-width="6" fill="none" stroke-linecap="round"/>
  <ellipse cx="196" cy="298" rx="34" ry="20" fill="${FUR_D}" stroke="${INK}" stroke-width="8"/>
  <ellipse cx="316" cy="298" rx="34" ry="20" fill="${FUR_D}" stroke="${INK}" stroke-width="8"/>
  <path d="M184 292v10M196 290v12M208 292v10M304 292v10M316 290v12M328 292v10" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>
  </g>
  ${checkBadge}
</svg>`;
}
// Conteo guardado: el mismo capibara sosteniendo un portapapeles con su lista palomeada.
// ok = todo cuadró (palomita verde); si hubo diferencias, insignia ámbar.
export function countSVG(themeKey = '', cls = '', ok = true) {
  const row = (y) => `<rect x="190" y="${y - 15}" width="30" height="30" rx="7" fill="#fff" stroke="#16a34a" stroke-width="5"/>
    <path d="M196 ${y}l7 7l12 -14" stroke="#16a34a" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M236 ${y}H330" stroke="#a8a29e" stroke-width="9" stroke-linecap="round"/>`;
  return `<svg class="${cls}" viewBox="0 -76 512 588" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <ellipse cx="256" cy="486" rx="170" ry="14" fill="#000" fill-opacity=".12"/>
  ${bigCapyHead(themeKey)}
  <rect x="146" y="300" width="220" height="176" rx="18" fill="#c2763a" stroke="#7c3f14" stroke-width="10"/>
  <rect x="168" y="326" width="176" height="134" rx="8" fill="#fffbeb" stroke="#d6d3d1" stroke-width="4"/>
  ${row(354)}${row(392)}${row(430)}
  <rect x="216" y="284" width="80" height="34" rx="10" fill="#cbd5e1" stroke="#475569" stroke-width="8"/>
  <circle cx="256" cy="300" r="7" fill="#475569"/>
  <ellipse cx="160" cy="318" rx="32" ry="20" fill="${FUR_D}" stroke="${INK}" stroke-width="8"/>
  <ellipse cx="352" cy="318" rx="32" ry="20" fill="${FUR_D}" stroke="${INK}" stroke-width="8"/>
  <path d="M148 312v10M160 310v12M172 312v10M340 312v10M352 310v12M364 312v10" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>
  ${ok ? checkBadge : warnBadge}
</svg>`;
}
// Mercancía recibida: el mismo capibara cargando una caja de cartón (orden de compra recibida)
export function boxSVG(themeKey = '', cls = '') {
  return `<svg class="${cls}" viewBox="0 -76 512 588" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <ellipse cx="256" cy="502" rx="170" ry="12" fill="#000" fill-opacity=".12"/>
  ${bigCapyHead(themeKey)}
  <g transform="translate(20.5 60) scale(.92)">
  <path d="M112 292L148 258H364L400 292Z" fill="#e0b07a" stroke="#7c4a1e" stroke-width="10" stroke-linejoin="round"/>
  <rect x="112" y="292" width="288" height="188" rx="8" fill="#d4a06a" stroke="#7c4a1e" stroke-width="10"/>
  <path d="M112 292H400" stroke="#7c4a1e" stroke-width="10"/>
  <rect x="232" y="292" width="48" height="188" fill="#f3d9a4" stroke="#b9853f" stroke-width="4"/>
  <rect x="300" y="390" width="78" height="54" rx="6" fill="#fffbeb" stroke="#b9853f" stroke-width="4"/>
  <path d="M312 406H366M312 418H354M312 430H360" stroke="#a8a29e" stroke-width="5" stroke-linecap="round"/>
  <g stroke="#7c4a1e" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <path d="M150 360V326M138 338L150 326L162 338"/><path d="M190 360V326M178 338L190 326L202 338"/>
  </g>
  <ellipse cx="140" cy="300" rx="32" ry="20" fill="${FUR_D}" stroke="${INK}" stroke-width="8"/>
  <ellipse cx="372" cy="300" rx="32" ry="20" fill="${FUR_D}" stroke="${INK}" stroke-width="8"/>
  <path d="M128 294v10M140 292v12M152 294v10M360 294v10M372 292v12M384 294v10" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>
  </g>
  ${checkBadge}
</svg>`;
}
