#!/bin/bash
# Emulator: the version before with data, a guest -> the new one over it -> sign-in -> uninstalled, installed, sign-in, scan -> all is back
set -u; export SERIAL=emulator-5554; A="adb -s $SERIAL"; P=com.leerio.app; O=/tmp/out; C="python3 phone/leerio_copy.py"
start() { $A shell am start -n $P/.MainActivity >/dev/null; sleep "${1:-12}"; }
grant() { $A shell pm grant $P android.permission.READ_MEDIA_AUDIO; $A shell pm grant $P android.permission.POST_NOTIFICATIONS 2>/dev/null; true; }
js() { echo "$1" > /tmp/x.js; $C seed /tmp/x.js; }
signin() {
  js "(async()=>{localStorage.setItem('leerio_onboarded','1'); location.href='/login'})()"; sleep 6
  js "(async()=>{const put=(q,v)=>{const e=document.querySelector(q);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,v);e.dispatchEvent(new Event('input',{bubbles:true}))};put('input[type=email]','$LEERIO_ADMIN_EMAIL');put('input[type=password]','$LEERIO_ADMIN_PASSWORD');await new Promise(r=>setTimeout(r,300));document.querySelector('button[type=submit]').click();await new Promise(r=>setTimeout(r,9000));return location.pathname+' '+(document.querySelector('[role=alert]')?.textContent??'')})()"
}
for d in 'Кабейн Оливия - Харизма' 'Трейси Брайан - Нет оправданий!' "O'Reilly - Ёжик в тумане й"; do
  for n in 1 2 10; do mkdir -p "/tmp/a/$d"; cp app/e2e/test-audio.mp3 "/tmp/a/$d/$n.mp3"; done; done
$A shell mkdir -p /sdcard/Audiobooks; $A push /tmp/a/. /sdcard/Audiobooks/ | tail -1
$A reverse tcp:8000 tcp:8000
echo "== the version before, a guest"; $A install -r /tmp/old.apk; grant; start; $C seed phone/seed.js; sleep 12; $A shell am force-stop $P; start; $C dump $O/before.json; $A shell am force-stop $P
echo "== the new one over it"; $A install -r /tmp/new.apk; start; $C dump $O/updated.json; $C compare $O/before.json $O/updated.json
echo "== signed in"; signin; $C dump $O/signed-in.json; $C compare $O/before.json $O/signed-in.json; $A exec-out screencap -p > $O/1-signed-in.png
echo "== uninstalled, installed"; $A shell am force-stop $P; $A uninstall $P; $A install /tmp/new.apk; grant; start; $C dump $O/clean.json
signin; $C dump $O/returned.json; echo "before the scan"; $C compare $O/before.json $O/returned.json
js "(async()=>{location.href='/scan-results'})()"; sleep 12; $A exec-out screencap -p > $O/2-scan.png
js "(async()=>{const b=[...document.querySelectorAll('button')].filter(b=>/Добавить|Додати|Add/.test(b.textContent)).pop();b.click();await new Promise(r=>setTimeout(r,3000));return location.pathname})()"
$C dump $O/again.json; echo "after the scan"; $C compare $O/before.json $O/again.json; $A exec-out screencap -p > $O/3-library.png
js "(async()=>{location.href='/book/'+encodeURIComponent('fs:Трейси Брайан - Нет оправданий!')})()"; sleep 6; $A exec-out screencap -p > $O/4-book.png
$A shell am force-stop $P; start; $C dump $O/again2.json; echo "second start"; $C compare $O/before.json $O/again2.json
echo "== installed once more, listened to for a moment before the sign-in"; $A shell am force-stop $P; $A uninstall $P; $A install /tmp/new.apk; grant; start
js "(async()=>{localStorage.setItem('leerio_onboarded','1'); localStorage.setItem('leerio_locale','ru'); location.href='/scan-results'})()"; sleep 12
js "(async()=>{const b=[...document.querySelectorAll('button')].filter(b=>/Добавить|Додати|Add/.test(b.textContent)).pop();b.click();await new Promise(r=>setTimeout(r,3000));return location.pathname})()"
$A exec-out screencap -p > $O/5-guest.png
js "(async()=>{location.href='/book/'+encodeURIComponent('fs:Трейси Брайан - Нет оправданий!')})()"; sleep 6
js "(async()=>{document.querySelector('button.btn-primary').click();await new Promise(r=>setTimeout(r,4000));return Object.entries(localStorage).filter(([k])=>k.startsWith('leerio_pos_')).map(String).join(' ')})()"
$A shell input keyevent 127; sleep 2; $A shell am force-stop $P; start
signin; sleep 5; $C dump $O/listened.json; $C compare $O/before.json $O/listened.json
js "(async()=>{location.href='/book/'+encodeURIComponent('fs:Трейси Брайан - Нет оправданий!')})()"; sleep 6; $A exec-out screencap -p > $O/6-book.png
js "Object.entries(localStorage).filter(([k])=>k.startsWith('leerio_pos_')).map(String).join(' ')"
$A logcat -d -t 600 | grep -iE 'FATAL|AndroidRuntime' | head
