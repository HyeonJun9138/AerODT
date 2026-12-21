"""Copy the existing desktop installation without changing the live workspace."""
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
from uuid import uuid4

from data.simulation.storage_layout import Installation, active_storage, atomic_json, plain
from data.simulation.storage_migration import (
    DATABASES, TREES, check_sidecar, copy_database, eligible, file_hash, require_space,
)
from user_application.apps.web_dashboard.protected_file import read_protected, save_protected


def _tree(root, path):
    if not plain(path):
        return
    if path.is_file():
        check_sidecar(path)
        yield path.relative_to(root)
        return
    for child in path.iterdir():
        if child.name.startswith("mumt") or child.name in ("__pycache__", ".git"):
            continue
        yield from _tree(root, child)


def _operational_files(original):
    """Historical developer runs share the logger directory. Keep their flight data, not build trees."""
    for tree in sorted(TREES - {"terrain", "imagery", "space_assets", "logs"}):
        for rel in _tree(original, original / tree):
            if rel.parts[0] == "settings" and (rel.name.startswith(("server_watch", "web_release"))
                                               or rel.name == "network_access.json"):
                continue
            if eligible(rel.parts):
                yield rel
    for name in ("terrain/radio_areas", "terrain/radio_sources", "terrain/user_dem",
                 "imagery/ngii_ortho/package", "space_assets/web"):
        for rel in _tree(original, original / name):
            if eligible(rel.parts):
                yield rel
    published = set()
    for model in (original / "models").glob("*/*.json"):
        if plain(model):
            published.update(re.findall(rb"\d{8}T\d{6}Z-[0-9a-f]{8}", model.read_bytes()))
    runs = original / "logs/runs"
    if plain(runs):
        for folder in runs.iterdir():
            if not re.fullmatch(r"\d{8}T\d{6}Z-[a-f0-9]{8}", folder.name) or not plain(folder):
                continue
            if folder.name.encode() in published:
                for rel in _tree(original, folder):
                    if eligible(rel.parts):
                        yield rel
            else:
                for file in folder.iterdir():
                    check_sidecar(file)
                    if (file.suffix in (".json", ".jsonl", ".csv", ".sqlite3", ".glb", ".onnx", ".npz")
                            and plain(file) and file.is_file()):
                        yield file.relative_to(original)


def _stamp(path):
    s = path.stat()
    return [s.st_size, s.st_mtime_ns, s.st_ino]


def _source_stamp(path):
    info = _stamp(path)
    if path.suffix.lower() in DATABASES:
        wal = Path(str(path) + "-wal")
        if plain(wal) and wal.stat().st_size:
            info.extend(_stamp(wal))
    return info


def _transfer(src, dst, previous, *, final=False):
    db = src.suffix.lower() in DATABASES
    before = _source_stamp(src)
    existing = None
    if plain(dst):
        if previous and previous["target"] == _stamp(dst) and previous["source"] == before:
            # Timestamps are a shortcut during staging only. At the stopped-server
            # boundary re-read files and capture committed SQLite pages again.
            if not final or (not db and file_hash(src) == previous["sha256"]):
                return previous
        # Never replace an edited destination, even when its file time was restored.
        existing = file_hash(dst)
        if not previous or existing != previous["sha256"]:
            if db or file_hash(src) != existing or _source_stamp(src) != before:
                raise ValueError("Staging target has unrelated changes")
            return dict(source=before, target=_stamp(dst), sha256=existing)
    dst.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(dir=dst.parent) as td:
        tmp = Path(td) / "copy"
        if db:
            copy_database(src, tmp)
        else:
            require_space(dst.parent, before[0])
            shutil.copy2(src, tmp)
        digest = file_hash(tmp)
        if (not db and file_hash(src) != digest) or ((not db or final) and _source_stamp(src) != before):
            raise OSError("Source changed. Retry preparation.")
        if existing != digest:
            os.replace(tmp, dst)
    return dict(source=before, target=_stamp(dst), sha256=digest)


def _providers(stage, *, verify=False):
    hashes = {}
    if os.name != "nt":
        return hashes
    from user_application.apps.web_dashboard.credentials import PROVIDERS, _values
    folder = stage.program / "configs/web_dashboard/credentials"
    for name in PROVIDERS:
        secured = folder / (name + ".dpapi")
        legacy = folder / (name + ".json")
        relative = "settings/providers/" + secured.name
        target = stage.workspace / relative
        if plain(secured):
            payload = read_protected(secured)
        elif plain(legacy):
            payload = legacy.read_text(encoding="utf-8-sig").encode()
        else:
            if plain(target) and not plain(stage.original / relative):
                raise ValueError("A provider was removed during preparation")
            continue
        _values(name, json.loads(payload))
        if not plain(target) or read_protected(target) != payload:
            if verify:
                raise ValueError("Provider changed since preparation")
            save_protected(target, payload)
        if read_protected(target) != payload:
            raise ValueError("Provider protection failed")
        hashes[relative] = file_hash(target)
    return hashes


HOST_FILES = ("settings/network_access.json", "settings/web_release_8766.sqlite3",
              "logs/browser_performance.sqlite3")
CACHE_PREFIXES = ("cache/", "imagery/vworld_z19_cache/")


def _locations(stage, include_cache):
    original = stage.original
    for rel in _operational_files(original):
        yield rel, stage.workspace / rel
    for name in HOST_FILES:
        if plain(original / name):
            yield Path(name), stage.host / name
    if include_cache:
        for name in ("cache", "imagery/vworld_z19_cache"):
            for rel in _tree(original, original / name):
                yield rel, stage.cache / (rel.relative_to("cache") if name == "cache" else rel)


def prepare(install, *, include_cache=True, progress=None, final=False):
    if active_storage(install.program):
        raise ValueError("Already active")
    for folder in (install.data, install.host, install.data / "workspaces", install.cache):
        if not plain(folder):
            folder.mkdir(mode=0o700, parents=True)
    pending = install.data / "staging.json"
    if not plain(pending):
        atomic_json(pending, {"workspace": uuid4().hex})
    stage = install.generation(json.loads(pending.read_bytes())["workspace"])
    if not plain(stage.workspace):
        stage.workspace.mkdir(mode=0o700)
    index = stage.data / "migration.json"
    prior = json.loads(index.read_bytes()) if plain(index) else {}
    original = stage.original
    current = {}

    def transfer(rel, dst):
        key = rel.as_posix()
        current[key] = _transfer(original / rel, dst, prior.get(key),
                                 final=final and not key.startswith(CACHE_PREFIXES))
        if progress and len(current) % 1000 == 0:
            progress(len(current))

    try:
        for rel, dst in _locations(stage, include_cache):
            transfer(rel, dst)
        _providers(stage)
    finally:
        atomic_json(index, {**prior, **current})
    stale = [key for key in prior.keys() - current.keys()
             if not key.startswith(CACHE_PREFIXES)]
    if stale:
        raise ValueError("Source files were removed while copying. Review the staged workspace.")
    stage.validate()
    return stage


def activate(stage, *, progress=None):
    """Publish one checked working copy. The original installation remains untouched."""
    if active_storage(stage.program):
        raise ValueError("Storage already activated")
    pending = stage.data / "staging.json"
    if json.loads(pending.read_bytes())["workspace"] != stage.name:
        raise ValueError("Unknown staging directory")
    index = json.loads((stage.data / "migration.json").read_bytes())
    providers = _providers(stage, verify=True)
    expected = {key for key in index if key not in HOST_FILES and not key.startswith(CACHE_PREFIXES)}
    expected.update(providers)
    # A staged directory must contain exactly the intended data before the server opens it.
    count = 0
    for rel in _tree(stage.workspace, stage.workspace):
        name = rel.as_posix()
        if name.endswith(("-shm", "-wal", "-journal")):
            if not name.endswith("-shm") and (stage.workspace / rel).stat().st_size:
                raise ValueError("A staged database is still in use")
            continue
        if name not in expected:
            raise ValueError("Unexpected staged data")
        expected.remove(name)
        digest = providers[name] if name in providers else index[name]["sha256"]
        if file_hash(stage.workspace / rel) != digest:
            raise ValueError("Staging data differs from the migration record")
        count += 1
        if progress and count % 1000 == 0:
            progress("verify", count, len(expected) + count)
    if expected:
        raise ValueError("Incomplete staging directory")
    for rel, target in _locations(stage, True):
        key = rel.as_posix()
        record = index.pop(key, None)
        if (not record or record["source"] != _source_stamp(stage.original / rel)
                or not plain(target) or _stamp(target) != record["target"]
                or (key in HOST_FILES and file_hash(target) != record["sha256"])):
            raise ValueError("Stop the server and update the copy before activation")
    if any(not key.startswith(CACHE_PREFIXES) for key in index) or _providers(stage, verify=True) != providers:
        raise ValueError("Source data changed during verification")
    stage.publish()


def configure_storage(root, *, switch, progress=None):
    """Incremental online copy, or one final offline copy and verified publication."""
    from user_application.apps.simulation_host.maintenance import _claim
    from user_application.apps.web_dashboard.launcher import server_status

    install = Installation(root)
    with _claim(install.program, 8766, "migration") as migrating:
        if not migrating:
            raise RuntimeError("다른 저장소 복사가 진행 중입니다.")
        copied = (lambda n: progress("prepare", n, 0)) if progress else None
        if not switch:
            return prepare(install, progress=copied)
        with _claim(install.program, 8766, "operator") as exclusive, \
                _claim(install.program, 8766, "cutover") as switching:
            if not exclusive or not switching or server_status(8766) != "free":
                raise RuntimeError("전환 전 운영 서버와 자료를 쓰는 작업을 종료하세요.")
            stage = prepare(install, progress=copied, final=True)
            activate(stage, progress=progress)
            return stage


def main():
    import argparse
    parser = argparse.ArgumentParser(description="운영 자료를 원본을 보존하며 별도 저장소로 복사합니다.")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--prepare", action="store_true", help="운영 중 사전 복사")
    action.add_argument("--activate", action="store_true", help="운영 서버 종료 후 최종 대조 후 전환")
    args = parser.parse_args()

    def progress(phase, count, total):
        if count % 5000 == 0 or count == total:
            print(phase, count, flush=True)

    configure_storage(Path(__file__).resolve().parents[3], switch=args.activate, progress=progress)
    print("운영 저장소 전환 완료" if args.activate else "사전 복사 완료. 기존 저장소가 계속 사용됩니다.")


if __name__ == "__main__":
    main()
