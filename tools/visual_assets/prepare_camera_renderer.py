"""Install pinned camera rendering or JPEG encoding dependencies in the workspace."""
import argparse
import errno
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tarfile import open as open_tar
from tempfile import TemporaryDirectory
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[2]
SPEC = ROOT / "configs/web_dashboard/drone_camera_renderer.json"


def install(package, workspace, spec=None):
    spec = spec or json.loads(SPEC.read_bytes())
    if json.loads((package / "package.json").read_bytes())["version"] != spec["version"]:
        raise ValueError(f"Unexpected version of camera dependency {spec['package']}")
    parent = workspace / "web_libraries" / spec["package"]
    parent.mkdir(parents=True, exist_ok=True)
    destination = parent / spec["version"]
    with TemporaryDirectory(dir=parent) as staging:
        stage = Path(staging) / spec["version"]
        for relative, expected in spec["files"].items():
            source = (package / relative).read_bytes()
            if sha256(source).hexdigest() != expected:
                raise ValueError("Renderer dependency checksum mismatch: " + relative)
            target = stage / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source)
        if not destination.exists():
            try:
                stage.rename(destination)
                return destination
            except OSError as error:
                if error.errno not in (errno.EEXIST, errno.ENOTEMPTY):
                    raise
        for relative, expected in spec["files"].items():
            target = destination / relative
            if not target.is_file() or sha256(target.read_bytes()).hexdigest() != expected:
                target.parent.mkdir(parents=True, exist_ok=True)
                (stage / relative).replace(target)
    return destination


def install_jpeg(workspace):
    spec = json.loads(SPEC.with_name("drone_camera_jpeg.json").read_bytes())
    destination = workspace / "web_libraries" / spec["package"] / spec["version"]
    if all((destination / path).is_file() and sha256((destination / path).read_bytes()).hexdigest() == digest
           for path, digest in spec["files"].items()):
        return destination
    with urlopen(spec["archive"], timeout=45) as response:
        archive = response.read()
    if sha256(archive).hexdigest() != spec["archive_sha256"]:
        raise ValueError("Camera JPEG package checksum mismatch")
    with open_tar(fileobj=BytesIO(archive), mode="r:gz") as tar, TemporaryDirectory() as directory:
        package = Path(directory)
        for path in ["package.json", *spec["files"]]:
            target = package / path
            target.parent.mkdir(parents=True, exist_ok=True)
            upstream = spec["upstream_files"].get(path)
            with (urlopen(upstream, timeout=45) if upstream else tar.extractfile("package/" + path)) as stream:
                target.write_bytes(stream.read())
        return install(package, workspace, spec)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, default=ROOT / "data/workspace/environment/visual_assets/node_modules/three")
    import sys
    sys.path.insert(0, str(ROOT))
    from data.simulation.storage_layout import operator_workspace
    parser.add_argument("--workspace", type=Path, default=operator_workspace(ROOT))
    parser.add_argument("--jpeg", action="store_true", help="Install the pinned photographic camera encoder")
    args = parser.parse_args()
    print(install_jpeg(args.workspace) if args.jpeg else install(args.package, args.workspace))
