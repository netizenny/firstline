#!/bin/bash
# Runs the real app in the iPhone simulator on a Mac: records along a Cypress lift, hides the app, kills its page, comes back and checks that no fixes are missing.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$1 id=io.github.netizenny.firstline; mkdir -p "$out"
phone=$(xcrun simctl list devices available -j | python3 -c "import json,sys; print([d['udid'] for r,l in sorted(json.load(sys.stdin)['devices'].items()) if 'iOS' in r for d in l if d['name'].startswith('iPhone')][-1])")
xcrun simctl boot "$phone" & bash ios/build.sh iphonesimulator "$out"; wait $!
xcrun simctl bootstatus "$phone" >/dev/null; xcrun simctl list devices | grep "$phone"
xcrun simctl install "$phone" "$out/Firstline.app"; xcrun simctl privacy "$phone" grant location "$id"
node --input-type=module -e "import {sampleRide} from './sample.js'; console.log(sampleRide(0).filter((_, i) => i % 20 === 0).map(p => p.lat.toFixed(6) + ',' + p.lon.toFixed(6)).filter((p, i, a) => p !== a[i - 1]).join('\n'))" > "$out/path.txt"
xcrun simctl location "$phone" start --speed=15 --interval=1 - < "$out/path.txt"
open_app() { xcrun simctl launch "$phone" "$id" >/dev/null; sleep "${1:-3}"; }
xcrun simctl launch "$phone" com.apple.Preferences >/dev/null; sleep 5 # its slow first start would starve the recorder
open_app 6
docs=$(xcrun simctl get_app_container "$phone" "$id" data)/Documents
ask() { rm -f "$docs/answer.txt"; echo "$1" > "$docs/ask.tmp"; mv "$docs/ask.tmp" "$docs/ask.js"; for _ in $(seq 60); do sleep 0.3; [ -f "$docs/answer.txt" ] && { cat "$docs/answer.txt"; echo; return; }; done; echo "NO ANSWER"; return 1; }
picture() { xcrun simctl io "$phone" screenshot "$out/$1.png" >/dev/null 2>&1; }
see="const t = i => document.getElementById(i).textContent; const db = await new Promise(r => { const q = indexedDB.open('firstline'); q.onsuccess = () => r(q.result); }); const all = await new Promise(r => { const q = db.transaction('fixes').objectStore('fixes').getAll(); q.onsuccess = () => r(q.result); }); db.close(); const gap = Math.max(0, ...all.slice(1).map((p, i) => p.t - all[i].t)); return JSON.stringify({ screen: [...document.querySelectorAll('main')].filter(m => !m.hidden).map(m => m.id).join(), fixes: all.length, seconds: all.length ? (all.at(-1).t - all[0].t) / 1000 : 0, gap: gap / 1000, holes: all.slice(1).map((p, i) => [(all[i].t - all[0].t) / 1000, (p.t - all[i].t) / 1000]).filter(h => h[1] > 1.5), speed: t('speed'), top: t('top'), time: t('time'), gps: t('gps'), warn: t('warn'), offline: t('offline'), last: all.at(-1) });"
check() { python3 - "$1" "$2" "$3" <<'P'
import json, sys
name, d, rule = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
ok = eval(rule, {}, d); print('PASS' if ok else 'FAIL', name, d); sys.exit(not ok)
P
}
failed=0; try() { check "$1" "$(ask "$see")" "$2" || failed=1; }
hide() { xcrun simctl launch "$phone" com.apple.Preferences >/dev/null; }

for _ in $(seq 20); do [ "$(ask "return document.getElementById('offline')?.textContent" || true)" = "Works offline" ] && break; sleep 2; done # a cold test Mac is slow
try "opens" "screen == 'home' and fixes == 0 and offline == 'Works offline'"; picture 1-home
ask "document.getElementById('start').click(); return 'started'"; sleep 12
try "records while open" "screen == 'record' and fixes >= 8 and int(top) > 20"; picture 2-record
echo "hiding at $(date +%s)"; hide; echo "hidden at $(date +%s)"; sleep 40; picture 3-hidden; open_app
try "records while hidden" "screen == 'record' and seconds > 50 and gap < 4"
hide; sleep 3; pkill -9 -f com.apple.WebKit.WebContent || echo "no page process found"; sleep 20; open_app 6
try "survives its page being killed" "screen == 'record' and seconds > 78 and gap < 4"; picture 4-back
xcrun simctl terminate "$phone" "$id"; sleep 1; open_app 5
try "offers a cut-off ride after a crash" "screen == 'home' and seconds > 78"; picture 5-cutoff
ask "document.getElementById('saveRide').click(); await new Promise(r => setTimeout(r, 1500)); return document.getElementById('numbers').innerText"; picture 6-replay
ask "setTimeout(() => document.getElementById('remove').click(), 100); return 'asked to delete'"; sleep 1.5; picture 7-delete
exit $failed
