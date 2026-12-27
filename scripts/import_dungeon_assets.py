"""python3 scripts/import_dungeon_assets.py ~/Desktop/extracted [--dry-run]

Requires Pillow with WebP support. Imports nested textures trees into
map_assets/dungeons. Content-addressed names keep saved references valid.
Existing files are retained, including older versions. Sources stay untouched.
"""
import argparse
import hashlib
import re
import shutil
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import NamedTemporaryFile

from PIL import Image

ROOT = Path(__file__).resolve().parents[1] / "map_assets/dungeons"
TOPICS = {
    "Books|Library": "Книги", "Equipment|Armor|Clothing": "Снаряжение",
    "Food|Culinary": "Еда", "Toys|Leisure": "Игрушки и игры",
    "Materials": "Материалы", "Craft|Tool": "Ремесло",
    "Altars|Religion": "Алтари", "Banner": "Знамёна", "Carpets|Rug": "Ковры",
    "Lighting": "Освещение", "Pots": "Посуда", "Seating": "Стулья и скамьи",
    "Shelves": "Полки", "Storage|Container": "Хранение", "Table": "Столы",
    "Furniture|Furn": "Мебель", "Magic": "Магия", "Crystals": "Кристаллы",
    "Mushrooms": "Грибы", "Plants|Foli": "Растения", "Rock": "Камни",
    "Nature|Ice$": "Природа", "Pillar": "Колонны", "Trap": "Ловушки",
    "Stru|Statue": "Постройки", "Treasure": "Сокровища", "Shadow": "Тени",
    "SFX": "Эффекты", "Crea": "Существа", "Debris": "Обломки",
}


def category(p):
    folders = p.parts[p.parts.index("textures") + 1:-1]
    kind = folders[0]
    name = p.stem.lower()
    if kind == "walls":
        return "ends" if name.endswith("_end") else "walls"
    if kind == "caves":
        return "walls" if "wall" in name else "floors/Пещеры"
    if kind == "tilesets":
        if "overlay" in name:
            return "library/Эффекты"
        return "floors/" + ("Камень" if "stone" in name else "Дерево" if "wood" in name else "Прочее")
    if kind in ("patterns", "terrain"):
        return "floors/" + ("Узоры" if kind == "patterns" else "Ландшафт")
    if kind == "paths" and re.search("energy|electric|magic|shadow", name):
        return "library/Эффекты"
    if kind != "objects":
        return "library/" + {"paths": "Линии и тропы", "lights": "Освещение",
                             "portals": "Двери и окна", "roofs": "Крыши"}.get(kind, kind)
    for pattern, topic in TOPICS.items():
        if re.search(pattern, folders[-1], re.I):
            return "library/" + topic
    for pattern, topic in [("book", "Книги"), ("gem", "Сокровища"), ("chair", "Стулья и скамьи"),
                           ("plushie|toy", "Игрушки и игры")]:
        if re.search(pattern, name):
            return "library/" + topic
    return "library/Декорации"


def write_image(src, dest, image, preview):
    dest.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
        path = Path(tmp.name)
    try:
        if preview:
            image.thumbnail((128, 128), Image.Resampling.LANCZOS)
            image.save(path, "WEBP", quality=82)
        elif src.suffix.lower() == ".webp":
            shutil.copyfile(src, path)
        else:
            image.save(path, "WEBP", quality=92, lossless=src.suffix.lower() == ".png")
        path.chmod(0o644)
        path.replace(dest)
    finally:
        path.unlink(missing_ok=True)


def convert(job):
    src, dest, thumb = job
    if dest.exists() and thumb.exists():
        return 0
    with Image.open(src) as original:
        image = original.convert("RGBA")
        if not dest.exists():
            write_image(src, dest, image, False)
        if not thumb.exists():
            write_image(src, thumb, image, True)
    return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    jobs = {}
    counts = Counter()
    for src in sorted(args.source.rglob("*")):
        if src.suffix.lower() not in (".png", ".webp", ".jpg", ".jpeg") or not src.is_file():
            continue
        if "textures" not in src.parts or args.output.resolve() in src.resolve().parents:
            continue
        group = category(src)
        digest = hashlib.sha256(src.read_bytes()).hexdigest()[:16]
        name = re.sub(r"[^\w-]+", "-", re.sub(r"^DQ_", "", src.stem)).lower()
        rel = Path(group) / f"{name}-{digest}.webp"
        if rel in jobs:
            continue
        counts[group] += 1
        jobs[rel] = src, args.output / rel, args.output / "previews" / rel
    if not jobs:
        parser.error("В каталогах textures нет изображений")
    for group, n in sorted(counts.items()):
        print(group, n)
    print("Всего", len(jobs))
    if not args.dry_run:
        with ThreadPoolExecutor(max_workers=4) as pool:
            print("Добавлено или восстановлено", sum(pool.map(convert, jobs.values())))


if __name__ == "__main__":
    main()
