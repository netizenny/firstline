import { dem } from './map.js';

const RAD = Math.PI / 180;
export const MY = 111320;
export const MX = MY * Math.cos((dem.s + dem.n) / 2 * RAD);
export const toXY = (lat, lon) => [(lon - dem.w) * MX, (lat - dem.s) * MY];

export function dist(a, b) {
  const k = Math.cos((a.lat + b.lat) / 2 * RAD);
  return Math.hypot((b.lat - a.lat) * MY, (b.lon - a.lon) * MY * k);
}

// Ground height in metres, or null outside the Cypress area.
export function ground(lat, lon) {
  const x = (lon - dem.w) / (dem.e - dem.w) * (dem.cols - 1);
  const y = (dem.n - lat) / (dem.n - dem.s) * (dem.rows - 1);
  if (!(x >= 0 && y >= 0 && x <= dem.cols - 1 && y <= dem.rows - 1)) return null;
  const i = Math.min(x | 0, dem.cols - 2), j = Math.min(y | 0, dem.rows - 2), u = x - i, v = y - j;
  const h = (a, b) => dem.h[b * dem.cols + a];
  return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
}

const median3 = (a, b, c) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

// Raw GPS fixes in, clean points out: { t, lat, lon, ele, v (m/s), seg }. A new seg means "do not join".
export function clean(raw) {
  const out = [];
  let seg = 0, prevSeg;
  for (const p of raw) {
    if (!(p.acc <= 40)) continue;
    const last = out.at(-1);
    let step = 0, dt = 0;
    if (last) {
      dt = (p.t - last.t) / 1000;
      if (dt <= 0) continue;
      step = dist(last, p);
      if (p.seg !== prevSeg || (dt > 15 && step > 40)) seg++;
      else if (step / dt > 50) continue; // 180 km/h: a GPS jump, not a rider
    }
    prevSeg = p.seg;
    let v = p.spd;
    if (!Number.isFinite(v) || v < 0) { // null >= 0 is true, so test the type first
      let k = out.length - 1; // no speed from the phone: use the last few seconds of movement
      while (k > 0 && out[k - 1].seg === seg && p.t - out[k].t < 3000) k--;
      v = out[k]?.seg === seg ? dist(out[k], p) / ((p.t - out[k].t) / 1000) : 0;
    }
    out.push({ t: p.t, lat: p.lat, lon: p.lon, ele: ground(p.lat, p.lon) ?? p.alt ?? null, v, seg });
  }
  const v = out.map(p => p.v), e = out.map(p => p.ele);
  const same = (i, j) => out[j]?.seg === out[i].seg;
  out.forEach((p, i) => {
    if (same(i, i - 1) && same(i, i + 1)) p.v = median3(v[i - 1], v[i], v[i + 1]);
    else p.v = Math.min(v[i], same(i, i - 1) ? v[i - 1] : same(i, i + 1) ? v[i + 1] : v[i]);
    if (e[i] === null) return;
    let sum = 0, n = 0;
    for (let j = i - 2; j <= i + 2; j++) if (same(i, j) && e[j] !== null) { sum += e[j]; n++; }
    p.ele = sum / n;
  });
  // a few points without height borrow the nearest known one
  for (let i = 1; i < out.length; i++) out[i].ele ??= out[i - 1].ele;
  for (let i = out.length - 2; i >= 0; i--) out[i].ele ??= out[i + 1].ele;
  return out;
}

// Splits a day at every height reversal over 25 m. Down is a run, up is a lift.
export function legs(pts, min = 25) {
  if (pts.length < 2 || pts[0].ele === null) return [];
  const turns = [0];
  let lo = 0, hi = 0, dir = 0;
  for (let i = 1; i < pts.length; i++) {
    const e = pts[i].ele;
    if (e >= pts[hi].ele) hi = i;
    if (e <= pts[lo].ele) lo = i;
    if (dir >= 0 && pts[hi].ele - e > min) { if (dir || hi) turns.push(hi); dir = -1; lo = i; }
    else if (dir <= 0 && e - pts[lo].ele > min) { if (dir || lo) turns.push(lo); dir = 1; hi = i; }
  }
  if (!dir) return [];
  turns.push(dir > 0 ? hi : lo);
  const out = [];
  for (let k = 1; k < turns.length; k++) {
    let from = turns[k - 1], to = turns[k];
    const kind = pts[to].ele < pts[from].ele ? 'run' : 'lift';
    if (Math.abs(pts[to].ele - pts[from].ele) <= min) continue;
    while (from < to - 1 && pts[from].v < 1) from++; // trim standing around at both ends
    while (to > from + 1 && pts[to].v < 1) to--;
    out.push({ kind, from, to });
  }
  return out;
}

export function stats(pts, from, to) {
  let distance = 0, top = 0;
  for (let i = from; i <= to; i++) {
    top = Math.max(top, pts[i].v);
    if (i > from && pts[i].seg === pts[i - 1].seg && pts[i].v > 0.7) distance += dist(pts[i - 1], pts[i]);
  }
  const drop = pts[from].ele === null || pts[to].ele === null ? null : Math.max(0, pts[from].ele - pts[to].ele);
  return { distance, top, drop, ms: pts[to].t - pts[from].t };
}

// Totals count runs only, so lift rides never inflate them.
export function summary(pts) {
  const runs = legs(pts).filter(l => l.kind === 'run').map(l => ({ ...l, ...stats(pts, l.from, l.to) }));
  if (!pts.length) return { runs, all: null };
  const all = stats(pts, 0, pts.length - 1);
  if (runs.length) {
    all.distance = runs.reduce((s, r) => s + r.distance, 0);
    all.drop = runs.reduce((s, r) => s + r.drop, 0);
    all.top = Math.max(...runs.map(r => r.top));
  }
  return { runs, all };
}

// Reads a ride recorded by another app. Points without a time cannot be replayed, so they are left out.
export function parseGPX(text) {
  const pts = [];
  let seg = -1;
  for (const [tag, attrs, body] of text.matchAll(/<trkseg\b|<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/g)) {
    if (attrs === undefined) { seg++; continue; }
    const attr = k => parseFloat(attrs.match(new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)`))?.[1]);
    const inner = k => body.match(new RegExp(`<${k}>\\s*([^<]+)`))?.[1];
    const alt = parseFloat(inner('ele')), p = { t: Date.parse(inner('time')), lat: attr('lat'), lon: attr('lon'), acc: 0, alt: Number.isFinite(alt) ? alt : null, spd: null, seg };
    if (Number.isFinite(p.t + p.lat + p.lon)) pts.push(p);
  }
  if (pts.some(p => p.t % 1000)) return pts;
  // Times cut to whole seconds make 1 s steps look like 0 or 2 s and invent high speeds. Averaging the neighbours restores the spacing.
  const joined = i => pts[i]?.seg === pts[i + 1]?.seg && pts[i + 1].t - pts[i].t <= 2000;
  return pts.map((p, i) => {
    let n = 0, sum = p.t;
    while (n < 8 && i - n > 0 && i + n < pts.length - 1 && joined(i - n - 1) && joined(i + n)) { n++; sum += pts[i - n].t + pts[i + n].t; }
    return { ...p, t: Math.round(sum / (2 * n + 1)) };
  });
}
