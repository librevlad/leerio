"""The numbers of another database, with the first and the third book having each other's."""
import sqlite3, sys
sys.path.insert(0, ".")
from server import db
before = dict(sqlite3.connect(sys.argv[1]).execute("SELECT folder, id FROM books"))
db.init_db(); db.sync_books()
conn = db._get_conn(); conn.commit(); conn.execute("PRAGMA foreign_keys = OFF")
swap = {1: 3, 3: 1}
for folder, was in conn.execute("SELECT folder, id FROM books").fetchall():
    now = swap.get(before[folder], before[folder])
    conn.execute("UPDATE books SET id = ? WHERE folder = ?", (-now, folder)); conn.execute("UPDATE tracks SET book_id = ? WHERE book_id = ?", (-now, was))
conn.execute("UPDATE books SET id = -id"); conn.execute("UPDATE tracks SET book_id = -book_id"); conn.commit()
print(conn.execute("SELECT id, folder FROM books WHERE id < 5").fetchall()[0][:])
