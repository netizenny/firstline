import { lines } from './map.js';
import { ground, MX, MY } from './track.js';

// Two made-up laps on Lions Express: lift, run, lift, run. Used by "Try a sample ride" and by the tests.
export function sampleRide(start = Date.now() - 3600e3) {
  let line = lines.find(l => l.name === 'Lions Express Quad').pts;
  if (ground(...line[0]) > ground(...line.at(-1))) line = [...line].reverse();
  const [a, b] = [line[0], line.at(-1)];
  const dx = (b[1] - a[1]) * MX, dy = (b[0] - a[0]) * MY, len = Math.hypot(dx, dy);
  const at = (along, side) => [a[0] + (dy * along + dx / len * side) / MY, a[1] + (dx * along - dy / len * side) / MX];
  const out = [];
  let t = start;
  const add = (lat, lon, spd) => {
    out.push({ t, lat, lon, acc: 6, alt: ground(lat, lon), spd, seg: 0 });
    t += 1000;
  };
  for (const bend of [230, -190]) {
    for (let d = 0; d < len; d += 5) add(...at(d / len, 0), 5);
    for (let i = 0; i < 40; i++) add(...at(1, 0), 0.2);
    let along = 1, last = at(1, 0);
    while (along > 0) {
      const v = 9 + 6 * Math.sin(along * 9 + bend) + 3 * Math.sin(along * 31);
      along = Math.max(0, along - v * 0.8 / len);
      const p = at(along, Math.sin(along * Math.PI) * bend + Math.sin(along * len / 38) * 16 * Math.sin(along * Math.PI));
      add(...p, Math.hypot((p[0] - last[0]) * MY, (p[1] - last[1]) * MX));
      last = p;
    }
    for (let i = 0; i < 30; i++) add(...at(0, 0), 0.1);
  }
  return out;
}
