"""On-disk primitives shared by the three offline camera readers."""
import hashlib
import io
import json
import os
import re
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile

import numpy as np

from digital_twin.contracts.landing_camera import ContractError, FrameKey, SCHEMA_VERSION


def integer(value, field, minimum=0):
    if type(value) is not int or value < minimum:
        raise ContractError(field, value)
    return value


def identifier(value, field):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", value):
        raise ContractError(field, value)
    return value


def checksum(value):
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{64}", value):
        raise ContractError("checksum", value)
    return value


def fields_of(record, names, *, versioned=True):
    if not isinstance(record, dict):
        raise ContractError("record", "expected a JSON object")
    expected = set(names.split())
    if versioned:
        version = record.get("schema_version")
        if type(version) is not int or version != SCHEMA_VERSION:
            raise ContractError("unsupported_version", version)
        expected.add("schema_version")
    extra = record.keys() - expected
    if extra:
        raise ContractError("unexpected_field", sorted(extra))
    missing = expected - record.keys()
    if missing:
        raise ContractError("missing_field", sorted(missing))


KEY_FIELDS = "episode_id camera_id frame_id"


def frame_key(row):
    return FrameKey(identifier(row["episode_id"], "episode_id"), identifier(row["camera_id"], "camera_id"),
                    integer(row["frame_id"], "frame_id"))


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ContractError("duplicate_field", key)
        result[key] = value
    return result


def _invalid_constant(value):
    raise ContractError("json", f"non-finite JSON number {value}")


def _decode(text, location):
    try:
        return json.loads(text, object_pairs_hook=_unique_object, parse_constant=_invalid_constant)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise ContractError("json", location) from exc


def read_json(path):
    return _decode(Path(path).read_bytes(), path)


def records(path):
    with Path(path).open("rb") as stream:
        for number, line in enumerate(stream, 1):
            yield _decode(line, f"{path}:{number}")


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            + "\n").encode("utf-8")


def file_sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checked_path(base, name, folder):
    if not isinstance(name, str):
        raise ContractError("asset_path", name)
    parts = PurePosixPath(name).parts
    if (len(parts) < 2 or parts[0] != folder or "\\" in name or ":" in name or "\0" in name
            or ".." in parts or "/".join(parts) != name):
        raise ContractError("asset_path", name)
    boundary = Path(base).resolve() / folder
    resolved = (Path(base) / name).resolve()
    if not resolved.is_relative_to(boundary):
        raise ContractError("asset_path", name)
    return resolved


@dataclass(frozen=True, slots=True)
class Asset:
    path: str
    sha256: str

    @classmethod
    def parse(cls, row, base, folder):
        fields_of(row, "path sha256", versioned=False)
        checked_path(base, row["path"], folder)
        return cls(row["path"], checksum(row["sha256"]))

    def read(self, base, folder):
        path = checked_path(base, self.path, folder)
        try:
            payload = path.read_bytes()
        except FileNotFoundError as exc:
            raise ContractError("missing_asset", self.path) from exc
        if hashlib.sha256(payload).hexdigest() != self.sha256:
            raise ContractError("checksum", self.path)
        return payload


@contextmanager
def atomic_writer(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            yield stream
            stream.close()  # Windows cannot replace an open file.
            os.replace(temporary, path)
        finally:
            stream.close()
            temporary.unlink(missing_ok=True)


def store_asset(base, folder, suffix, payload):
    digest = hashlib.sha256(payload).hexdigest()
    name = f"{folder}/{digest}.{suffix}"
    path = checked_path(base, name, folder)
    if not path.exists() or file_sha256(path) != digest:
        with atomic_writer(path) as stream:
            stream.write(payload)
    return {"path": name, "sha256": digest}


def store_array(directory, values):
    buffer = io.BytesIO()
    np.save(buffer, values, allow_pickle=False)
    return store_asset(directory, "maps", "npy", buffer.getvalue())


def check_array(values, shape, dtype, field):
    if not isinstance(values, np.ndarray) or values.shape != shape or values.dtype != np.dtype(dtype):
        raise ContractError("map_format", f"{field} requires {dtype} {shape}")


def read_array(directory, ref, shape, dtype, field):
    buffer = io.BytesIO(Asset.parse(ref, directory, "maps").read(directory, "maps"))
    try:
        values = np.lib.format.read_array(buffer, allow_pickle=False)
    except (ValueError, EOFError, OSError) as exc:
        raise ContractError("map_format", field) from exc
    check_array(values, shape, dtype, field)
    if buffer.read(1):
        raise ContractError("map_format", f"trailing bytes: {field}")
    values.setflags(write=False)
    return values


def check_depth(z_m, valid):
    if not (np.isfinite(z_m[valid]).all() and (z_m[valid] > 0).all() and np.isnan(z_m[~valid]).all()):
        raise ContractError("depth", "valid optical z must be finite and positive; unknown pixels carry NaN")
