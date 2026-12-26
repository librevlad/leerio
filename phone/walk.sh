#!/bin/bash
# Emulator: the build of 27 November with data -> copy -> foreign signature refused -> 616 over it -> nothing lost; and the way back
set -u; export SERIAL=emulator-5554; A="adb -s $SERIAL"; P=com.leerio.app; O=/tmp/out; C="python3 phone/leerio_copy.py"
start() { $A shell am start -n $P/.MainActivity >/dev/null; sleep "${1:-12}"; }
grant() { $A shell pm grant $P android.permission.READ_MEDIA_AUDIO; $A shell pm grant $P android.permission.POST_NOTIFICATIONS 2>/dev/null; true; }
for d in 'Кабейн Оливия - Харизма' 'Трейси Брайан - Нет оправданий!' "O'Reilly - Ёжик в тумане й"; do
  for n in 1 2 10; do mkdir -p "/tmp/a/$d"; cp app/e2e/test-audio.mp3 "/tmp/a/$d/$n.mp3"; done; done
$A shell mkdir -p /sdcard/Audiobooks; $A push /tmp/a/. /sdcard/Audiobooks/ | tail -1; $A shell "ls /sdcard/Audiobooks"
echo "== old"; $A install -r /tmp/old.apk; grant; start; $C seed phone/seed.js; sleep 12; $A shell am force-stop $P; start; $A exec-out screencap -p > $O/1-old.png
echo "== look"; STEADY=1 bash phone/look.sh
echo "== copy"; bash phone/backup.sh /tmp/copy; cp /tmp/copy/before.json $O/
echo "== foreign signature"; $A install -r /tmp/foreign.apk
start; $C dump /tmp/x1.json; $C compare /tmp/copy/before.json /tmp/x1.json; $A shell am force-stop $P
echo "== release 616 with the key of the old one"; $A install -r /tmp/new-release.apk; start 15; $A exec-out screencap -p > $O/2-release.png
$A shell uiautomator dump /sdcard/u.xml >/dev/null; $A shell cat /sdcard/u.xml | grep -oE '(text|content-desc)="[^"]+"' | sort -u | head -60 > $O/2-release-texts.txt
$A shell dumpsys package $P | grep -E 'versionCode|versionName'; $A logcat -d -t 400 | grep -iE 'FATAL|AndroidRuntime' | head
echo "== same code, debuggable, to read the data"; $A install -r /tmp/new-debug.apk; start 15; $C dump $O/after.json; $C compare /tmp/copy/before.json $O/after.json
$A shell am force-stop $P; start; $C dump $O/after2.json; echo "second start"; $C compare /tmp/copy/before.json $O/after2.json; $A exec-out screencap -p > $O/3-new.png
echo "== way back"; $A uninstall $P; $A install /tmp/copy/old.apk; grant; start 6; bash phone/restore.sh /tmp/copy; start; $C dump /tmp/back.json; $C compare /tmp/copy/before.json /tmp/back.json; $A exec-out screencap -p > $O/4-back.png
