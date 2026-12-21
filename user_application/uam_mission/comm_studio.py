"""Compose site studies from read-only geographic data and route snapshots."""
from digital_twin.model_library.radio_presets import PRESETS, SOURCES
from digital_twin.simulation import radio_coverage
from digital_twin.simulation.facade_reflection import reflected_paths


def _clip(a, b, bounds):
    """Clip a finite segment to a geographic rectangle, retaining its direction."""
    left, bottom, right, top = bounds
    x, y = a
    dx, dy = b[0] - x, b[1] - y
    near, far = 0., 1.
    for p, q in ((-dx, x-left), (dx, right-x), (-dy, y-bottom), (dy, top-y)):
        if p < 0:
            near = max(near, q / p)
        elif p > 0:
            far = min(far, q / p)
        elif q < 0:
            return None
    if near >= far or not (dx or dy):
        return None
    return [[max(left, min(right, x+t*dx)), max(bottom, min(top, y+t*dy))] for t in (near, far)]


def _routes(networks, areas):
    catalog = []
    for key, name, network in networks:
        nodes = {n["id"]: n for n in [*network.get("nodes", []), *network.get("fatos", [])]}
        for port in network.get("vertiports", []):
            for fato in port.get("fatos", []):
                nodes[f"fato:{port['id']}:{fato['id']}"] = port
        for link in network.get("links", []):
            a, b = nodes.get(link.get("from")), nodes.get(link.get("to"))
            if not a or not b or link.get("problem"):
                continue
            ends = [(n["longitude"], n["latitude"]) for n in (a, b)]
            for area in areas:
                points = _clip(*ends, area["bounds"])
                if points:
                    label = f"{name} · {a.get('name', a['id'])} → {b.get('name', b['id'])}"
                    catalog.append(dict(id=f"{key}/{link['id']}", name=label, area_id=area["id"], points=points))
    return catalog


SITE_KEYS = ("id", "name", "lon", "lat", "height_m", "frequency_mhz", "bandwidth_mhz",
             "eirp_dbm", "azimuth_deg", "tilt_deg", "h_beam_deg", "v_beam_deg")
SETTING_KEYS = ("altitude_m", "sensitivity_dbm", "min_sinr_db", "noise_figure_db", "probe",
                "route", "aircraft_eirp_dbm", "reflection_loss_db")


class CommStudio:
    def __init__(self, areas, records, networks=lambda: ()):
        self.areas = areas
        self.records = records
        self.networks = networks

    def describe(self):
        areas = self.areas.catalog()
        return dict(areas=areas, presets=list(PRESETS.values()), sources=SOURCES, routes=_routes(self.networks(), areas))

    def area(self, identifier):
        if not isinstance(identifier, str):
            raise ValueError("area_id: 분석 지역을 선택하세요.")
        return self.areas.get(identifier)

    def _inputs(self, body):
        if not isinstance(body, dict):
            raise ValueError("body: 설계 객체가 필요합니다.")
        area = self.area(body.get("area_id"))
        raw = body.get("settings", {})
        if not isinstance(raw, dict):
            raise ValueError("settings: 수신 조건을 확인하세요.")
        service = raw.get("service", "nr")
        if not isinstance(service, str) or service not in PRESETS:
            raise ValueError("service: 분석할 무선 서비스를 선택하세요.")
        settings = {k: v for k, v in PRESETS[service].items() if k in SETTING_KEYS}
        settings.update(service=service, altitude_m=120, aircraft_eirp_dbm=51, reflection_loss_db=10)
        settings.update({k: raw[k] for k in SETTING_KEYS if k in raw})
        loss = settings["reflection_loss_db"]
        if type(loss) not in (int, float) or not 0 <= loss <= 60:
            raise ValueError("reflection_loss_db: 반사 손실은 0–60 dB 범위입니다.")
        sites = []
        raw_sites = body.get("sites", [])
        if not isinstance(raw_sites, list) or len(raw_sites) > 16:
            raise ValueError("sites: 설비는 최대 16곳까지 배치할 수 있습니다.")
        for item in raw_sites:
            if not isinstance(item, dict):
                raise ValueError("sites: 설비 객체가 필요합니다.")
            key = item.get("preset")
            if not isinstance(key, str) or key not in PRESETS or item.get("service", key) != key:
                raise ValueError("preset: 등록된 설비 프리셋을 선택하세요.")
            site = {k: v for k, v in PRESETS[key].items() if k in SITE_KEYS and k != "id"}
            site.update({k: item[k] for k in SITE_KEYS if k in item})
            if key == "adsb":
                site["eirp_dbm"] = 0  # The transmitter is on the aircraft in this study.
            if "name" in site and (not isinstance(site["name"], str) or len(site["name"]) > 100):
                raise ValueError("name: 설비 이름은 100자 이내입니다.")
            sites.append(dict(site, preset=key, service=key))
        return area, sites, settings

    def analyze(self, body):
        area, sites, settings = self._inputs(body)
        result = radio_coverage.analyze(area, sites, settings, view_bounds=body.get("view_bounds"))
        probe = result.get("probe")
        if probe and probe.get("site_id"):
            site = next(s for s in sites if s["id"] == probe["site_id"])
            probe["reflection"] = reflected_paths(area, site, settings, probe)
        return result

    def _study(self, body):
        area, sites, settings = self._inputs(body)
        name = body.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
            raise ValueError("name: 1–100자의 설계 이름을 입력하세요.")
        radio_coverage.validate_inputs(area, sites, settings)
        return dict(name=name.strip(), area_id=area["id"], sites=sites, settings=settings)

    def list(self):
        return [dict(id=r["id"], name=r["name"], area_id=r["area_id"], updated_at=r["updated_at"]) for r in self.records.list()]

    def create(self, body):
        return self.records.create(self._study(body))

    def update(self, identifier, body):
        return self.records.update(identifier, self._study(body))
