"""The deck a landing is made on, laid out from a vertiport record.

Sizes follow the usual vertiport proportions for a vehicle of size D: a touchdown and lift-off area
(TLOF) of 0.83 D across, a final approach and take-off area (FATO) of 1.5 D, and a safety area of 2 D.
The structures here are the ones the vertiport's own twin knows: they are the map, drawn as such
until a sensor sees them.
"""
from __future__ import annotations

from dataclasses import dataclass

from digital_twin.contracts.landing_assist import PadGeometry


@dataclass(frozen=True)
class Structure:
    """A fixed part of the deck. ``kind`` is box (sizes l, w, h) or cylinder (radius, height)."""
    id: str
    label: str
    kind: str
    x: float
    y: float
    size: tuple[float, ...]
    yaw_deg: float = 0.
    base_z: float = 0.


@dataclass(frozen=True)
class DeckSite:
    id: str
    name: str
    latitude: float
    longitude: float
    heading_deg: float
    pad: PadGeometry
    structures: tuple[Structure, ...]
    neighbour_pads: tuple[tuple[float, float], ...]
    stands: tuple[tuple[float, float, float], ...]  # x, y, yaw of the parking stands

    def describe(self):
        pad = self.pad
        return {
            "id": self.id, "name": self.name, "latitude": self.latitude, "longitude": self.longitude,
            "heading_deg": self.heading_deg, "deck_height_m": pad.deck_height_m, "vehicle_d_m": pad.vehicle_d_m,
            "tlof_radius_m": pad.tlof_radius_m, "fato_radius_m": pad.fato_radius_m,
            "safety_radius_m": pad.safety_radius_m, "deck_bounds_m": list(pad.deck_bounds_m),
            "neighbour_pads": [list(item) for item in self.neighbour_pads],
            "stands": [list(item) for item in self.stands],
            "structures": [{"id": item.id, "label": item.label, "kind": item.kind, "x": item.x, "y": item.y,
                            "size": list(item.size), "yaw_deg": item.yaw_deg, "base_z": item.base_z}
                           for item in self.structures],
        }


def _railings(bounds, height=1.2, thickness=.1, gap=None):
    x0, x1, y0, y1 = bounds
    rails = [
        Structure("rail_n", "난간", "box", (x0 + x1) / 2, y1 - thickness / 2, (x1 - x0, thickness, height)),
        Structure("rail_s", "난간", "box", (x0 + x1) / 2, y0 + thickness / 2, (x1 - x0, thickness, height)),
        Structure("rail_w", "난간", "box", x0 + thickness / 2, (y0 + y1) / 2, (thickness, y1 - y0, height)),
        Structure("rail_e", "난간", "box", x1 - thickness / 2, (y0 + y1) / 2, (thickness, y1 - y0, height)),
    ]
    return rails


def site_from_vertiport(record, *, tlof=.83, fato=1.5, safety=2.):
    """A deck for the landing FATO of ``record`` (an example vertiport entry)."""
    d = float(record.get("vehicle_d_m") or 16.)
    height = float(record.get("platform_height_m") or record.get("landing_height_m") or 30.)
    pad = PadGeometry(tlof_radius_m=tlof * d / 2, fato_radius_m=fato * d / 2, safety_radius_m=safety * d / 2,
                      deck_bounds_m=(-2.0 * d, 4.5 * d, -2.25 * d, 1.5 * d), deck_height_m=height, vehicle_d_m=d)
    x0, x1, y0, y1 = pad.deck_bounds_m
    neighbour = (2.75 * d, 0.)
    stands = tuple((x, y0 + .45 * d, 90.) for x in (-.55 * d, .55 * d, 1.65 * d))
    structures = [
        *_railings(pad.deck_bounds_m),
        Structure("pavilion", "탑승동", "box", 2.9 * d, y0 + .35 * d, (1.1 * d, .38 * d, 4.2)),
        Structure("charger_a", "충전기", "box", -1.1 * d, y0 + .95 * d, (.9, .6, 1.8)),
        Structure("charger_b", "충전기", "box", 0., y0 + .95 * d, (.9, .6, 1.8)),
        Structure("charger_c", "충전기", "box", 1.1 * d, y0 + .95 * d, (.9, .6, 1.8)),
        Structure("pole_sw", "조명탑", "cylinder", x0 + 1.0, y0 + 1.0, (.18, 10.)),
        Structure("pole_nw", "조명탑", "cylinder", x0 + 1.0, y1 - 1.0, (.18, 10.)),
        Structure("pole_se", "조명탑", "cylinder", x1 - 1.0, y0 + 1.0, (.18, 10.)),
        Structure("pole_ne", "조명탑", "cylinder", x1 - 1.0, y1 - 1.0, (.18, 10.)),
        Structure("lidar_pole", "센서 기둥", "cylinder", -1.5 * d, y0 + .9 * d, (.14, 8.)),
        Structure("windsock", "풍향계", "cylinder", x0 + 3.0, y1 - 3.0, (.08, 6.)),
    ]
    return DeckSite(id=str(record.get("id") or "site"), name=str(record.get("name") or "버티포트"),
                    latitude=float(record["latitude"]), longitude=float(record["longitude"]),
                    heading_deg=float(record.get("heading_deg") or 0.), pad=pad, structures=tuple(structures),
                    neighbour_pads=(neighbour,), stands=stands)


DEFAULT_VERTIPORT = {
    "id": "VP001", "name": "여의도", "latitude": 37.52479, "longitude": 126.920426, "heading_deg": 53.0,
    "vehicle_d_m": 16.0, "platform_height_m": 30.0,
}


def default_site():
    return site_from_vertiport(DEFAULT_VERTIPORT)
