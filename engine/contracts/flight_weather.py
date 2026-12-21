"""Launch-station weather v1. No live data or mutable flight state.

The field order is also the six-double payload of the v1 pilot extensions.
See 20261213_uam_flight_weather.md for frames, water equivalent and bounds.
"""
import math

_RANGES = {
    "temperature_c": (-45, 50),
    "pressure_hpa": (650, 1080),
    "wind_north_mps": (-12, 12),
    "wind_east_mps": (-12, 12),
    "rain_mm_h": (0, 100),
    "snow_water_mm_h": (0, 15),
}


def normalize(value):
    """Copy the complete station sample. Absent keeps the package atmosphere."""
    if value is None:
        return None
    if (not isinstance(value, dict) or type(value.get("version")) is not int
            or value["version"] != 1 or set(value) != {"version", *_RANGES}):
        raise ValueError("flight_weather: 출발 기상 형식 또는 버전이 맞지 않습니다.")
    sample = {"version": 1}
    for field, (low, high) in _RANGES.items():
        item = value[field]
        if type(item) not in (int, float) or not low <= item <= high:
            raise ValueError(f"flight_weather.{field}: {low}~{high} 사이의 숫자가 필요합니다.")
        sample[field] = float(item)
    if math.hypot(sample["wind_north_mps"], sample["wind_east_mps"]) > 12 + 1e-11:
        raise ValueError("flight_weather: 수평 풍속은 12 m/s 이하여야 합니다.")
    return sample


def fields(value):
    """Preserve older records and cache keys when no weather was supplied."""
    return {"flight_weather": normalize(value)} if value is not None else {}


def wire_values(value):
    sample = normalize(value)
    if sample is None:
        raise ValueError("flight_weather: 기상 입력이 필요합니다.")
    return tuple(sample[field] for field in _RANGES)
