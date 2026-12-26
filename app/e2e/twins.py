"""/tmp/twin-one: a folder of one name in two categories. /tmp/twin-two: only the second of them."""
import shutil
from pathlib import Path

NAME = "Автор Пара - Двойник [Чтец Один]"
one, two = Path("/tmp/twin-one"), Path("/tmp/twin-two")
shutil.copytree("/tmp/books", one)
shelves = [c for c in sorted(one.iterdir()) if c.is_dir() and any(b.is_dir() for b in c.iterdir())]
if len(shelves) < 2:
    shelves.append(one / ("Бизнес" if shelves[0].name != "Бизнес" else "Саморазвитие"))
    shelves[1].mkdir(exist_ok=True)
    books = sorted(b for b in shelves[0].iterdir() if b.is_dir())
    shutil.move(books[1], shelves[1] / books[1].name)
for shelf in shelves[:2]:
    sorted(b for b in shelf.iterdir() if b.is_dir())[0].rename(shelf / NAME)
shutil.copytree(one, two)
shutil.rmtree(two / shelves[0].name / NAME)
print([str(p.relative_to(one)) for p in one.glob("*/*")])
