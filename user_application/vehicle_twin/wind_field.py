"""Wind for a flight test: the mean wind, and on top of it gusts that differ from flight to flight.

The gusts are a sum of sines with seeded phases, so a flight repeats exactly when its seed is given
again and differs when it is not. Their strength follows the mean wind and the chosen intensity, as
the low-altitude turbulence tables do (MIL-F-8785C: about a tenth of the 20 ft wind for light air,
twice and three times that for moderate and severe); the slowest waves carry the most energy.
"""

from math import cos, hypot, log1p, pi, sin, sqrt
from random import Random

INTENSITIES = {
    "light": dict(name="약함", name_en="Light", share=0.10, floor_mps=0.3),
    "moderate": dict(name="보통", name_en="Moderate", share=0.20, floor_mps=0.6),
    "severe": dict(name="강함", name_en="Severe", share=0.30, floor_mps=1.0),
}
KINDS = {
    "steady": dict(name="일정풍", name_en="Steady", tip="세기와 방향이 변하지 않는 바람"),
    "gust": dict(name="돌풍", name_en="Gusts", tip="24초마다 풍속이 1.5배까지 커지는 돌풍"),
    "veer": dict(name="풍향 변화 돌풍", name_en="Veering gusts", tip="돌풍과 함께 풍향이 좌우 45°까지 변화"),
    "turbulence": dict(name="난류 (무작위)", name_en="Turbulence (random)", tip="평균풍에 무작위 변동을 더한 바람, 시험마다 다른 난수"),
}
WAVES = 14
SLOWEST_HZ, FASTEST_HZ, CORNER_HZ = 0.01, 1.2, 0.08
# The aircraft waits on the pad for six quiet seconds; the gusts arrive after it has left.
RAMP_START_S, RAMP_END_S = 8.0, 20.0
REFERENCE_HEIGHT_M, ROUGHNESS_M = 10., .03


class TurbulentWind:
    def __init__(self, base_ned, intensity="moderate", seed=0):
        if intensity not in INTENSITIES:
            raise ValueError("난류 세기를 확인하세요.")
        self.base = tuple(float(v) for v in base_ned)
        self.uniform = False
        mean = hypot(self.base[0], self.base[1])
        level = INTENSITIES[intensity]
        self.sigma = level["share"] * mean + level["floor_mps"]
        self.vertical_sigma = 0.5 * self.sigma
        # Along and across the mean wind (north when there is none), and up.
        self.along = (self.base[0] / mean, self.base[1] / mean) if mean > 1e-6 else (1.0, 0.0)
        random = Random(int(seed))
        ratio = (FASTEST_HZ / SLOWEST_HZ) ** (1 / (WAVES - 1))
        self.waves = []
        for sigma in (self.sigma, 0.8 * self.sigma, self.vertical_sigma):
            waves = []
            for index in range(WAVES):
                hz = SLOWEST_HZ * ratio ** index * random.uniform(0.85, 1.15)
                waves.append((2 * pi * hz, random.uniform(0, 2 * pi), 1 / sqrt(1 + (hz / CORNER_HZ) ** 2)))
            norm = sqrt(sum(weight * weight for _, _, weight in waves) / 2)
            self.waves.append([(omega, phase, sigma * weight / norm) for omega, phase, weight in waves])

    def at_height(self, time_s, agl_m):
        """A flat, open pad. The input and seed describe free air at 10 m and above.

        Use a neutral logarithmic horizontal profile. The normal fluctuation
        meets the impermeable surface at zero and joins free air with zero slope.
        """
        raw = self(time_s)
        if self.uniform or agl_m >= REFERENCE_HEIGHT_M:
            return raw
        height = max(0., agl_m)
        share = height / REFERENCE_HEIGHT_M
        horizontal = log1p(height / ROUGHNESS_M) / log1p(REFERENCE_HEIGHT_M / ROUGHNESS_M)
        return raw[0] * horizontal, raw[1] * horizontal, raw[2] * share * (2. - share)

    def __call__(self, time_s):
        ramp = max(0.0, min(1.0, (time_s - RAMP_START_S) / (RAMP_END_S - RAMP_START_S)))
        if ramp == 0:
            return self.base
        ramp *= ramp * (3 - 2 * ramp)
        along, across, up = (ramp * sum(amplitude * sin(omega * time_s + phase) for omega, phase, amplitude in waves)
                             for waves in self.waves)
        ax, ay = self.along
        return (self.base[0] + along * ax - across * ay, self.base[1] + along * ay + across * ax, self.base[2] - up)


def check_wind(raw=None):
    """A flight test's wind: speed, the bearing it blows from, its kind and, for turbulence, intensity and seed."""
    wind = dict(speed_mps=0.0, from_deg=270.0, kind="steady", intensity="moderate", seed=0)
    if raw is not None:
        if not isinstance(raw, dict) or raw.keys() - wind.keys():
            raise ValueError("바람 설정 형식을 확인하세요.")
        wind.update(raw)
    number = lambda v: type(v) in (int, float) and v == v and abs(v) < 1e6
    if not number(wind["speed_mps"]) or not 0 <= wind["speed_mps"] <= 15:
        raise ValueError("풍속은 0~15 m/s로 정하세요.")
    if not number(wind["from_deg"]) or not -360 <= wind["from_deg"] <= 720:
        raise ValueError("풍향은 0~360°로 정하세요.")
    if wind["kind"] not in KINDS or wind["intensity"] not in INTENSITIES:
        raise ValueError("바람 종류와 난류 세기를 확인하세요.")
    if type(wind["seed"]) is not int or not 0 <= wind["seed"] < 2 ** 31:
        raise ValueError("난수 번호를 확인하세요.")
    wind["from_deg"] = wind["from_deg"] % 360
    return wind


def wind_inputs(wind):
    """What the KP-2 runtime is given for a checked wind: the mean (north, east, down), the profile's name and the field."""
    bearing = wind["from_deg"] * pi / 180
    base = (-wind["speed_mps"] * cos(bearing), -wind["speed_mps"] * sin(bearing), 0.0)
    if wind["kind"] == "turbulence":
        return base, "turbulence", TurbulentWind(base, wind["intensity"], wind["seed"])
    return base, wind["kind"], None
