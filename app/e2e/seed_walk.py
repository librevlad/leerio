"""A catalog of 24 books with sound and a few people, for the walk through the app."""
import json, os, subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from server.core import BOOKS_DIR, CATEGORIES
from server import db
from server.auth import create_jwt, COOKIE_NAME
BOOKS_DIR.mkdir(parents=True, exist_ok=True)
sound = Path("/tmp/minute.mp3")
subprocess.run(["ffmpeg","-v","error","-y","-f","lavfi","-i","sine=frequency=220:duration=60","-q:a","9",str(sound)],check=True)
cover = Path("/tmp/cover.jpg")
subprocess.run(["ffmpeg","-v","error","-y","-f","lavfi","-i","color=c=0xd9b36c:s=600x600","-frames:v","1",str(cover)],check=True)
names = ["Кобзар","Вій","Лісова пісня","Місто","Тіні забутих предків","Енеїда","Маруся","Земля","Intermezzo","Камінний хрест","Мастер и Маргарита","Идиот"]
for i in range(24):
    d = BOOKS_DIR / CATEGORIES[i % len(CATEGORIES)] / f"Автор {chr(1040+i)} - {names[i%12]} {i+1:02}"
    d.mkdir(parents=True, exist_ok=True)
    for c in range(3): (d / f"{c+1:02} Глава {c+1}.mp3").write_bytes(sound.read_bytes())
    if i % 3 == 0: (d / "cover.jpg").write_bytes(cover.read_bytes())
db.init_db()
conn = db._get_conn()
conn.execute("UPDATE tracks SET duration = 60"); conn.commit()
people = {}
for who in ["anna","boris","olena","ivan","maria","petro","lesia","taras","nina","oleg","roman","sofia","yurii"]:
    mail = f"{who}@example.com"
    if not db.get_user_by_email(mail):
        db.register_user(mail, who.capitalize(), "password-1"); db.activate_user(mail)
    people[who] = {"name": COOKIE_NAME, "value": create_jwt(db.get_user_by_email(mail)["user_id"]), "url": "http://localhost:8000"}
Path("/tmp/people.json").write_text(json.dumps(people))
print(conn.execute("SELECT COUNT(*), MIN(id) FROM books").fetchone()[:], CATEGORIES)
