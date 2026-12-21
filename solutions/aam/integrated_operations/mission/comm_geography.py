"""Search installed Korean geography and prepare bounded radio study areas on demand."""
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import hashlib
import json
import logging
import math
from threading import Lock
from uuid import uuid4

from data.terrain.radio_area import MAX_VIEW_METRES, validate_custom_area

KOREA = (124., 32.7, 132.1, 38.7)
BOUNDARIES_URL = "/static/domains/uam/planning/geography/korea_cities_20260701.json"


@lru_cache(maxsize=2)
def _cities(path):
    from shapely.geometry import shape
    cities = []
    for feature in json.loads(path.read_text(encoding="utf-8"))["features"]:
        props = feature["properties"]
        geom = shape(feature["geometry"])
        if geom.geom_type == "MultiPolygon":
            geom = max(geom.geoms, key=lambda g: g.area)
        point = geom.representative_point()
        cities.append(dict(id=props["id"], name=props["name"], province=props["province"],
                           kind="city", lon=round(point.x, 6), lat=round(point.y, 6)))
    return cities


def study_window(body):
    if not isinstance(body, dict):
        raise ValueError("지역 이름, 중심 좌표와 분석 폭을 입력하세요.")
    try:
        lon, lat, w, h = [body[k] for k in ("lon", "lat", "width_km", "height_km")]
    except KeyError as exc:
        raise ValueError("지역의 중심 좌표와 가로, 세로 길이를 입력하세요.") from exc
    if any(type(v) not in (float, int) or not math.isfinite(v) for v in (lon, lat, w, h)):
        raise ValueError("좌표와 거리는 유한한 숫자여야 합니다.")
    if not (KOREA[0] < lon < KOREA[2] and KOREA[1] < lat < KOREA[3]):
        raise ValueError("대한민국 지도 안에서 중심을 선택하세요.")
    if not (.5 <= w <= 3 and .5 <= h <= 3):
        raise ValueError("가로와 세로는 각각 0.5–3 km입니다.")
    dx = w / (2 * 111.32 * math.cos(math.radians(lat)))
    dy = h / (2 * 111.32)
    bounds = [round(v, 9) for v in (lon-dx, lat-dy, lon+dx, lat+dy)]
    if any(v < limit for v, limit in zip(bounds[:2], KOREA[:2])) or any(
            v > limit for v, limit in zip(bounds[2:], KOREA[2:])):
        raise ValueError("분석 구역 모서리가 대한민국 지도 범위를 벗어났습니다.")
    name = body.get("name")
    if not isinstance(name, str) or not name.isprintable() or not 1 <= len(name.strip()) <= 100:
        raise ValueError("구역 이름은 1–100자로 입력하세요.")
    area_id = "kr_" + hashlib.sha256(json.dumps(bounds).encode("ascii")).hexdigest()[:16]
    validate_custom_area(area_id, name.strip(), bounds)
    return area_id, name.strip(), bounds


def view_window(body):
    values = body.get("bounds") if isinstance(body, dict) else None
    if not isinstance(values, list) or len(values) != 4 or any(
            type(v) not in (int, float) or not math.isfinite(v) for v in values):
        raise ValueError("지도 범위 좌표를 확인하세요.")
    w, s, e, n = values
    west, south, east, north = KOREA
    if not (west <= w < e <= east and south <= s < n <= north):
        raise ValueError("국내 지도 범위에서 분석 위치를 찾으세요.")
    lat = (s+n)/2
    east_m = 111320 * math.cos(math.radians(lat))
    if (e-w)*east_m > MAX_VIEW_METRES or (n-s)*111320 > MAX_VIEW_METRES:
        raise ValueError(f"가로와 세로가 각각 {MAX_VIEW_METRES//1000} km 이내로 보이도록 지도를 확대하세요.")

    def snap(low, high, minimum, maximum, scale):
        # Snap outwards for cache reuse without dropping anything visible.
        lo = max(minimum, math.floor(low*500)/500)
        hi = min(maximum, math.ceil(high*500)/500)
        if (hi-lo)*scale > MAX_VIEW_METRES:
            lo, hi = low, high
        if (hi-lo)*scale < 501:
            span = 501 / scale
            lo = max(minimum, min((lo+hi-span)/2, maximum-span))
            hi = lo+span
        return round(lo, 9), round(hi, 9)

    w,e = snap(w,e,west,east,east_m)
    s,n = snap(s,n,south,north,111320)
    bounds = [w,s,e,n]
    area_id = "view_" + hashlib.sha256(json.dumps(bounds).encode("ascii")).hexdigest()[:16]
    name = f"지도 분석 {(s+n)/2:.4f}° N, {(w+e)/2:.4f}° E"
    validate_custom_area(area_id, name, bounds)
    return area_id, name, bounds


class CommGeography:
    def __init__(self, areas, boundaries_path, facilities, prepare):
        self.areas = areas
        self.boundaries_path = boundaries_path
        self.facilities = facilities
        self.prepare = prepare
        self._lock = Lock()
        self._workers = ThreadPoolExecutor(max_workers=2, thread_name_prefix="radio-area")
        self._jobs = {}

    def describe(self):
        places = list(_cities(self.boundaries_path))
        for item in self.facilities():
            lon, lat = item.get("longitude"), item.get("latitude")
            if (isinstance(lon, (int, float)) and isinstance(lat, (int, float))
                    and KOREA[0] <= lon <= KOREA[2] and KOREA[1] <= lat <= KOREA[3]):
                places.append(dict(id=item["id"], name=item.get("name") or item["id"],
                                   kind="vertiport", lon=lon, lat=lat))
        return dict(places=places,bounds=KOREA,boundaries_url=BOUNDARIES_URL,max_view_metres=MAX_VIEW_METRES)

    def start(self, body):
        area_id, name, bounds = study_window(body)
        matched = next((row for row in self.areas.catalog() if all(
            abs(a-b) < 1e-8 for a, b in zip(bounds, row["bounds"]))), None)
        installed = matched and matched["available"]
        if matched:
            area_id, name, bounds = matched["id"], matched["name"], matched["bounds"]
        return self._start(area_id, name, bounds, installed)

    def start_view(self, body):
        area_id, name, bounds = view_window(body)
        w,s,e,n = body["bounds"]
        covering = [row for row in self.areas.catalog() if row["available"]
                    and row["bounds"][0] <= w and row["bounds"][1] <= s
                    and row["bounds"][2] >= e and row["bounds"][3] >= n]
        if covering:
            best = min(covering, key=lambda row: (row["bounds"][2]-row["bounds"][0]) *
                       (row["bounds"][3]-row["bounds"][1]))
            return self._start(best["id"], best["name"], best["bounds"], True)
        return self._start(area_id, name, bounds, False)

    def _start(self, area_id, name, bounds, installed):
        with self._lock:
            for job in reversed(self._jobs.values()):
                if job["area_id"] == area_id and (job["state"] == "running" or
                                                  job["state"] == "ready" and installed):
                    return dict(job)
            running = sum(job["state"] == "running" for job in self._jobs.values())
            if not installed and running >= 2:
                raise BlockingIOError("다른 두 지역의 자료를 준비 중입니다. 잠시 후 다시 시도하세요.")
            if len(self._jobs) >= 64:
                oldest = next(key for key, job in self._jobs.items() if job["state"] != "running")
                del self._jobs[oldest]
            key = uuid4().hex
            job = dict(id=key, area_id=area_id, state="ready" if installed else "running",
                       message="저장된 구역" if installed else name)
            self._jobs[key] = job
            if not installed:
                self._workers.submit(self._run, key, area_id, name, bounds)
            return dict(job)

    def _run(self, key, area_id, name, bounds):
        try:
            self.prepare(area_id, name, bounds)
            state, message = "ready", name
        except Exception:
            logging.getLogger(__name__).warning("Radio area preparation failed for %s", area_id, exc_info=True)
            state, message = "failed", "해당 범위의 지형과 건물 자료를 준비하지 못했습니다. 연결과 범위를 확인한 뒤 다시 시도하세요."
        with self._lock:
            self._jobs[key].update(state=state, message=message)

    def job(self, key):
        with self._lock:
            if key not in self._jobs:
                raise KeyError(key)
            return dict(self._jobs[key])

    def close(self):
        self._workers.shutdown(wait=True)
