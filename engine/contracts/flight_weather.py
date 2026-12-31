"""Launch-station weather v1. No live data or mutable flight state. Calculated in C++: src/flight_weather.cpp.

The field order is also the six-double payload of the v1 pilot extensions.
See 20261213_uam_flight_weather.md for frames, water equivalent and bounds.
"""
from foundation.native import load

_native = load('flight_weather')
normalize = _native.normalize
fields = _native.fields
wire_values = _native.wire_values


def profile_fields(request):
    """Optional wind variation of a single flight, separate from the six fixed station readings."""
    profile = request.get("wind_profile", "steady")
    if profile == "steady":
        return {}
    if profile not in ("gust", "veer"):
        raise ValueError("wind_profile: 일정풍, 돌풍 또는 풍향 변화 돌풍을 선택하세요.")
    if not request.get("flight_weather"):
        raise ValueError("wind_profile: 돌풍에는 출발 기상이 필요합니다.")
    return {"wind_profile": profile}
