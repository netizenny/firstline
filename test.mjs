// Run: node test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { clean, legs, stats, summary, ground, dist, parseGPX } from './track.js';
import { sampleRide } from './sample.js';
import { lines } from './map.js';

const raw = sampleRide(1e12);
const day = summary(clean(raw));
assert.deepEqual(legs(clean(raw)).map(l => l.kind), ['lift', 'run', 'lift', 'run']);
assert.equal(day.runs.length, 2);
assert.ok(day.all.top > 12 && day.all.top < 25, `top ${day.all.top}`);
assert.ok(day.runs[0].drop > 200, `drop ${day.runs[0].drop}`);

// GPS noise (about 5 m) must not invent runs
let s = 7; const rnd = () => ((s = s * 16807 % 2147483647) / 2147483647 - 0.5) * 10 / 111320;
assert.equal(summary(clean(raw.map(p => ({ ...p, lat: p.lat + rnd(), lon: p.lon + rnd() })))).runs.length, 2);

// one bad speed reading must not become the top speed
const spike = raw.map(p => ({ ...p })); spike[600].spd = 48;
assert.ok(summary(clean(spike)).all.top < 25);
// one position jump, and one vague fix, are dropped
const jump = raw.map(p => ({ ...p })); jump[600].lat += 0.02; jump[700].acc = 200;
assert.equal(clean(jump).length, raw.length - 2);

// a locked phone leaves a gap: split there, count no distance across it
const gap = clean(raw.filter((_, i) => i < 100 || i > 160));
assert.equal(new Set(gap.map(p => p.seg)).size, 2);
const cut = gap.findIndex(p => p.seg === 1);
assert.equal(stats(gap, cut - 1, cut).distance, 0);
// pausing splits too, standing still without fixes does not
assert.equal(clean(raw.slice(0, 20).map((p, i) => ({ ...p, seg: i > 9 ? 1 : 0 }))).at(-1).seg, 1);
assert.equal(clean([raw[0], { ...raw[0], t: raw[0].t + 6e4 }]).at(-1).seg, 0);

// phone gives no speed: work it out from movement
const noSpeed = summary(clean(raw.map(p => ({ ...p, spd: null }))));
assert.ok(Math.abs(noSpeed.all.top - day.all.top) < 4, `derived ${noSpeed.all.top} vs ${day.all.top}`);

// away from Cypress with no height: still one replayable ride
const flat = Array.from({ length: 60 }, (_, i) => ({ t: i * 1000, lat: 49.2 + i * 2e-5, lon: -123, acc: 5, alt: null, spd: 2.2, seg: 0 }));
const walk = summary(clean(flat));
assert.equal(ground(49.2, -123), null);
assert.equal(walk.runs.length, 0);
assert.equal(walk.all.drop, null);
assert.ok(Math.abs(walk.all.distance - dist(flat[0], flat[59])) < 1);
assert.equal(summary([]).all, null);

// every chairlift at Cypress reads as one lift, even where it crosses a gully
for (const l of lines.filter(l => l.kind === 'lift' && l.name)) {
  const pts = l.pts.map(([lat, lon]) => ({ lat, lon })), up = ground(pts[0].lat, pts[0].lon) < ground(pts.at(-1).lat, pts.at(-1).lon) ? pts : pts.reverse();
  const ride = [];
  for (let i = 1; i < up.length; i++) {
    const n = Math.max(1, Math.round(dist(up[i - 1], up[i]) / 5));
    for (let k = 0; k < n; k++) ride.push({ t: ride.length * 1000, lat: up[i - 1].lat + (up[i].lat - up[i - 1].lat) * k / n, lon: up[i - 1].lon + (up[i].lon - up[i - 1].lon) * k / n, acc: 5, alt: null, spd: 5, seg: 0 });
  }
  const got = legs(clean(ride));
  console.log(l.name, got.map(g => g.kind).join());
  assert.ok(got.every(g => g.kind === 'lift') && got.length <= 1, l.name);
}

// one point outside the height map must not wipe the day's runs
const hole = raw.map(p => ({ ...p })); hole[0] = { ...hole[0], lat: 49.3, alt: null };
assert.equal(summary(clean(hole)).runs.length, 2);

// a GPX file, which has whole-second times and no speed, gives the same runs and top speed as recording here
const gpx = (pts, split) => `<?xml version="1.0"?>\r\n<gpx version="1.1"><wpt lat="49.3" lon="-123.2"><time>2020-01-01T00:00:00Z</time></wpt><trk><trkseg>${pts.map((p, i) => `${i === split ? '</trkseg><trkseg>' : ''}<trkpt lat="${p.lat}" lon="${p.lon}">\r\n<ele>${p.alt}</ele><time>${new Date(p.t).toISOString().slice(0, 19)}Z</time></trkpt>`).join('')}</trkseg></trk></gpx>`;
for (const late of [0, 480, 950, 999]) {
  const shaky = raw.map(p => ({ ...p, t: p.t + late + rnd() * 1.1e6 })); // up to 50 ms either way
  const got = summary(clean(parseGPX(gpx(shaky))));
  assert.equal(got.runs.length, 2);
  assert.ok(Math.abs(got.all.top - day.all.top) < 1, `late ${late}: ${got.all.top} vs ${day.all.top}`);
}
assert.equal(parseGPX(gpx(raw)).length, raw.length); // the waypoint is not part of the track
assert.equal(clean(parseGPX(gpx(raw, 300))).at(-1).seg, 1); // paused in the other app
assert.deepEqual(parseGPX("<trkpt lon='-123.2' lat='49.3'><time>2026-12-22T18:00:00.5Z</time></trkpt>").map(p => [p.lat, p.lon, p.t % 1000, p.alt]), [[49.3, -123.2, 500, null]]);
assert.deepEqual(parseGPX('<trkpt lat="49.3" lon="-123.2"></trkpt> not a ride'), []);

// every shipped file is saved for offline use
const sw = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
for (const f of readdirSync(new URL('.', import.meta.url))) if (/\.(js|css|html|woff2|png|webmanifest)$/.test(f) && f !== 'sw.js') assert.ok(sw.includes(`'./${f}'`), `${f} missing from sw.js`);
console.log('ok', day.runs.map(r => `${(r.top * 3.6).toFixed(0)} km/h, ${r.drop.toFixed(0)} m drop, ${(r.distance / 1000).toFixed(2)} km`));
