"""Install versioned simulation examples into an empty local workspace."""

import os
from pathlib import Path
import re
from shutil import copyfile
from tempfile import TemporaryDirectory
from time import sleep


SIMULATION_SEED_FILES = (
    Path("vertiports.json"),
    Path("routes.json"),
    Path("examples/fpl_all.csv"),
)


def seed_simulation_workspace(workspace_directory, seed_directory):
    """Copy missing durable inputs without overwriting operator edits."""
    workspace = Path(workspace_directory) / "simulation"
    seed = Path(seed_directory)
    installed = []
    for relative in SIMULATION_SEED_FILES:
        source = seed / relative
        target = workspace / relative
        if target.exists() or not source.is_file():
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        pending = target.with_name(target.name + ".seeding")
        try:
            pending.write_bytes(source.read_bytes())
            os.replace(pending, target)
        finally:
            pending.unlink(missing_ok=True)
        installed.append(relative.as_posix())
    return installed


def simulation_workspace(base, key):
    """Publish a private, editable starting network once. Never copy run history."""
    if not re.fullmatch(r"[0-9a-f]{32}", key):
        raise ValueError("Invalid simulation workspace key")
    base = Path(base)
    parent = base / "sessions"
    target = parent / key
    if target.is_dir():
        return target
    parent.mkdir(parents=True, exist_ok=True)
    inputs = [Path("simulation") / name for name in SIMULATION_SEED_FILES]
    inputs.extend(Path(name) for name in (
        "simulation/operating_profile.json", "simulation/comm_studies.json",
        "simulation/vertiport_studies.json", "simulation/route_studies.json",
        "simulation/psu_studies.json", "settings/sources.json",
        "settings/decisions.json", "settings/uam_alignment.json",
    ))
    for pattern in ("vehicle_twin/controllers/*.json", "models/landing_assist/*/*",
                    "terrain/radio_areas/*.json"):
        inputs.extend(path.relative_to(base) for path in base.glob(pattern))
    with TemporaryDirectory(dir=parent) as staging:
        seed = Path(staging) / "initial"
        seed.mkdir()
        for relative in inputs:
            src = base / relative
            if src.is_file() and not src.is_symlink():
                dst = seed / relative
                dst.parent.mkdir(parents=True, exist_ok=True)
                copyfile(src, dst)
        # Windows can briefly deny a directory rename while a freshly copied
        # child file is open. Retry the atomic publish in the build worker.
        for attempt in range(6):
            try:
                seed.rename(target)
                break
            except PermissionError as error:
                if attempt == 5 or getattr(error, "winerror", None) not in (5, 32, 33):
                    raise
                sleep(0.02 * 2**attempt)
    return target
