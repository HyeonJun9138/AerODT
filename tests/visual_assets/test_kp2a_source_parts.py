"""The high-detail export must never pick an arbitrary KP-2A mesh."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str((Path(__file__).resolve().parents[2] / 'project_support') / "tools" / "visual_assets"))

NAMES = [
    "KP2A_TiltRotor_L", "KP2A_TiltRotor_R",
    "KP2A_Parts_KP2A_TiltRotorCover_L", "KP2A_Parts_KP2A_TiltRotorCover_R",
    "KP2A_PublicParts_PropellerA_CW_L", "KP2A_PublicParts_PropellerA_CCW_R",
    "KP2A_PublicParts_PropellerB_CCW_L", "KP2A_PublicParts_PropellerB_CW_R",
    "KP2A_PublicParts_Motor_CW_L", "KP2A_PublicParts_Gearbox_CW_L",
    "KP2A_PublicParts_Inverter_CW_L", "KP2A_BatteryParts_BatteryCell_B_L",
    "KP2A_Parts_KP2A_Body",
]


def test_selects_mechanism_without_internal_batteries_or_body():
    from kp2a_source_parts import select_kp2a_components
    selected = select_kp2a_components(NAMES)
    assert len(selected) == 11
    assert "KP2A_BatteryParts_BatteryCell_B_L" not in selected
    assert "KP2A_Parts_KP2A_Body" not in selected


@pytest.mark.parametrize("broken", [
    [name for name in NAMES if name != "KP2A_PublicParts_PropellerA_CW_L"],
    NAMES + [NAMES[0]],
])
def test_rejects_missing_or_duplicate_essential_part(broken):
    from kp2a_source_parts import select_kp2a_components
    with pytest.raises(ValueError):
        select_kp2a_components(broken)


def test_non_kp2a_export_keeps_the_existing_all_components_policy():
    from kp2a_source_parts import optional_kp2a_selection, select_kp2a_components
    assert optional_kp2a_selection(NAMES, enabled=False) is None
    assert optional_kp2a_selection(NAMES, enabled=True) == select_kp2a_components(NAMES)
