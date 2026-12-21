"""Height landmarks for a rotor-to-wing procedure. Read the same landmarks backwards on arrival."""

from typing import NamedTuple


class ProcedureLevels(NamedTuple):
    hover: float
    rotor_end: float
    wing_entry: float


# Landmarks in flight order: established hover, start of nacelle travel, end of nacelle travel.
# The wing segment joins wing_entry to the operator's cruise altitude.
PROCEDURES = {
    "T1": ("고도 유지", "Level", "수평 역천이", ("cruise", "cruise", "cruise"),
           "순항 고도에서 수평 천이", "순항 고도에서 수평 역천이 후 로터로 하강"),
    "T2": ("천이 중 상승", "Climbing conversion", "고정익 상승 후 하강 역천이", ("cruise", "cruise", "above"),
           "순항 고도에서 상승 천이 후 고정익으로 순항 고도까지 하강", "고정익으로 먼저 상승한 뒤 역천이하며 순항 고도로 하강"),
    "T3": ("천이 중 하강", "Descending conversion", "고정익 하강 후 상승 역천이", ("cruise", "cruise", "below"),
           "순항 고도에서 하강 천이 후 고정익으로 순항 고도까지 상승", "고정익으로 먼저 하강한 뒤 역천이하며 순항 고도로 상승"),
    "T4": ("로터 전진 상승 후 상승 천이", "Rotor climb into conversion", "하강 역천이 후 로터 전진 하강", ("low", "rotor", "cruise"),
           "이륙 고도에서 로터로 전진 상승하고 천이하며 순항 고도에 도달", "순항 고도에서 하강 역천이 후 로터로 전진 하강해 도착 호버"),
    "T5": ("천이 후 고정익 상승", "Wing climb after conversion", "고정익 하강 후 수평 역천이", ("low", "low", "low"),
           "이륙 고도에서 수평 천이 후 고정익으로 순항 고도까지 상승", "고정익으로 도착 고도까지 하강 후 수평 역천이"),
}
PRESETS = {key: dict(name=f"{key} {name}", name_en=f"{key} {english}", reverse_name=f"{key} {reverse_name}", levels=levels,
                     tip=departure, reverse_tip=arrival, plan=dict(departure_procedure=key))
           for key, (name, english, reverse_name, levels, departure, arrival) in PROCEDURES.items()}


def procedure_ids(plan):
    departure = plan.get("departure_procedure", "custom")
    arrival = plan.get("arrival_procedure", "mirror")
    return departure, departure if arrival == "mirror" else arrival


def procedure_levels(procedure, low, cruise, change):
    if procedure == "custom":
        return None
    # T4 leaves the selected height change for the tilt, and at least half the rise for rotor travel.
    values = dict(low=low, cruise=cruise, above=cruise + change, below=cruise - change,
                  rotor=cruise - min(change, (cruise - low) / 2))
    return ProcedureLevels(*(values[key] for key in PRESETS[procedure]["levels"]))


def tilt_height(start, end, progress):
    p = max(0., min(1., progress))
    return start + (end - start) * p * p * (3 - 2 * p)
