import { dem, lines } from './map.js';
import { ground, toXY, MX, MY } from './track.js';

const COLOR = { easy: '#2E8B57', mid: '#2F6FC4', hard: '#0E2238', other: '#7C8FA0', lift: '#5B6F82' };
const TILT = 0.55, RISE = Math.sqrt(1 - TILT * TILT) * 1.25;
const RAMP = ['#F4A9C6', '#EC7FAA', '#E3518B', '#D4005A', '#A30045', '#6E002F'];
const trails = lines.map(l => ({ ...l, xyz: l.pts.map(([la, lo]) => [...toXY(la, lo), ground(la, lo)]) }));

export const place = p => [...toXY(p.lat, p.lon), p.ele ?? 0];

export function fit(canvas) {
  const r = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
  const c = canvas.getContext('2d');
  c.setTransform(r, 0, 0, r, 0, 0);
  c.clearRect(0, 0, w, h);
  return [c, w, h];
}

// Camera that frames these [x, y, z] points, looking from the lowest one up to the highest.
export function frame(pts) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let a = pts[0], b = pts[0];
  for (const p of pts) {
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
    if (p[2] < a[2]) a = p;
    if (p[2] > b[2]) b = p;
  }
  const mid = lo.map((v, k) => (v + hi[k]) / 2);
  let r = 120;
  for (const p of pts) r = Math.max(r, Math.hypot(p[0] - mid[0], p[1] - mid[1]));
  return { mid, r, high: hi[2] - lo[2], az: a === b ? 0 : Math.atan2(a[0] - b[0], b[1] - a[1]) + 0.35 };
}

export const resort = frame(trails.flatMap(t => t.xyz));

export function draw(canvas, cam, turn = 0, track = null, upto = Infinity, here = null) {
  const [c, W, H] = fit(canvas);
  if (!W || !H) return;
  const az = cam.az + turn, cos = Math.cos(az), sin = Math.sin(az);
  const k = Math.min(W * 0.46 / cam.r, H * 0.44 / (cam.r * TILT + cam.high / 2 * RISE));
  const px = (x, y, z) => {
    const dx = x - cam.mid[0], dy = y - cam.mid[1];
    return [W / 2 + (dx * cos + dy * sin) * k, H * 0.51 - ((dy * cos - dx * sin) * TILT + (z - cam.mid[2]) * RISE) * k];
  };
  c.lineJoin = c.lineCap = 'round';

  // Snow ridges, far to near. Each one is filled so it hides what is behind it.
  c.fillStyle = '#F2F7FA'; c.strokeStyle = '#B4CAD7'; c.lineWidth = 1;
  const step = 8, reach = H / 2 / (TILT * k) * 1.9;
  for (let v = reach; v > -reach; v -= step / (TILT * k)) {
    const row = [];
    for (let sx = -step; sx <= W + step; sx += step) {
      const u = (sx - W / 2) / k, x = cam.mid[0] + u * cos - v * sin, y = cam.mid[1] + u * sin + v * cos;
      const z = ground(dem.s + y / MY, dem.w + x / MX);
      if (z !== null) row.push([sx, px(x, y, z)[1]]);
    }
    if (row.length < 2) continue;
    c.beginPath();
    row.forEach(p => c.lineTo(...p));
    c.stroke();
    c.lineTo(row.at(-1)[0], row.at(-1)[1] + 70); c.lineTo(row[0][0], row[0][1] + 70);
    c.fill();
  }

  c.globalAlpha = track ? 0.45 : 0.9;
  for (const t of trails) {
    c.strokeStyle = COLOR[t.kind]; c.lineWidth = t.kind === 'lift' ? 1.5 : 2;
    c.setLineDash(t.kind === 'lift' ? [2, 5] : []);
    c.beginPath();
    t.xyz.forEach(p => c.lineTo(...px(...p)));
    c.stroke();
  }
  c.setLineDash([]); c.globalAlpha = 1;
  if (!track) return;

  const every = Math.ceil(track.length / 1500), shown = [];
  for (let i = 0; i < track.length; i += every) shown.push(i);
  if (shown.at(-1) !== track.length - 1) shown.push(track.length - 1);
  const xy = shown.map(i => px(...place(track[i])));
  const paths = RAMP.map(() => new Path2D()), rest = new Path2D();
  const max = Math.max(5, ...shown.map(i => track[i].v));
  for (let n = 1; n < shown.length; n++) {
    const p = track[shown[n]];
    if (p.seg !== track[shown[n - 1]].seg) continue;
    const path = shown[n] <= upto ? paths[Math.min(RAMP.length - 1, p.v / max * RAMP.length | 0)] : rest;
    path.moveTo(...xy[n - 1]); path.lineTo(...xy[n]);
  }
  c.lineWidth = 2; c.strokeStyle = '#E9A9C4'; c.stroke(rest);
  c.lineWidth = 5;
  paths.forEach((p, i) => { c.strokeStyle = RAMP[i]; c.stroke(p); });
  if (here) {
    c.beginPath(); c.arc(...px(...place(here)), 9, 0, 7);
    c.fillStyle = '#0E2238'; c.fill(); c.lineWidth = 3; c.strokeStyle = '#fff'; c.stroke();
  }
}

export function profile(canvas, track, part) {
  const [c, W, H] = fit(canvas), t0 = track[0].t, span = track.at(-1).t - t0 || 1;
  const z = track.map(p => p.ele ?? 0), lo = z.reduce((a, b) => Math.min(a, b)), hi = z.reduce((a, b) => Math.max(a, b));
  const every = Math.ceil(track.length / 400);
  c.beginPath(); c.moveTo(0, H);
  track.forEach((p, i) => { if (i % every === 0 || i === track.length - 1) c.lineTo((p.t - t0) / span * W, H - 3 - (z[i] - lo) / (hi - lo || 1) * (H - 8)); });
  c.lineTo(W, H); c.closePath();
  c.fillStyle = '#C3D5E0'; c.fill();
  c.save(); c.clip(); c.fillStyle = '#D4005A'; c.fillRect(0, 0, W * part, H); c.restore();
}
