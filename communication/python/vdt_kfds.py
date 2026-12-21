"""Load the optional operator-supplied KFDS binding independently of stock JSBSim."""

from functools import lru_cache
import hashlib
from importlib import import_module
from importlib.machinery import EXTENSION_SUFFIXES
from importlib.util import find_spec, module_from_spec, spec_from_file_location
import json
from pathlib import Path

DIRECTORY = Path(__file__).resolve().parents[2] / "project_support/environment/vdt_kfds"


def available():
    return (DIRECTORY / "binding.json").is_file() and any(
        (DIRECTORY / ("_jsbsim" + suffix)).is_file() for suffix in EXTENSION_SUFFIXES
    )


@lru_cache(maxsize=1)
def original_exec():
    manifest = json.loads((DIRECTORY / "binding.json").read_text(encoding="utf-8"))
    if manifest["filename"] not in {"_jsbsim" + s for s in EXTENSION_SUFFIXES}:
        raise RuntimeError("VDT 바인딩과 Python 버전이 다릅니다.")
    path = DIRECTORY / manifest["filename"]
    if hashlib.sha256(path.read_bytes()).hexdigest() != manifest["sha256"]:
        raise RuntimeError("설치한 VDT 바인딩의 지문이 다릅니다.")
    # The vendor's Cython initializer registers the hardcoded name jsbsim._jsbsim
    # if that slot is empty. Reserve it for the installed stock package first.
    if find_spec("jsbsim") is not None:
        import_module("jsbsim._jsbsim")
    spec = spec_from_file_location("aerodt_kfds._jsbsim", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.FGFDMExec
