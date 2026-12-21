"""Import the vendored delivery as it expects to be imported, and keep it quiet.

The delivery's modules import one another by their own top-level names (`dynamic`, `kafc`), so its two roots go on
the import path rather than its files being rewritten. It prints while it loads an aircraft (battery layout, CG
shift, initial conditions): those prints are replaced inside its own modules, which leaves the files untouched and
other threads' output alone.
"""

from functools import lru_cache
from importlib import import_module
import json
from pathlib import Path
import sys
from threading import RLock
from types import SimpleNamespace
import warnings

PACKAGE = Path(__file__).parent
VENDOR, MANIFEST = PACKAGE / "vendor", PACKAGE / "MANIFEST.json"
ROOTS = (VENDOR / "kafc", VENDOR)
NAMES = ("dynamic", "kafc")


def manifest():
    """What is vendored: its source, declared versions, aircraft and file digests."""
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def _quiet(*args, **kwargs):
    pass


def _ours(module):
    origin = getattr(module, "__file__", None) or next(iter(getattr(module, "__path__", [])), None)
    return origin is not None and VENDOR in Path(origin).resolve().parents


_imports = RLock()


def vendor():
    """The delivery's entry points. Raises if it is not vendored or another package holds its names."""
    # lru_cache permits concurrent first calls. Only one flight may install
    # the top-level import roots and initialise the delivery's module names.
    with _imports:
        return _load_vendor()


@lru_cache(maxsize=1)
def _load_vendor():
    if not (VENDOR / "dynamic/physic/fdm_6dof.py").is_file():
        raise RuntimeError("VDT 사본이 없습니다. project_support/tools/update_vdt.py로 납품본을 들이세요.")
    for name in NAMES:
        if name in sys.modules and not _ours(sys.modules[name]):
            raise RuntimeError(f"다른 패키지가 '{name}' 이름을 쓰고 있어 VDT를 불러올 수 없습니다.")
    for root in ROOTS:
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
    # The battery's cooling relation takes log(0) in its first step; the value is not used.
    warnings.filterwarnings("ignore", category=RuntimeWarning, module=r"dynamic\.physic\.propulsion\.battery")
    fdm = import_module("dynamic.physic.fdm_6dof")
    environment = import_module("dynamic.physic.environment")
    lookup = import_module("dynamic.utils.lookuptable")
    kafc = import_module("kafc.vtol")
    for name, module in list(sys.modules.items()):
        if name.split(".")[0] in NAMES and module is not None:
            module.print = _quiet
    return SimpleNamespace(FDM6DOF=fdm.FDM6DOF, FlightController=kafc.FlightController, environment=environment,
                           LookupTable=lookup.LookupTable)


def mission_runtime():
    """The delivery's mission executor (it brings its WebSocket bridge's import with it)."""
    vendor()
    module = import_module("dynamic.sitl.mission_runtime")
    for name, loaded in list(sys.modules.items()):
        if name.split(".")[0] in NAMES and loaded is not None:
            loaded.print = _quiet
    return module.MissionRuntime
