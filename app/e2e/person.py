"""One person under a given number in this version's database."""
import sys
sys.path.insert(0, ".")
from server import db
number, mail = sys.argv[1:]
db.init_db()
conn = db._get_conn()
if not db.get_user_by_email(mail):
    db.register_user(mail, "Анна", "password-1"); db.activate_user(mail)
    conn.commit()
    conn.execute("PRAGMA foreign_keys = OFF")
    conn.execute("UPDATE users SET user_id = ? WHERE email = ?", (number, mail)); conn.commit()
print(conn.execute("SELECT user_id, active FROM users").fetchall()[-1][:], conn.execute("SELECT COUNT(*), MIN(id) FROM books").fetchone()[:])
