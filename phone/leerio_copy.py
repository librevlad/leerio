"""What Leerio keeps on the phone, read from the running debuggable app (never written, except by `seed` on an emulator).

  leerio_copy.py dump OUT.json      readable copy of localStorage and every IndexedDB store
  leerio_copy.py compare A B        what of A is missing or different in B
  leerio_copy.py seed SEED.js       emulator only: runs the script in the page
"""
import asyncio, json, os, subprocess, sys, time, urllib.request
import websockets

SERIAL = os.environ.get("SERIAL", "127.0.0.1:15555")
ADB = ["adb", "-s", SERIAL]
PKG = "com.leerio.app"
PORT = 9377
DUMP = """(async () => {
  const out = {local: {...localStorage}, idb: {}}
  for (const {name} of await indexedDB.databases()) {
    if (!name.startsWith('leerio')) continue
    const db = await new Promise((ok, no) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
    for (const s of db.objectStoreNames) {
      const st = db.transaction(s).objectStore(s), get = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
      const [k, v] = await Promise.all([get(st.getAllKeys()), get(st.getAll())])
      out.idb[name + '/' + s] = Object.fromEntries(k.map((x, i) => [String(x), v[i] instanceof Blob ? {blob: v[i].size} : v[i]]))
    }
    db.close()
  }
  return JSON.stringify(out)
})()"""


def adb(*a):
    return subprocess.run([*ADB, *a], capture_output=True, text=True, timeout=30).stdout.strip()


async def evaluate(js):
    pid = adb("shell", "pidof", PKG).split()
    assert pid, "Leerio is not running"
    adb("forward", f"tcp:{PORT}", f"localabstract:webview_devtools_remote_{pid[0]}")
    try:
        pages = [p for p in json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json", timeout=20)) if p.get("type") == "page"]
        async with websockets.connect(pages[0]["webSocketDebuggerUrl"], max_size=None) as ws:
            await ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": js, "awaitPromise": True, "returnByValue": True}}))
            while True:
                m = json.loads(await asyncio.wait_for(ws.recv(), 60))
                if m.get("id") == 1:
                    r = m["result"]
                    assert "exceptionDetails" not in r, r["exceptionDetails"]
                    return r["result"].get("value")
    finally:
        adb("forward", "--remove", f"tcp:{PORT}")


def counts(d):
    """Numbers only: no titles, notes or addresses"""
    fs = json.loads(d["local"].get("leerio_fs_books") or "{}")
    print("books on the phone", len(fs), "chapters", sum(len(b["tracks"]) for b in fs.values()),
          "| places", sum(k.startswith("leerio_pos_") for k in d["local"]), "| waiting to be sent", len(json.loads(d["local"].get("leerio_offline_queue") or "[]")))
    print({k.split("/")[0].replace("leerio-", ""): len(v) for k, v in sorted(d["idb"].items()) if v})


def compare(a, b):
    bad = 0
    for k, v in a["local"].items():
        if not (k.startswith("leerio_pos_") or k in ("leerio_fs_books", "leerio_local_books", "leerio_last_played", "leerio_playback_rate", "leerio_offline_queue")):
            continue
        w = b["local"].get(k)
        x, y = json.loads(v), json.loads(w) if w else None
        if k.startswith("leerio_pos_"):
            same = y and all(y.get(f) == x[f] for f in x)
        elif k == "leerio_fs_books":
            same = y and all(i in y and [t["path"] for t in x[i]["tracks"]] == [t["path"] for t in y[i]["tracks"]] and x[i]["title"] == y[i]["title"] for i in x)
        else:
            same = x == y or (isinstance(x, dict) and isinstance(y, dict) and x.get("id") == y.get("id"))
        if not same:
            bad += 1; print("DIFFERENT", k, "->", None if w is None else w[:200])
    for s, rows in a["idb"].items():
        if s.split("/")[0] in ("leerio-books-meta", "leerio-track-meta", "leerio-settings"):
            continue
        for k, v in rows.items():
            w = b["idb"].get(s, {}).get(k)
            j = json.dumps(w, ensure_ascii=False)
            leaves = [json.dumps(x, ensure_ascii=False).strip('"') for x in walk(v)]
            lost = [x for x in leaves if x not in j]
            if w is None or lost:
                bad += 1; print("DIFFERENT", s, k, "lost", lost[:5], "->", j[:200])
    print("OK, nothing lost" if not bad else f"{bad} differences")
    return bad


def walk(v):
    if isinstance(v, dict):
        for x in v.values(): yield from walk(x)
    elif isinstance(v, list):
        for x in v: yield from walk(x)
    elif not isinstance(v, bool) and v is not None:
        yield v


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "dump":
        d = json.loads(asyncio.run(evaluate(DUMP)))
        os.umask(0o077)
        with open(sys.argv[2], "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False)
        with open(sys.argv[2], encoding="utf-8") as f:
            counts(json.load(f))
    elif cmd == "seed":
        assert SERIAL.startswith("emulator-"), "only on an emulator"
        print(asyncio.run(evaluate(open(sys.argv[2], encoding="utf-8").read())))
    elif cmd == "compare":
        sys.exit(bool(compare(*(json.load(open(p, encoding="utf-8")) for p in sys.argv[2:4]))))
