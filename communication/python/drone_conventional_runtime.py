"""The civil runway aircraft, flown in C++: platform/server/drone_conventional. Local position uses north/east/up."""
import json
from pathlib import Path

from foundation.native import load

ConventionalDroneRuntime = load("drone_conventional_runtime").ConventionalDroneRuntime
_PROFILE = Path(__file__).resolve().parents[2] / "models/packages/vehicles/air/civil_fixed_wing/1.0.0/profiles.json"


def load_profiles():
    """Return model metadata from the versioned package compiled into the extension."""
    return json.loads(_PROFILE.read_text(encoding="utf-8"))["models"]
