"""Identify the deployed rules and native binary used to execute a flight."""
import hashlib
import json
import os
from pathlib import Path
import re

from communication.python.native_model_artifacts import model_folder
from foundation.native import library_paths
from foundation.plain import plain

_MODEL = re.compile(r'(?:lib)?aerodt_uam_(?:pilot|manual|flight_runner)_[a-z0-9_]+(?:\.dll|\.so|\.exe)?')
# A model named here flies in place of the built one.
_NAMED = ('AERODT_UAM_PILOT_LIBRARY','AERODT_UAM_MANUAL_LIBRARY','AERODT_UAM_FLIGHT_RUNNER')


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False,default=plain).encode()).hexdigest()[:16]


def flight_models(root):
    """The files that fly the aircraft."""
    built={path for path in model_folder(root).glob('*aerodt_uam_*') if _MODEL.fullmatch(path.name)}
    return built|{Path(os.environ[name]) for name in _NAMED if os.environ.get(name)}


def operating_revision(root=None):
    root=Path(root or Path(__file__).resolve().parents[4]);paths=[]
    for name in ('solutions/aam/integrated_operations/mission','engine/simulation'):
        paths.extend((root/name).glob('*.py'))
        # The rules that are C++ stand below the Python modules they replace.
        paths.extend((root/name/'src').glob('*.cpp'));paths.extend((root/name/'include').rglob('*.hpp'))
    paths+=[root/'communication/python/native_pilot.py',root/'communication/python/src/native_pilot.cpp']
    # What was built from them and flies: the calculations of the day and the models of the aircraft.
    paths.extend(library_paths());paths.extend(flight_models(root))
    def name(path):return path.relative_to(root).as_posix() if path.is_relative_to(root) else path.name
    hashes={name(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(paths) if p.is_file()}
    return {'revision':digest(hashes),'files':hashes}
