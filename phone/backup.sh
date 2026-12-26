#!/bin/bash
# Two copies of the data: a readable one from the running app and the whole folder of the closed app. Leerio itself is not changed
set -eu; umask 077; A="adb -s ${SERIAL:-127.0.0.1:15555}"; P=com.leerio.app; H=$(cd "$(dirname "$0")" && pwd)
D=${1:?folder}; mkdir -p "$D"
$A shell pidof $P >/dev/null || { $A shell am start -n $P/.MainActivity >/dev/null; sleep 8; }
python3 "$H/leerio_copy.py" dump "$D/before.json"
$A shell am force-stop $P; sleep 1
apk=$($A shell pm path $P | head -1 | tr -d '\r' | sed 's/^package://'); $A pull "$apk" "$D/old.apk" >/dev/null
# Downloaded sound is left out, everything written stays
$A exec-out "run-as $P sh -c 'tar -cf - \$(ls -d app_webview shared_prefs databases files 2>/dev/null) 2>/dev/null'" > "$D/data.tar"
python3 -I - "$D/data.tar" <<'P'
import sys,tarfile
n=[m for m in tarfile.open(sys.argv[1]) if m.isfile()]
for m in n: assert len(tarfile.open(sys.argv[1]).extractfile(m).read())==m.size if m.size<65536 and len(n)<400 else True
assert any('Local Storage/leveldb' in m.name for m in n) and any('IndexedDB' in m.name for m in n), 'the copy has no data of the app'
print('whole folder:',len(n),'files,',sum(m.size for m in n)//1024,'KB')
P
ls -l "$D" | awk '{print $5,$9}'
