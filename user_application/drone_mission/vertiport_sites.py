"""Vertiport geometry and vertical flight sites shared by VehicleTwin and DroneSim."""

from functools import lru_cache
import json
from math import atan2, cos, degrees, hypot, pi, radians, sin, sqrt

from digital_twin.model_library.vertiport_layout import generate_layout, validate_definition

WGS84_A = 6378137.0
WGS84_E2 = 0.0066943799901413165
# The flight's flat ground is the deck it leaves. Neither figure is read by the dynamics beyond the
# air density of the first metres; the map stands the deck on the terrain it draws.
GROUND_ELLIPSOID_M, GROUND_ORTHOMETRIC_M = 36.0, 13.0
ENGLISH = {"여의도": "Yeouido", "잠실": "Jamsil", "상암": "Sangam", "용산": "Yongsan", "목동": "Mokdong",
           "미아": "Mia", "봉천": "Bongcheon", "사당": "Sadang", "성수": "Seongsu", "연신내": "Yeonsinnae",
           "천호": "Cheonho", "광화문": "Gwanghwamun", "강남": "Gangnam", "가산": "Gasan", "마곡": "Magok",
           "망우": "Mangu", "수서": "Suseo", "인천": "Incheon", "울산 테스트": "Ulsan Test",
           "태화강역": "Taehwagang Station", "울산역": "Ulsan Station", "울산 UAM 클러스터": "Ulsan UAM Cluster",
           "중구 우정혁신도시": "Ujeong Innovation City", "효문역, 울산공항": "Hyomun Station, Ulsan Airport",
           "일산 선착장": "Ilsan Pier", "덕하역": "Deokha Station", "여천, 신정2동": "Yeocheon, Sinjeong 2-dong",
           "신명로": "Sinmyeong-ro", "남창역": "Namchang Station"}


def metres_per_degree(latitude):
    """North and east metres of one degree at a latitude, as the KP-2 runtime measures its position."""
    normal = 1 - WGS84_E2 * sin(radians(latitude)) ** 2
    return (pi / 180 * WGS84_A * (1 - WGS84_E2) / normal ** 1.5,
            pi / 180 * WGS84_A * cos(radians(latitude)) / sqrt(normal))


def fato_position(record, role):
    """A FATO of a compiled vertiport, as (latitude, longitude, item). Layout offsets are east and north metres."""
    layout = record["layout"]
    item = next((f for f in layout["fatos"] if f.get("role") == role), layout["fatos"][0])
    north, east = metres_per_degree(layout["frame"]["latitude"])
    return (layout["frame"]["latitude"] + item["center_m"][1] / north,
            layout["frame"]["longitude"] + item["center_m"][0] / east, item)


def vertiport_files(root, workspace):
    """Where the vertiports are read from: what VertiSim saved in this workspace, then the shipped Seoul network."""
    return (workspace / "simulation/vertiports.json", root / "data/simulation/examples/seoul_uam/vertiports.json")


def nearby_ports(records, start, local, goal=None):
    vertiports = []
    for record in records:
        if record.get("group") != start.get("group"):
            continue
        north, east = local(record["latitude"], record["longitude"])
        role = "origin" if record is start else "destination" if record is goal else "other"
        item = dict(id=record["id"], name=record["name"], name_en=ENGLISH.get(record["name"], record["name"]),
                    latitude=record["latitude"], longitude=record["longitude"], north_m=north, east_m=east,
                    distance_m=hypot(north, east), bearing_deg=degrees(atan2(east, north)) % 360,
                    platform_height_m=record["platform_height_m"], role=role)
        if role != "other":
            # The decks the flight uses are drawn whole, from the layout OpsSim draws (vertiport_layer.js).
            item["record"] = record
        vertiports.append(item)
    return vertiports


@lru_cache(maxsize=2)
def _practice_records(path, revision):
    rows = json.loads(path.read_text(encoding="utf-8"))["vertiports"]
    return {f"vertiport_{r['id'].lower()}": validate_definition(r) for r in rows}


def practice_ports(files):
    for path in files:
        try:
            return _practice_records(path, path.stat().st_mtime_ns)
        except (OSError, KeyError, TypeError, ValueError):
            continue
    return {}


def practice_places(ports):
    return [dict(id=key, vertiport=p["id"], name=p["name"] + " 버티포트",
                 name_en=ENGLISH.get(p["name"], p["name"]) + " Vertiport",
                 area=p["group"], latitude=p["latitude"], longitude=p["longitude"])
            for key, p in ports.items()]


def practice_site(ports, key, elevation_msl=None):
    if key not in ports:
        raise ValueError("출발 버티포트를 다시 선택하세요.")
    start = dict(ports[key], layout=generate_layout(ports[key]))
    lat, lon, pad = fato_position(start, "takeoff")
    north, east = metres_per_degree(lat)
    def local(y, x):
        return ((y - lat) * north, (x - lon) * east)
    n, e = local(start["latitude"], start["longitude"])
    scale = 2.2 * pad["radius_m"] / (hypot(n, e) or 1.)
    height = start["platform_height_m"]
    ground = elevation_msl(lon, lat) if elevation_msl else None
    altitude = (ground if ground is not None else GROUND_ORTHOMETRIC_M) + height
    records = [start if k == key else p for k, p in ports.items()]
    return dict(id=key, ground="terrain", name=start["name"] + " 버티포트",
                name_en=ENGLISH.get(start["name"], start["name"]) + " Vertiport",
                origin=dict(latitude=lat, longitude=lon, height_m=altitude - height + GROUND_ELLIPSOID_M - GROUND_ORTHOMETRIC_M,
                            orthometric_height_m=altitude),
                deck=dict(vertiport=start["id"], height_m=height), heading_deg=start["heading_deg"],
                range_m=300, ceiling_m=150, pad_radius_m=pad["tlof_radius_m"],
                pilot=dict(north_m=n*scale, east_m=e*scale, height_m=1.6),
                wind=dict(from_deg=270), photo_buildings_m=1600, photo_buildings_follow_m=4000,
                buildings=[], landmarks=[], paths=[], water=[], lawns=[], paved=[], trees=[], field={},
                attribution=[dict(label="AeroDT 버티포트 설계 (VertiSim)", url="")],
                vertiports=nearby_ports(records, start, local))
