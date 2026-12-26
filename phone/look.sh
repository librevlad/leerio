#!/bin/bash
# Read only: which Leerio is on the phone, how it is signed, can its data be copied; battery and a minute of steady link
set -u; A="adb -s ${SERIAL:-127.0.0.1:15555}"; P=com.leerio.app
[ "$($A get-state 2>/dev/null)" = device ] || { echo "no phone"; exit 1; }
for i in $(seq "${STEADY:-12}"); do timeout 8 $A shell true || { echo "link broke at try $i"; exit 1; }; sleep 5; done; echo "link steady"
$A shell dumpsys battery | grep -E ' level|powered: true' | tr '\n' ' '; echo
$A shell dumpsys package $P | grep -E 'versionCode|versionName|lastUpdateTime|flags=\[|signatures=' | head -8
echo "Aidford $($A shell dumpsys package app.aidford.app | grep -m1 -o 'signatures=.*')"
$A shell "run-as $P sh -c 'du -sk app_webview shared_prefs databases files 2>/dev/null'" || echo "run-as refused"
$A shell df -k /data | tail -1; $A shell dumpsys window | grep -m1 mCurrentFocus
