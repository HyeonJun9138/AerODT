"""Install the pinned HITNet ETH3D ONNX weights into the local inference registry."""

import argparse
import hashlib
import os
from pathlib import Path
import tarfile
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

from intelligence.training.drone_urban.terrain_stereo import MODEL_ARCHIVE, MODEL_MEMBER, MODEL_NAME, MODEL_SHA256


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-file", type=Path)
    args = parser.parse_args()
    folder = Path(__file__).resolve().parents[3] / "data/workspace/models/drone_urban/pretrained"
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / MODEL_NAME
    if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == MODEL_SHA256:
        print(target)
        return
    if args.from_file:
        raw = args.from_file.read_bytes()
    else:
        with urlopen(MODEL_ARCHIVE, timeout=90) as response, tarfile.open(
            fileobj=response, mode="r|gz"
        ) as archive:
            member = next(
                (m for m in archive if m.name == MODEL_MEMBER and m.isfile() and m.size < 4000000), None
            )
            if member is None:
                raise ValueError("HITNet graph missing from archive")
            raw = archive.extractfile(member).read()
    if hashlib.sha256(raw).hexdigest() != MODEL_SHA256:
        raise ValueError("Unexpected HITNet graph digest")
    with NamedTemporaryFile(dir=folder, delete=False) as stream:
        temp = Path(stream.name)
        stream.write(raw)
    try:
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)
    print(target)


if __name__ == "__main__":
    main()
