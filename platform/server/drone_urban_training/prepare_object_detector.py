"""Install the original camera instance detector in the local model registry after SHA-256 verification."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import tempfile
from urllib.request import urlopen

from user_application.apps.web_dashboard.domains.camera_instances import MODEL_NAME, MODEL_SHA256, MODEL_URL


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-file",type=Path)
    args=parser.parse_args()
    target=Path(__file__).resolve().parents[3]/"data/workspace/models/drone_urban/pretrained"/MODEL_NAME
    target.parent.mkdir(parents=True,exist_ok=True)
    if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest()==MODEL_SHA256:
        print(target);return
    with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:
        tmp=Path(f.name)
    try:
        with (args.from_file.open("rb") if args.from_file else urlopen(MODEL_URL,timeout=90)) as src,tmp.open("wb") as out:
            shutil.copyfileobj(src,out)
        if hashlib.sha256(tmp.read_bytes()).hexdigest()!=MODEL_SHA256:raise ValueError("Unexpected detector weights")
        os.replace(tmp,target)
        print(target)
    finally:
        tmp.unlink(missing_ok=True)


if __name__=="__main__":
    main()
