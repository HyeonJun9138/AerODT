"""Model Library: how much of a day's demand belongs to each vertiport. Calculated in C++: src/demand_ratios.cpp."""
from foundation.native import load

_native = load("demand_ratios")

SCHEMA_VERSION = 1
SOURCE = _native.SOURCE
DEPARTURE_SHARES = _native.DEPARTURE_SHARES
ARRIVAL_SHARES = _native.ARRIVAL_SHARES
PLACE_NAMES = _native.PLACE_NAMES
DEFAULT_WEIGHT = _native.DEFAULT_WEIGHT
WEIGHT_STEP = _native.WEIGHT_STEP
WEIGHT_MIN = _native.WEIGHT_MIN
WEIGHT_MAX = _native.WEIGHT_MAX
DIRECTIONS = _native.DIRECTIONS

average_share = _native.average_share
weight_of = _native.weight_of
clamp_weight = _native.clamp_weight
defaults_for = _native.defaults_for
shares = _native.shares
validate = _native.validate
summary = _native.summary


def describe():
    """Everything the panel needs to draw and bound the control."""
    return {
        "schema_version": SCHEMA_VERSION,
        "source": SOURCE,
        "default_weight": DEFAULT_WEIGHT,
        "step": WEIGHT_STEP,
        "min": WEIGHT_MIN,
        "max": WEIGHT_MAX,
        "directions": list(DIRECTIONS),
        "note": ("100%가 평균 버티포트입니다. 받은 서울시 통행 비율을 평균 대비로 환산해 "
                 "10% 단위로 반올림한 값이 기본값이며, 자료에 없는 곳은 100%에서 시작합니다."),
        "places": [{"source": source, "name": place,
                    "departure_share": DEPARTURE_SHARES.get(source),
                    "arrival_share": ARRIVAL_SHARES.get(source)}
                   for source, place in PLACE_NAMES.items()],
    }
