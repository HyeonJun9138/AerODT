"""A multirotor from its package: the airframe database and the control profile, and what follows from them.

The package (`models/packages/vehicles/air/multirotor/<id>/`) holds the physical description in the
aircraft's own reference frame (origin on the ground below the centre of the rotor array, x forward, y right, z up,
at the bottom of the skids) and the controller's profile. This file reads the two documents. What follows from them
(mass, centre of gravity, inertia, rotor hubs, rotor and motor models, skids) is calculated in C++:
src/multirotor_airframe.cpp. `derived()` is the summary the package keeps next to its inputs (`airframe.json`
"derived"); `tools/volocity_package.py` writes it and the tests check it is current.
"""

from functools import lru_cache
import json
from pathlib import Path

from foundation import native

_native = native.load("multirotor_airframe")
ROOT = Path(__file__).resolve().parents[3]
PACKAGES = ROOT / "models/packages/vehicles/air/multirotor"
G = _native.G
RHO_SEA_LEVEL = _native.RHO_SEA_LEVEL
mass_properties = _native.mass_properties
rotor_layout = _native.rotor_layout


class Airframe(_native.Airframe):
    """The numbers of a package (C++), with the documents they came from."""

    def __init__(self, data, profile, package, mass_kg=None):
        super().__init__(data, profile, mass_kg)
        self.data, self.profile, self.package = data, profile, package

    def battery(self):
        return dict(self.data["battery"])


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=8)
def _package(model_id):
    folder = PACKAGES / model_id
    if not (folder / "airframe.json").is_file():
        raise ValueError(f"등록되지 않은 멀티로터 기체입니다: {model_id}")
    return folder, _read(folder / "airframe.json"), _read(folder / "profile.json")


def load(model_id="volocity", *, mass_kg=None):
    """The airframe of a multirotor package. `mass_kg`: fly at another mass; the difference sits with the payload
    (added or taken away at the payload's centre)."""
    folder, data, profile = _package(model_id)
    # Private copies: nothing a flight does may change the cached package.
    return build(json.loads(json.dumps(data)), json.loads(json.dumps(profile)), folder, mass_kg=mass_kg)


def build(data, profile, folder=None, *, mass_kg=None):
    """An airframe from the package's two documents as dictionaries (a package being edited, for one)."""
    return Airframe(data, profile, folder or PACKAGES / data["id"], mass_kg)
