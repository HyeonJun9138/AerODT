"""Install the operator-supplied VDT Python binding in the local build environment."""

import argparse
import hashlib
from importlib.machinery import EXTENSION_SUFFIXES
import json
from pathlib import Path
import shutil
import tempfile

DESTINATION = Path(__file__).resolve().parents[2] / "project_support/environment/vdt_kfds"


def install(vdt, destination=DESTINATION):
    bindings = vdt / "dthub/dthub/api/kfds"
    name = next(("_jsbsim" + s for s in EXTENSION_SUFFIXES if (bindings / ("_jsbsim" + s)).is_file()), None)
    if name is None:
        raise ValueError("이 Python 버전에 맞는 DTHub KFDS 바인딩이 없습니다.")
    src = bindings / name
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        copy = Path(tmp) / name
        shutil.copyfile(src, copy)
        digest = hashlib.sha256(copy.read_bytes()).hexdigest()
        copy.replace(destination / name)
        manifest = Path(tmp) / "binding.json"
        manifest.write_text(json.dumps(dict(filename=name, sha256=digest), indent=2) + "\n", encoding="utf-8")
        manifest.replace(destination / "binding.json")
    return digest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("vdt", type=Path)
    print(install(parser.parse_args().vdt))
