#!/bin/bash
# Puts the folder copy back into the old debuggable app (way back: old.apk, then this)
set -eu; A="adb -s ${SERIAL:-127.0.0.1:15555}"; P=com.leerio.app
$A shell am force-stop $P; $A push "$1/data.tar" /data/local/tmp/leerio.tar >/dev/null; $A shell chmod 644 /data/local/tmp/leerio.tar
$A shell "run-as $P sh -c 'rm -rf app_webview shared_prefs databases && tar -xf /data/local/tmp/leerio.tar'"; $A shell rm /data/local/tmp/leerio.tar
echo restored
