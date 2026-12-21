"""Publish a static-batched KP-2A flight visual without changing its refined source."""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import tempfile
from pathlib import Path

from static_mesh_batch import batch_glb


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def publish_batched(source: Path, metadata_path: Path, output: Path,
                    *, expected_sha256: str, refined_input: Path | None = None) -> dict:
    source, metadata_path, output = map(Path, (source, metadata_path, output))
    if source.resolve() == output.resolve():
        raise ValueError("refined source and batched output must differ")
    if sha(source) != expected_sha256:
        raise ValueError("source SHA mismatch")
    metadata_before = metadata_path.read_bytes()
    metadata = json.loads(metadata_before)
    flight = metadata["flight_visual"]
    selected_path = flight.get("path")
    if selected_path not in (source.name, output.name):
        # Immediately after rebuilding the lining the selected visual is the refined
        # airframe. The cockpit builder batches its finished derivative from a work folder.
        if (not selected_path or refined_input is None or refined_input.resolve() != (metadata_path.parent / selected_path).resolve()
                or sha(refined_input) != flight.get("sha256")):
            raise ValueError("flight visual path does not name the refined source or batched output")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix="kp2a_batch_", suffix=".glb",
                                     dir=output.parent, delete=False) as handle:
        temp = Path(handle.name)
    temp_meta = None
    try:
        report = batch_glb(source, metadata, temp, expected_sha256)
        if sha(source) != expected_sha256 or metadata_path.read_bytes() != metadata_before:
            raise ValueError("input changed during KP-2A batching")
        published = copy.deepcopy(metadata)
        chosen = published["flight_visual"]
        chosen.update(path=output.name, bytes=temp.stat().st_size, sha256=sha(temp))
        suffix = " Static meshes are grouped by material and motion boundary for the flight display."
        if suffix not in chosen.get("note", ""):
            chosen["note"] = chosen.get("note", "").rstrip() + suffix
        with tempfile.NamedTemporaryFile(prefix="kp2a_batch_asset_", suffix=".json",
                                         dir=metadata_path.parent, delete=False) as handle:
            temp_meta = Path(handle.name)
        temp_meta.write_text(json.dumps(published, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if sha(source) != expected_sha256 or metadata_path.read_bytes() != metadata_before:
            raise ValueError("input changed during KP-2A publication")
        os.replace(temp, output)
        os.replace(temp_meta, metadata_path)
        return report
    finally:
        temp.unlink(missing_ok=True)
        if temp_meta is not None:
            temp_meta.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--metadata", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--expected-sha256", required=True)
    args = parser.parse_args()
    result = publish_batched(args.source, args.metadata, args.output,
                             expected_sha256=args.expected_sha256)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
