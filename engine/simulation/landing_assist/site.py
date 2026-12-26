"""The deck a landing is made on, laid out from a vertiport record. Calculated in C++: src/site.cpp."""
from foundation.native import load

_native = load('site')
Structure = _native.Structure
site_from_vertiport = _native.site_from_vertiport

DEFAULT_VERTIPORT = {
    "id": "VP001", "name": "여의도", "latitude": 37.52479, "longitude": 126.920426, "heading_deg": 53.0,
    "vehicle_d_m": 16.0, "platform_height_m": 30.0,
}


def default_site():
    return site_from_vertiport(DEFAULT_VERTIPORT)
