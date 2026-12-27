set -u; export SERIAL=emulator-5554; A="adb -s $SERIAL"; P=com.leerio.app; G=com.google.android.projection.gearhead; O=/tmp/out
car() { $A logcat -c; $A shell am force-stop $1; $A shell am start -n $1/com.car.Car >/dev/null; sleep ${2:-18}; $A logcat -d -s FAKECAR:I | grep FAKECAR | sed 's/.*FAKECAR *: //'; $A exec-out screencap -p > "$O/$3.png"; }
$A install /tmp/gearhead.apk; $A install /tmp/other.apk
$A shell cmd notification allow_listener $G/com.car.L; $A shell cmd notification allow_listener com.other.player/com.car.L; sleep 2
echo "== main as it was, clean install"; $A install /tmp/old.apk; car $G 14 old; $A uninstall $P
echo "== new, clean install, never opened, no sign-in"; $A install /tmp/new.apk; car $G 18 guest
$A shell dumpsys media_session | grep -A3 "leerio" | head -20; $A shell dumpsys audio | grep -i "leerio" | tail -3
echo "== another trusted app"; car com.other.player 8 other
echo "== a car that is not trusted"; $A shell cmd notification disallow_listener $G/com.car.L; car $G 8 untrusted; $A shell cmd notification allow_listener $G/com.car.L
echo "== opened, the guest goes on where it stopped"; $A shell am start -n $P/.MainActivity >/dev/null; sleep 12; car $G 16 again
echo "== own books"; mkdir -p /tmp/a/Кобзар; python3 - <<'PY'
import wave
for n in (1,2):
    w=wave.open(f'/tmp/a/Кобзар/0{n}.wav','wb'); w.setparams((1,2,8000,0,'NONE','')); w.writeframes(b'\0\0'*8000*120); w.close()
PY
$A push /tmp/a/. /sdcard/Audiobooks/ | tail -1; $A shell pm grant $P android.permission.READ_MEDIA_AUDIO
$A shell am start -n $P/.MainActivity >/dev/null; sleep 8
cat > /tmp/x.js <<'JS'
(async()=>{const N=Capacitor.Plugins.NativePlayback; const id='fs:Кобзар'; await N.configure({enabled:true,external:true}); await N.publish({books:{[id]:{id,title:'Кобзар',author:'Шевченко',rate:1,tracks:[1,2].map(n=>({path:`Audiobooks/Кобзар/0${n}.wav`,filename:`0${n}.wav`,title:'Розділ '+n}))}}}); return 'published'})()
JS
python3 phone/leerio_copy.py seed /tmp/x.js; car $G 18 own
echo "== the listener closed the library for others"; echo "(async()=>{await Capacitor.Plugins.NativePlayback.configure({enabled:true,external:false}); return 'closed'})()" > /tmp/x.js
$A shell am start -n $P/.MainActivity >/dev/null; sleep 4; python3 phone/leerio_copy.py seed /tmp/x.js; car $G 8 closed
$A logcat -d -t 800 | grep -iE 'FATAL|AndroidRuntime' | head
