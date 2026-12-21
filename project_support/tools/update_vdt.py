"""Bring a KADA VDT delivery into AeroDT: its dynamics, its aircraft databases and its simulation core, nothing else.

    python project_support/tools/update_vdt.py "<folder of the delivery>"            # replace the vendored copy
    python project_support/tools/update_vdt.py "<folder of the delivery>" --check    # say what would change

The delivery keeps changing, so it is never edited here: `digital_twin/dynamics/vdt/vendor/` holds its files byte
for byte, MANIFEST.json beside it says where they came from and the SHA-256 of each, and everything AeroDT adds
lives outside `vendor/` (the plant adapter, the database reader, the verified speed-ups). After a replacement the
conformance tests are run; a delivery that breaks them is reported and the previous copy is put back.
"""

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = ROOT / "digital_twin/dynamics/vdt"
VENDOR, MANIFEST = PACKAGE / "vendor", PACKAGE / "MANIFEST.json"
TESTS = ROOT / "project_support/tests/integration/test_dynamics_vdt.py"
# What is taken: the plant (dynamic/), the delivery's own controller (kafc/kafc), the aircraft (db/), the sample
# missions, the wiring example and the notes. Its browser UI, logs, archives and launchers stay behind.
TAKEN = (("dynamic", ("*.py",)), ("kafc/kafc", ("*.py", "*.csv")), ("db", ("*.csv",)), ("missions", ("*.json", "*.plan")))
SINGLE = ("run_sitl.py", "README.md", "requirements.txt")
REQUIRED = ("dynamic/physic/fdm_6dof.py", "dynamic/physic/aircraft.py", "db")


def taken_files(source):
    """The delivery's files that are vendored, as paths relative to it, in a fixed order."""
    files = [Path(name) for name in SINGLE if (source / name).is_file()]
    for folder, patterns in TAKEN:
        base = source / folder
        if base.is_dir():
            files += [path.relative_to(source) for pattern in patterns for path in base.rglob(pattern)
                      if "__pycache__" not in path.parts]
    return sorted(set(files), key=lambda path: path.as_posix())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def package_version(path):
    match = re.search(r"version\s*=\s*[\"']([^\"']+)", path.read_text(encoding="utf-8")) if path.is_file() else None
    return match.group(1) if match else None


def describe(source):
    """What a delivery holds: the versions it declares, its aircraft and the digest of every file taken."""
    missing = [name for name in REQUIRED if not (source / name).exists()]
    if missing:
        raise SystemExit(f"VDT 납품본이 아닙니다. 없는 항목: {', '.join(missing)}")
    files = {path.as_posix(): digest(source / path) for path in taken_files(source)}
    return dict(
        schema="aerodt.vdt_vendor.v1",
        source=source.name,
        versions=dict(dynamic=package_version(source / "setup.py"), kafc=package_version(source / "kafc/setup.py")),
        aircraft=sorted(path.name for path in (source / "db").iterdir() if path.is_dir()),
        files=files,
    )


def difference(old, new):
    before, after = (old or {}).get("files", {}), new["files"]
    return dict(
        added=sorted(set(after) - set(before)), removed=sorted(set(before) - set(after)),
        changed=sorted(name for name in set(after) & set(before) if after[name] != before[name]),
        aircraft_added=sorted(set(new["aircraft"]) - set((old or {}).get("aircraft", []))),
        aircraft_removed=sorted(set((old or {}).get("aircraft", [])) - set(new["aircraft"])),
    )


def report(change):
    words = dict(added="추가", removed="삭제", changed="변경", aircraft_added="기체 추가", aircraft_removed="기체 삭제")
    lines = []
    for key, word in words.items():
        if change[key]:
            lines.append(f"{word} {len(change[key])}: " + ", ".join(change[key][:12]) + (" ..." if len(change[key]) > 12 else ""))
    return "\n".join(lines) or "바뀐 파일 없음"


def conforms():
    done = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", str(TESTS)], cwd=ROOT)
    return done.returncode == 0


def update(source, check=False, test=True):
    source = source.expanduser().resolve()
    new = describe(source)
    old = json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.is_file() else None
    change = difference(old, new)
    print(report(change))
    if check or (old and not any(change.values())):
        return change
    PACKAGE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=PACKAGE) as work:
        fresh, kept = Path(work) / "vendor", Path(work) / "previous"
        for name in new["files"]:
            (fresh / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / name, fresh / name)
        if VENDOR.exists():
            VENDOR.replace(kept)
        fresh.replace(VENDOR)
        previous = MANIFEST.read_bytes() if MANIFEST.is_file() else None
        new["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        MANIFEST.write_text(json.dumps(new, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
        if test and TESTS.is_file() and not conforms():
            # The delivery does not fly behind AeroDT's adapter as it is: the previous copy comes back.
            shutil.rmtree(VENDOR)
            if kept.exists():
                kept.replace(VENDOR)
            if previous is None:
                MANIFEST.unlink()
            else:
                MANIFEST.write_bytes(previous)
            raise SystemExit("적합성 시험 실패: 이전 VDT 사본으로 되돌렸습니다. 위 시험 출력을 확인하세요.")
    print(f"VDT 갱신 완료: dynamic {new['versions']['dynamic']}, kafc {new['versions']['kafc']}, 기체 {', '.join(new['aircraft'])}")
    return change


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="VDT 납품 폴더 (dynamic/, db/가 있는 곳)")
    parser.add_argument("--check", action="store_true", help="바뀔 내용만 출력")
    parser.add_argument("--no-test", action="store_true", help="적합성 시험 생략")
    arguments = parser.parse_args()
    update(arguments.source, check=arguments.check, test=not arguments.no_test)
