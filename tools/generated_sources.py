"""C++ that is not written but made from the figures of the models, for tools/build_calculation.py.

Two kinds, made by models/compiler as in the CMake build: tables included by a flight model (`#include "drone_profiles.inc"`)
and one source for each compiled model package, which holds its loader (`LoadCivilHexRuntimeConfig`). Both are made when a
source asks for them, into data/workspace/build/aerodt/generated, and only written when their text changes.
"""
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'models/compiler'))
import compile_civil_profiles  # noqa: E402
import compile_uam_package  # noqa: E402

FOLDER = ROOT / 'data/workspace/build/aerodt/generated'
LOADER = re.compile(r'\bLoad\w+RuntimeConfig\b')
# The loader of a compiled model package and the package below models/packages/vehicles/air.
PACKAGES = {
    'LoadAeroDTAirTaxiRuntimeConfig': 'tiltrotor_uam/aerodt_airtaxi',
    'LoadAeroDTQuadrotorRuntimeConfig': 'multirotor/aerodt_quadrotor',
    'LoadCivilHexRuntimeConfig': 'multirotor/hex_pro',
    'LoadCivilPusherRuntimeConfig': 'multirotor/vtol_pusher',
    'LoadKp2MiniRuntimeConfig': 'multirotor/kp2_mini',
}


def table(name):
    """The included table of this name, or None when it is no table."""
    return compile_civil_profiles.write_table(name, FOLDER) if name in compile_civil_profiles.TABLES else None


def package_sources(text):
    """The sources of the packages whose loaders a C++ source names."""
    return [_package(symbol) for symbol in sorted(set(LOADER.findall(text)) & PACKAGES.keys())]


def _package(symbol):
    package = ROOT / 'models/packages/vehicles/air' / PACKAGES[symbol]
    target, fresh = FOLDER / f'{package.name}.cpp', FOLDER / f'{package.name}.{os.getpid()}.new'
    FOLDER.mkdir(parents=True, exist_ok=True)
    compile_uam_package.compile_package(package, fresh, symbol)
    if target.is_file() and target.read_bytes() == fresh.read_bytes():
        fresh.unlink()
    else:
        os.replace(fresh, target)
    return target
