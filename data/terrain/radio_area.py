"""Read the bounded offline terrain and obstacle grids used for radio studies."""
from contextlib import closing, contextmanager
import json
from math import cos, isfinite, radians
from pathlib import Path
import os
import re
import tempfile
import sqlite3

from foundation.recorded_text import with_commas


AREAS = {
    "yeouido_island": ("서울 여의도 전체", "Seoul, Yeouido Island", (126.908, 37.514, 126.946, 37.5375)),
    "yeouido": ("서울 여의도", "Seoul, Yeouido", (126.919, 37.520, 126.938, 37.533)),
    "namsan": ("서울 남산 북사면", "Seoul, North Namsan", (126.980, 37.547, 126.995, 37.559)),
    "ulsan_ujeong": ("울산 우정혁신도시", "Ulsan, Ujeong", (129.299, 35.556, 129.320, 35.569)),
}
PACKAGE_LIMIT = 16 * 1024 * 1024
MAX_VIEW_METRES = 12000


def is_view_area(key):
    return re.fullmatch(r"view_[0-9a-f]{16}", key) is not None


def valid_area_id(key):
    return (isinstance(key, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,39}", key) is not None
            and re.fullmatch(r"con|nul|prn|aux|com[1-9]|lpt[1-9]", key) is None)


def validate_custom_area(key, name, bounds):
    if not valid_area_id(key) or key in AREAS:
        raise ValueError("Choose a unique lowercase area id (letters, digits, underscore, maximum 40)")
    if not isinstance(name, str) or not name.strip() or len(name) > 100 or not name.isprintable():
        raise ValueError("Area name must be 1–100 printable characters")
    if (not isinstance(bounds, (tuple, list)) or len(bounds) != 4
            or any(type(v) not in (int, float) or not isfinite(v) for v in bounds)):
        raise ValueError("Bounds must be four finite numbers: west south east north")
    w, s, e, n = bounds
    # Allow a buffer around the AOI for the DTM, EGM2008 interpolation and OSM request.
    if not (-179.85 <= w < e <= 179.85 and -61.85 <= s < n <= 83.55):
        raise ValueError("Bounds are outside the supported GEDTM30 coverage")
    width = (e-w) * 111_320 * cos(radians((s+n)/2))
    height = (n-s) * 111_320
    limit = MAX_VIEW_METRES if is_view_area(key) else 3000
    if not (499.999 <= width <= limit+.001 and 499.999 <= height <= limit+.001):
        raise ValueError(f"Study width and height must each be 500–{limit} metres")


class RadioAreas:
    def __init__(self, workspace):
        self.directory = Path(workspace) / "terrain" / "radio_areas"
        self.custom = self.directory / "custom_areas.sqlite"

    def _custom_rows(self, area_id=None):
        if not self.custom.is_file():
            return []
        with closing(sqlite3.connect(self.custom.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='areas'").fetchone():
                return []
            if area_id is None:
                return db.execute("SELECT id, name, bounds FROM areas ORDER BY id").fetchall()
            return db.execute("SELECT bounds, package FROM areas WHERE id=?", (area_id,)).fetchall()

    def install_custom(self, area):
        key, name, bounds = area["id"], area["name"], area["bounds"]
        validate_custom_area(key, name, bounds)
        self._validate_grid(area, key, bounds)
        payload = json.dumps(area, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
        if len(payload) > PACKAGE_LIMIT:
            raise ValueError("Radio area package exceeds the supported size")
        self.directory.mkdir(parents=True, exist_ok=True)
        # One transaction publishes matching catalogue metadata and grid even
        # if two processes finish different imports for the same slug together.
        with closing(sqlite3.connect(self.custom, timeout=30)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""CREATE TABLE IF NOT EXISTS areas (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, bounds TEXT NOT NULL, package BLOB NOT NULL)""")
            prior = db.execute("SELECT bounds FROM areas WHERE id=?", (key,)).fetchone()
            if prior and json.loads(prior[0]) != list(bounds):
                raise ValueError("Area id already identifies a different extent; choose a new id")
            db.execute("INSERT OR REPLACE INTO areas VALUES (?, ?, ?, ?)",
                       (key, name, json.dumps(bounds), payload))

    def catalog(self):
        builtins = [
            {
                "id": key, "name": name, "name_en": english, "bounds": list(bounds),
                "available": (self.directory / f"{key}.json").is_file(),
                "import_command": f"python -m tools.import_radio_area --area {key}",
            }
            for key, (name, english, bounds) in AREAS.items()
        ]
        custom = [{"id": key, "name": name, "name_en": name, "bounds": json.loads(bounds),
                   "available": True} for key, name, bounds in self._custom_rows()]
        return builtins + custom

    def get(self, area_id):
        if not valid_area_id(area_id):
            raise KeyError(area_id)
        if area_id in AREAS:
            path = self.directory / f"{area_id}.json"
            if not path.is_file():
                raise FileNotFoundError(
                    f"Install {area_id} with python -m tools.import_radio_area --area {area_id}"
                )
            if path.stat().st_size > PACKAGE_LIMIT:
                raise ValueError("Radio area package exceeds the supported size")
            bounds, area = list(AREAS[area_id][2]), json.loads(path.read_bytes())
        else:
            rows = self._custom_rows(area_id)
            if not rows:
                raise KeyError(area_id)
            bounds, payload = rows[0]
            bounds, area = json.loads(bounds), json.loads(payload)
        self._validate_grid(area, area_id, bounds)
        # An area is kept with what it says of its sources; one imported earlier joined those words with a middle dot.
        for source in (area.get("sources") or {}).values():
            source.update({key: with_commas(source[key]) for key in ("label", "attribution", "license", "note")
                           if isinstance(source.get(key), str)})
        return area

    @staticmethod
    def _validate_grid(area, area_id, bounds):
        if (area["schema_version"] != 1 or area["id"] != area_id
                or area["bounds"] != bounds
                or any(type(area[axis]) is not int or not 2 <= area[axis] <= 128
                       for axis in ("cols", "rows"))):
            raise ValueError("Invalid radio area geometry")
        for key in ("terrain_m", "building_m"):
            values = area[key]
            if not isinstance(values, list) or len(values) != area["cols"] * area["rows"] or any(
                v is not None and (type(v) not in (int, float) or not isfinite(v)
                                   or (key == "building_m" and v < 0))
                for v in values
            ):
                raise ValueError("Invalid radio area heights")


@contextmanager
def atomic_output(destination):
    """Publish each source or finished package only after it is complete."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=destination.parent, suffix=destination.suffix)
    os.close(fd)
    try:
        yield Path(temp)
        os.replace(temp, destination)
    finally:
        Path(temp).unlink(missing_ok=True)


def write_json(path, contents):
    with atomic_output(path) as temp:
        temp.write_text(json.dumps(contents, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                        encoding="utf-8")
