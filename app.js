import { clean, parseGPX, summary } from './track.js';
import { draw, frame, place, profile, resort } from './view.js';

const $ = id => document.getElementById(id);
const kmh = v => Math.round(v * 3.6);
const clock = ms => {
  const s = Math.max(0, Math.round(ms / 1000)), h = s / 3600 | 0, m = String((s / 60 | 0) % 60);
  return (h ? `${h}:${m.padStart(2, '0')}` : m) + ':' + String(s % 60).padStart(2, '0');
};
const day = t => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const hour = t => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

// ---------- storage: every GPS fix is written as it arrives, so a dead battery loses nothing ----------
const db = await new Promise((ok, no) => {
  const r = indexedDB.open('firstline', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('rides', { keyPath: 'id' });
    r.result.createObjectStore('fixes', { keyPath: ['ride', 't'] });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
}).catch(() => { document.body.textContent = 'This browser is blocking storage, so rides cannot be saved. Turn off private browsing and reload.'; throw new Error('no storage'); });

const store = (names, mode, work) => new Promise((ok, no) => {
  const tx = db.transaction(names, mode), req = work(tx);
  tx.oncomplete = () => ok(req?.result);
  tx.onerror = tx.onabort = () => no(tx.error);
});
const fixesOf = id => IDBKeyRange.bound([id, 0], [id, Infinity]);
const getRides = () => store('rides', 'readonly', tx => tx.objectStore('rides').getAll());
const getFixes = id => store('fixes', 'readonly', tx => tx.objectStore('fixes').getAll(fixesOf(id)));
const putRide = r => store('rides', 'readwrite', tx => tx.objectStore('rides').put(r));

async function closeRide(id) {
  const raw = await getFixes(id), { runs, all } = summary(clean(raw));
  if (!raw.length) { await dropRide(id); return false; }
  await putRide({ id, done: true, runs: runs.length, top: all?.top ?? 0, drop: all?.drop ?? null, weak: !all });
  return true;
}
const dropRide = id => store(['rides', 'fixes'], 'readwrite', tx => { tx.objectStore('rides').delete(id); tx.objectStore('fixes').delete(fixesOf(id)); });

// ---------- recording ----------
let rec = null; // { id, seg, on, before, since, top, recent, lastFix }
let watch = null, wake = null;

// Inside the iPhone app (ios/main.swift) the phone records and saves the fixes itself, because this page freezes while the phone is locked.
// The page collects them once a second, or all at once after unlocking.
const phone = window.webkit?.messageHandlers?.phone;
const ask = (what, more) => phone.postMessage({ what, ...more });
let collecting = null;
function collect() {
  return collecting ??= (async () => {
    for (;;) {
      const { fixes, blocked } = JSON.parse(await ask('fixes'));
      if (fixes.length) {
        await saveFixes(fixes);
        await ask('saved', { count: fixes.length }); // only now may the phone forget them
        if (rec?.on) onFixes(fixes.filter(p => p.ride === rec.id && p.seg === rec.seg));
      }
      if (blocked && rec?.on) noAccess();
      if (!fixes.length) return;
    }
  })().catch(() => warn('Could not save. Your phone storage may be full.')).finally(() => { collecting = null; });
}
const saveFixes = list => store('fixes', 'readwrite', tx => { for (const p of list) tx.objectStore('fixes').put(p); });

async function keepAwake() {
  if (phone || !rec?.on || document.visibilityState !== 'visible' || (wake && !wake.released)) return;
  try { wake = await navigator.wakeLock.request('screen'); } catch { wake = null; }
  if (!wake) warn('Your phone will not keep the screen on. Set auto-lock to Never while you ride, or tracking stops.');
}
const warn = text => { $('warn').textContent = text; };

function noAccess() {
  warn('Location is blocked. Allow it for Firstline in your phone settings, then press Pause and Resume.');
  $('gps').textContent = 'No location access';
}

function listen() {
  if (phone) return ask('start', { ride: rec.id, seg: rec.seg });
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = navigator.geolocation.watchPosition(onFix, e => {
    if (e.code === 1) noAccess();
    else $('gps').textContent = 'No GPS signal';
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}

function onFix({ coords: c }) {
  if (!rec?.on) return;
  const p = { ride: rec.id, t: Date.now(), lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude, spd: c.speed, seg: rec.seg };
  saveFixes([p]).catch(() => warn('Could not save. Your phone storage may be full.'));
  onFixes([p]);
}

function onFixes(list) {
  if (!list.length) return;
  const p = list.at(-1), acc = Math.round(p.acc);
  rec.lastFix = p.t;
  $('gps').textContent = acc <= 40 ? `GPS good to ${acc} m` : `Weak GPS, good to ${acc} m`;
  if (acc > 1000) warn('Location is only approximate. Turn on Precise Location for Firstline in your phone settings.');
  const good = clean([...rec.recent, ...list]).filter(q => q.t >= list[0].t), now = good.at(-1);
  rec.recent = [...rec.recent, ...list].slice(-5);
  if (!now) return;
  rec.lastGood = now.t;
  rec.top = good.reduce((top, q) => Math.max(top, q.v), rec.top);
  if (now.t === p.t) $('speed').textContent = kmh(now.v);
  $('top').textContent = kmh(rec.top);
}

function tick() {
  if (!rec) return;
  if (phone && rec.on) collect();
  if (wake?.released) keepAwake(); // the phone can drop it at any time
  $('time').textContent = clock(rec.before + (rec.on ? Date.now() - rec.since : 0));
  if (rec.on && Date.now() - rec.lastGood > 5000) $('speed').textContent = '–'; // never leave an old speed on screen
  if (rec.on && rec.lastFix && Date.now() - rec.lastFix > 10000) $('gps').textContent = `Last GPS fix ${Math.round((Date.now() - rec.lastFix) / 1000)} s ago`;
}
setInterval(tick, 1000);

function setRiding(on) {
  if (on && !rec.on) { rec.on = true; rec.since = Date.now(); rec.recent = []; listen(); keepAwake(); }
  if (!on && rec.on) { rec.on = false; rec.before += Date.now() - rec.since; wake?.release(); wake = null; $('speed').textContent = 0; if (phone) ask('stop'); else navigator.geolocation.clearWatch(watch); watch = null; }
  $('riding').hidden = !on; $('paused').hidden = on;
  if (!on) $('gps').textContent = 'Paused';
  tick();
}

function beginRide(id, seg, before, top) {
  rec = { id, seg, on: false, before, since: 0, top, recent: [], lastFix: 0, lastGood: 0 };
  warn(''); $('gps').textContent = 'Waiting for GPS'; $('speed').textContent = 0; $('top').textContent = kmh(top);
  setRiding(true);
  route();
}

async function continueRide(id, seg) {
  const raw = await getFixes(id), last = raw.at(-1);
  beginRide(id, seg ?? (last?.seg ?? -1) + 1, last ? last.t - id : 0, summary(clean(raw)).all?.top ?? 0);
}

$('start').onclick = async () => {
  if (!phone && (!isSecureContext || !navigator.geolocation)) return alert('Location only works when Firstline is opened from its https address.');
  const id = Date.now();
  await putRide({ id, done: false });
  beginRide(id, 0, 0, 0);
};
$('pause').onclick = () => setRiding(false);
$('resume').onclick = () => { rec.seg++; warn(''); $('gps').textContent = 'Waiting for GPS'; setRiding(true); };
$('finish').onclick = async () => {
  if (phone) { await collecting; await collect(); }
  const { id } = rec, kept = await closeRide(id);
  rec = null;
  if (!kept) alert('No GPS signal was recorded, so there is nothing to save.');
  go(kept ? `#${id}` : '#');
};
document.addEventListener('visibilitychange', () => {
  if (phone) return tick();
  if (!rec?.on) return;
  if (document.visibilityState === 'hidden') { rec.hiddenAt = Date.now(); return; }
  const away = Date.now() - (rec.hiddenAt ?? Date.now());
  if (away > 15000) warn(`Tracking stopped for ${clock(away)} while the screen was off or another app was open.`);
  listen(); keepAwake(); // phones drop both when the page is hidden
});

let hold;
$('pocket').onclick = () => { $('dark').hidden = false; };
const letGo = () => { clearTimeout(hold); $('unlock').textContent = 'Hold to unlock'; };
$('unlock').onpointerdown = () => { $('unlock').textContent = 'Keep holding'; hold = setTimeout(() => { letGo(); $('dark').hidden = true; }, 1500); };
$('unlock').onpointerup = $('unlock').onpointerleave = $('unlock').onpointercancel = letGo;
$('unlock').onkeydown = e => { if (e.key === 'Enter') $('dark').hidden = true; };
$('dark').oncontextmenu = e => e.preventDefault();

// ---------- home ----------
async function showHome() {
  const rides = (await getRides()).reverse(), open = rides.find(r => !r.done), done = rides.filter(r => r.done);
  $('unfinished').hidden = !open;
  if (open) {
    $('unfinishedText').textContent = `Your ride from ${day(open.id)}, ${hour(open.id)} was cut off. Nothing recorded was lost.`;
    $('continueRide').onclick = async () => {
      await continueRide(open.id);
    };
    $('saveRide').onclick = async () => { const kept = await closeRide(open.id); kept ? go(`#${open.id}`) : route(); };
  }
  $('start').disabled = !!open; $('start').parentElement.hidden = !!open;
  $('empty').hidden = rides.length > 0;
  $('rides').replaceChildren(...done.map(r => {
    const li = document.createElement('li'), a = document.createElement('a');
    a.href = `#${r.id}`;
    const add = (tag, text) => { const e = document.createElement(tag); e.textContent = text; a.append(e); };
    add('strong', r.sample ? 'Sample ride' : day(r.id));
    add('strong', r.weak ? 'Weak GPS' : `${kmh(r.top)} km/h`);
    add('span', [r.runs ? `${r.runs} ${r.runs === 1 ? 'run' : 'runs'}` : hour(r.id), r.drop ? `${Math.round(r.drop)} m down` : ''].filter(Boolean).join(', '));
    li.append(a);
    return li;
  }));
  draw($('mountain'), resort);
}

$('add').onclick = () => $('file').click();
$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = ''; // so the same file can be picked again
  if (!file) return;
  $('add').disabled = true;
  try {
    const raw = parseGPX(await file.text());
    if (raw.length < 2) return alert('No ride found in that file. Pick the .gpx file you saved from Open GPX Tracker.');
    const id = raw[0].t; // the start time, so adding the same file twice keeps one ride
    await store(['fixes'], 'readwrite', tx => { for (const p of raw) tx.objectStore('fixes').put({ ...p, ride: id }); });
    await closeRide(id);
    go(`#${id}`);
  } catch { alert('Could not add that file. Your phone storage may be full.'); } finally { $('add').disabled = false; }
};

$('sample').onclick = async () => {
  const { sampleRide } = await import('./sample.js');
  const id = Date.now(), raw = sampleRide(id - 3600e3);
  await store(['fixes'], 'readwrite', tx => { for (const p of raw) tx.objectStore('fixes').put({ ...p, ride: id }); });
  await closeRide(id);
  await putRide({ ...(await getRides()).find(r => r.id === id), sample: true });
  go(`#${id}`);
};

// ---------- replay ----------
let show = null; // { part, cam, t, turn, playing }

async function showRide(id) {
  const ride = (await getRides()).find(r => r.id === id), pts = clean(await getFixes(id));
  if (!ride) return go('#');
  if (!pts.length) { if (confirm('GPS was too weak to replay this ride. Delete it?')) await dropRide(id); return go('#'); }
  const { runs, all } = summary(pts);
  $('title').textContent = ride.sample ? 'Sample ride' : day(id);
  $('remove').onclick = async () => { if (confirm('Delete this ride? This cannot be undone.')) { await dropRide(id); go('#'); } };
  const choices = [{ name: 'Whole day', from: 0, to: pts.length - 1, ...all }, ...runs.map((r, i) => ({ name: `Run ${i + 1}`, ...r }))];
  const pick = n => {
    const ch = choices[n], part = pts.slice(ch.from, ch.to + 1);
    show = { part, cam: frame(part.map(place)), t: part.at(-1).t, turn: 0, playing: false };
    [...$('legs').children].forEach((b, i) => b.setAttribute('aria-pressed', i === n));
    $('numbers').replaceChildren(...[
      ['Top speed', `${kmh(ch.top)} km/h`], ['Height drop', ch.drop === null ? 'Unknown' : `${Math.round(ch.drop)} m`],
      [n || !runs.length ? 'Distance' : 'Distance on runs', `${(ch.distance / 1000).toFixed(2)} km`], ['Time', clock(ch.ms)],
    ].map(([k, v]) => {
      const d = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = k; dd.textContent = v; d.append(dt, dd);
      return d;
    }));
    paint();
  };
  $('legs').replaceChildren(...choices.map((ch, i) => { const b = document.createElement('button'); b.textContent = ch.name; b.onclick = () => pick(i); return b; }));
  $('legs').hidden = !runs.length;
  pick(runs.length ? 1 : 0);
}

function paint() {
  const { part, cam, t, turn, playing } = show, t0 = part[0].t, span = part.at(-1).t - t0 || 1;
  let lo = 0, hi = part.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; part[m].t <= t ? lo = m : hi = m - 1; }
  const a = part[lo], b = part[lo + 1];
  let here = a;
  if (b && b.seg === a.seg) {
    const f = (t - a.t) / (b.t - a.t), mix = k => a[k] + (b[k] - a[k]) * f;
    here = { lat: mix('lat'), lon: mix('lon'), v: mix('v'), ele: a.ele === null ? null : mix('ele') };
  }
  const done = (t - t0) / span, drift = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : (done - 1) * 0.7;
  draw($('replay'), cam, turn + drift, part, lo, here);
  profile($('profile'), part, done);
  $('seek').value = done * 1000;
  $('seek').setAttribute('aria-valuetext', `${clock(t - t0)}, ${kmh(here.v)} km/h`);
  $('atSpeed').textContent = kmh(here.v);
  $('play').textContent = playing ? 'Pause' : 'Play';
}

$('play').onclick = () => {
  const s = show, t0 = s.part[0].t, end = s.part.at(-1).t;
  s.playing = !s.playing;
  if (s.playing && s.t >= end) s.t = t0;
  const rate = Math.max(1, (end - t0) / 25000); // any run replays in 25 s or less
  let prev = performance.now();
  const step = now => {
    if (show !== s || !s.playing) return;
    s.t = Math.min(end, s.t + Math.max(0, now - prev) * rate); prev = now;
    if (s.t >= end) s.playing = false;
    paint();
    requestAnimationFrame(step);
  };
  paint();
  requestAnimationFrame(step);
};
$('seek').oninput = () => { const p = show.part; show.playing = false; show.t = p[0].t + $('seek').value / 1000 * (p.at(-1).t - p[0].t); paint(); };
let grab = null;
$('replay').onpointerdown = e => { grab = { x: e.clientX, turn: show.turn }; $('replay').setPointerCapture(e.pointerId); };
$('replay').onpointermove = e => { if (grab) { show.turn = grab.turn + (e.clientX - grab.x) / 150; if (!show.playing) paint(); } };
$('replay').onpointerup = $('replay').onpointercancel = () => { grab = null; };
$('back').onclick = () => go('#');

// ---------- moving between screens ----------
function go(hash) { if (location.hash === hash || (hash === '#' && !location.hash)) route(); else location.hash = hash; }
async function route() {
  const id = Number(location.hash.slice(1)), name = rec ? 'record' : id ? 'ride' : 'home';
  if (show) show.playing = false;
  for (const m of ['home', 'record', 'ride']) $(m).hidden = m !== name;
  scrollTo(0, 0);
  if (name === 'home') await showHome();
  if (name === 'ride') await showRide(id);
}
addEventListener('hashchange', route);
addEventListener('resize', () => { if (!$('home').hidden) draw($('mountain'), resort); if (!$('ride').hidden && show) paint(); });

$('locked').hidden = $('pocket').hidden = !!phone;
$('lock').hidden = !phone;
$('install').hidden = !!phone || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
navigator.storage?.persist?.().catch(() => {});
if (phone) $('offline').textContent = 'Works offline';
else if ('serviceWorker' in navigator) {
  $('offline').textContent = 'Saving for offline use';
  navigator.serviceWorker.register('./sw.js').catch(() => { if (!navigator.serviceWorker.controller) $('offline').textContent = 'Not saved for offline yet'; });
  navigator.serviceWorker.ready.then(() => { $('offline').textContent = 'Works offline'; });
} else $('offline').textContent = 'This browser cannot work offline';
if (phone) {
  await collect(); // fixes saved while this page was closed
  const { ride, seg } = JSON.parse(await ask('state'));
  if (ride && (await getRides()).some(r => r.id === ride && !r.done)) await continueRide(ride, seg); // iPhones close pages to free memory, but the recording went on
  else if (ride) ask('stop');
}
if (!rec) await route();
