"""Stage an allow-listed AeroDT build context or read-only runtime data. No Docker access required."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
DEPLOYMENT = Path("project_support/deployment/dashboard")
# Only finished packages. Never export browser sessions, training inputs, logs or provider keys.
PACKAGES = {
    "network": ("simulation/vertiports.json", "simulation/routes.json", "simulation/examples/fpl_all.csv"),
    "terrain": ("terrain/conditioned_urban_riverside_20260921/package", "terrain/fabdem_v1_2/package"),
    "imagery": ("imagery/ngii_ortho/package/ngii_ortho.mbtiles",),
    "sky": ("space_assets/web",),
    "watch": ("aam_watch",),
    "landing": ("models/landing_assist",),
    "detectors": ("models/drone_urban/pretrained/yolox_s_0_1_1rc0.onnx",
                  "models/drone_urban/pretrained/hitnet_eth3d_240x320.onnx"),
    "vision": ("models/drone_urban/pretrained",),
}
EXCLUDED = {"credentials", "secrets", "__pycache__", "node_modules", "tests", "logs", "sessions"}
EXCLUDED_SUFFIXES = {".pem", ".key", ".pfx", ".p12", ".exe", ".dll", ".pdb", ".pyc", ".log"}


def files(root, source):
    if source.is_symlink() or source.resolve() != root.resolve() / source.relative_to(root):
        raise ValueError(f"Indirect path in deployment input: {source.relative_to(root)}")
    if source.is_dir():
        for child in sorted(source.iterdir()):
            if not child.name.startswith(".") and child.name.casefold() not in EXCLUDED:
                yield from files(root, child)
    elif source.is_file():
        if (source.name.startswith(".") or source.name == "AGENTS.md"
                or source.suffix.lower() in EXCLUDED_SUFFIXES):
            return
        yield source
    else:
        raise ValueError(f"Missing input: {source.relative_to(root)}")


def context_sources(root):
    """Use the Docker allow list without walking the live workspace or virtual environments."""
    ignore = root / DEPLOYMENT / "Dockerfile.dockerignore"
    yield ignore
    yield ignore.parent / "Dockerfile"
    for line in ignore.read_text(encoding="utf-8").splitlines():
        if not line.startswith("!"):
            continue
        pattern = line[1:].removesuffix("/**")
        if ".." in Path(pattern).parts or Path(pattern).is_absolute():
            raise ValueError("Build inputs must be project-relative")
        for path in sorted(root.glob(pattern)):
            yield from files(root, path)


def stage(root, destination, packages=()):
    root = root.resolve()
    destination = destination.resolve()
    if destination.exists():
        raise ValueError("Use a new output directory to avoid merging files from different builds.")
    # Even accidental output inside a source directory must not recurse into its own staging folder.
    if destination.is_relative_to(root) and not destination.is_relative_to(root / "data/workspace"):
        raise ValueError("Place generated bundles under data/workspace or outside the repository.")
    if packages:
        root = root / "data/workspace"
        sources = []
        for name in dict.fromkeys(packages):
            for relative in PACKAGES[name]:
                folder = root / relative
                if relative.startswith("terrain/") and not (folder / "manifest.json").is_file():
                    raise ValueError(f"Incomplete terrain package: {relative}")
                sources.extend(files(root, folder))
    else:
        sources = list(context_sources(root))
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temporary:
        staged = Path(temporary) / "staged"
        staged.mkdir()
        inventory = {}
        for source in sources:
            relative = source.relative_to(root)
            target = staged / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if not packages and relative.as_posix() == "user_application/configs/web_dashboard/platform.json":
                platform = json.loads(source.read_text(encoding="utf-8"))
                platform["vworld_domain"] = ""
                target.write_text(json.dumps(platform, indent=2) + "\n", encoding="utf-8")
            else:
                shutil.copyfile(source, target)
            with target.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            inventory[relative.as_posix()] = digest
        (staged / "sha256.json").write_text(json.dumps(inventory, indent=2) + "\n", encoding="utf-8")
        staged.rename(destination)
    print(f"Staged {len(inventory)} files in {destination}")


def handoff(root, destination):
    """Finish an operator bundle containing the saved image and staged read-only assets."""
    destination = destination.resolve()
    required = {"aerodt-dashboard.tar.gz", "assets"}
    if not destination.is_dir() or {p.name for p in destination.iterdir()} != required:
        raise ValueError("Use a fresh directory with just aerodt-dashboard.tar.gz and assets.")
    asset_manifest = destination / "assets/sha256.json"
    if not asset_manifest.is_file() or asset_manifest.resolve() != asset_manifest:
        raise ValueError("Stage the data first.")
    image = destination / "aerodt-dashboard.tar.gz"
    if image.is_symlink() or not image.is_file() or image.stat().st_size == 0:
        raise ValueError("Missing image export.")
    operators = {
        "configure.py": root / "user_application/apps/simulation_host/provision.py",
        "profiles.json": root / "user_application/configs/simulation_host/profiles.json",
        "README.md": root / DEPLOYMENT / "README.md",
    }
    inventory = {}
    for name, source in operators.items():
        shutil.copyfile(source, destination / name)
    for name in (*operators, "assets/sha256.json", "aerodt-dashboard.tar.gz"):
        with (destination / name).open("rb") as stream:
            inventory[name] = hashlib.file_digest(stream, "sha256").hexdigest()
    (destination / "bundle_sha256.json").write_text(json.dumps(inventory, indent=2) + "\n", encoding="utf-8")
    print(f"Created the operator bundle in {destination}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    formats = parser.add_mutually_exclusive_group()
    formats.add_argument("--data", choices=sorted(PACKAGES), nargs="+",
                        help="Copy selected runtime data instead of application source.")
    formats.add_argument("--handoff", action="store_true", help="Add setup tools and checksums to the saved image.")
    args = parser.parse_args()
    try:
        if args.handoff:
            handoff(ROOT, args.destination)
        else:
            stage(ROOT, args.destination, args.data)
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
