"""The weather a flight begins in: six numbers for the native flight, none left out.

temperature_c and pressure_hpa where the flight starts, wind_north_mps and wind_east_mps towards north and east,
rain_mm_h, and snow_water_mm_h as melted water. The bounds are those of the simulation, not limits of the aircraft.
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


def wire_values(value):
    """{"version": 1, <the six names>: number} -> the numbers in the order the native library reads them."""
    if (not isinstance(value, dict) or type(value.get("version")) is not int
            or value["version"] != 1 or set(value) != {"version", *_RANGES}):
        raise ValueError("flight_weather: 출발 기상 형식 또는 버전이 맞지 않습니다.")
    numbers = []
    for name, (low, high) in _RANGES.items():
        if type(value[name]) not in (int, float) or not low <= value[name] <= high:
            raise ValueError(f"flight_weather.{name}: {low}~{high} 사이의 숫자가 필요합니다.")
        numbers.append(float(value[name]))
    if math.hypot(numbers[2], numbers[3]) > 12 + 1e-11:
        raise ValueError("flight_weather: 수평 풍속은 12 m/s 이하여야 합니다.")
    return tuple(numbers)
