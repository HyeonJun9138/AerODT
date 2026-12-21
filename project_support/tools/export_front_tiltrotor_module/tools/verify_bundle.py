"""Verify every delivered payload SHA-256. New user-generated files are allowed."""
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
failures = []
lines = (ROOT / "checksums.sha256").read_text(encoding="utf-8").splitlines()
for line in lines:
    expected, relative = line.split("  ", 1)
    path = (ROOT / relative).resolve()
    if not path.is_relative_to(ROOT.resolve()):
        failures.append(relative + ": invalid path")
        continue
    if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        failures.append(relative)
if failures:
    raise SystemExit("Integrity failures:\n" + "\n".join(failures))
print(f"PASS: {len(lines)} files verified")
