"""Choose only exposed KP-2A drive components for a detail export.

The source blueprint is the authority. This filter must not quietly substitute
the static placeholder aircraft or the extremely dense hidden battery cells.
"""

from collections import Counter


_REQUIRED = frozenset({
    "KP2A_TiltRotor_L", "KP2A_TiltRotor_R",
    "KP2A_Parts_KP2A_TiltRotorCover_L",
    "KP2A_Parts_KP2A_TiltRotorCover_R",
    "KP2A_PublicParts_PropellerA_CW_L",
    "KP2A_PublicParts_PropellerA_CCW_R",
    "KP2A_PublicParts_PropellerB_CCW_L",
    "KP2A_PublicParts_PropellerB_CW_R",
})
_DETAIL_TOKENS = ("TiltRotor", "PropellerA_", "PropellerB_", "Gearbox_", "Inverter_", "Motor_")


def _canonical(name: str) -> str:
    return name.removesuffix("_GEN_VARIABLE")


def select_kp2a_components(names: list[str]) -> set[str]:
    """Return selected component names, rejecting ambiguous essential parts."""
    counts = Counter(_canonical(name) for name in names)
    wrong = {name: counts[name] for name in _REQUIRED if counts[name] != 1}
    if wrong:
        raise ValueError(f"KP-2A source parts missing or duplicated: {wrong}")
    selected = {
        name for name in names
        if "Battery" not in name and any(token in name for token in _DETAIL_TOKENS)
    }
    duplicates = [name for name, count in Counter(names).items() if count > 1 and name in selected]
    if duplicates:
        raise ValueError(f"KP-2A source parts duplicated: {duplicates}")
    return selected


def optional_kp2a_selection(names: list[str], *, enabled: bool) -> set[str] | None:
    """None means the existing exporter should keep every visible component."""
    return select_kp2a_components(names) if enabled else None
