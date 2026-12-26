"""The KADA VDT delivery behind AeroDT's plant contract.

`vendor/` is the delivery, byte for byte (tools/update_vdt.py replaces it; MANIFEST.json says
what it is). Nothing in it is edited here. What AeroDT adds stands beside it: `loader` imports it, `database`
reads its aircraft, `plant` flies its six-degree-of-freedom model, `controller` flies it with the delivery's own
control law, `fast` replaces its slowest arithmetic with the same arithmetic done quicker, checked against it.
The calculation itself is C++ (`native_plant` opens the plant, `runtime` flies it with AeroDT's own control law, `definition`
describes its aircraft to that law); `plant`, `fast` and `loader` remain to prove it against the delivery.
`aerodt_control.json` holds what differs on this plant.
"""

from .controller import KafcController, VdtMission
from .database import AircraftData, aircraft_ids, database_path, read, snapshot
from .loader import VENDOR
from .plant import VdtPlant

SETUP_REFUSAL = "신규 VDT 동역학은 VDT 납품 DB를 그대로 비행합니다. 모델 구성을 기본으로 되돌리거나 Python 전동계를 선택하세요."


def available():
    """Whether a delivery is vendored (its plant and at least one aircraft), without importing it."""
    return (VENDOR / "dynamic/physic/fdm_6dof.py").is_file() and any((VENDOR / "db").glob("*/0_initial.csv"))


def setup_refusal(receipt, model_id):
    """Why an aircraft configured in AeroDT cannot fly on the delivery's plant, or None. The plant flies the
    delivery's own database, so edited values, an imported model or another aircraft's aerodynamics would be lost."""
    if receipt and (receipt.get("field_edits") or receipt.get("cell_edits") or receipt.get("imported")
                    or receipt.get("aero_source") not in (None, model_id)):
        return SETUP_REFUSAL
    return None


__all__ = ["AircraftData", "KafcController", "SETUP_REFUSAL", "VdtMission", "VdtPlant", "aircraft_ids", "available",
           "database_path", "read", "setup_refusal", "snapshot"]
