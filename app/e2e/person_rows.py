"""keep|back|wipe <who>: the rows of one person, as if the server had been brought back from a copy or set up anew."""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from server import db
action, who = sys.argv[1:]
conn = db._get_conn()
uid = db.get_user_by_email(f"{who}@example.com")["user_id"]
tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'user\\_%' ESCAPE '\\')")]
file = Path(f"/tmp/{who}-rows.json")
def mine(t):
    return [dict(r) for r in conn.execute(f"SELECT * FROM {t} WHERE user_id = ?", (uid,))]
if action == "keep":
    rows = {t: mine(t) for t in tables}
    ids = [c["id"] for c in rows["user_collections"]]
    rows["collection_books"] = [dict(r) for i in ids for r in conn.execute("SELECT * FROM collection_books WHERE collection_id = ?", (i,))]
    file.write_text(json.dumps(rows))
else:
    for c in mine("user_collections"):
        conn.execute("DELETE FROM collection_books WHERE collection_id = ?", (c["id"],))
    for t in tables:
        conn.execute(f"DELETE FROM {t} WHERE user_id = ?", (uid,))
    if action == "anew":
        conn.execute("UPDATE users SET user_id = user_id || '-new' WHERE user_id = ?", (uid,))
    if action == "back":
        for t, rows in json.loads(file.read_text()).items():
            for r in rows:
                conn.execute(f"INSERT INTO {t} ({','.join(r)}) VALUES ({','.join('?' * len(r))})", list(r.values()))
    conn.commit()
print(action, who, uid)
