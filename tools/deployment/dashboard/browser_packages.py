"""Install only the pinned redistributable browser builds into the private Docker image."""

from base64 import b64decode
from hashlib import sha512
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import shutil
import sys
import tarfile
from urllib.request import urlopen

# Exact npm distribution, its registry SRI (SHA-512), and the runtime subtrees.
PACKAGES = {
    "cesium": ("1.143.0", "EHz61NBp/2UPYE4iWCZ+YK9Jcb0d2hzRfqkj4DRaUM3cJmA9hE2FTmcPPZ2iL7w+W0YUScI0gc9XeSTXlPIQtA==",
               ("Build/Cesium/",)),
    "three": ("0.180.0", "o+qycAMZrh+TsE01GqWUxUIKR1AL0S8pq7zDkYOQw8GqfX8b8VoCKYUoHbhiX5j+7hr8XsuHDVU6+gkQJQKg9w==",
              ("build/", "examples/jsm/")),
    "mp4-muxer": ("5.2.1", "O9eNqyzUivPJvNinPzBtEnPo7epPeYrryiCB+/+3/ktIXgTIeIB7o8tC+5i+8Zi3JthKGDws9jx7ceIY3PKhXw==",
                  ("build/",)),
}


def install(root):
    for name, (version, digest, prefixes) in PACKAGES.items():
        url = f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz"
        with urlopen(url, timeout=60) as response:
            content = response.read(96 * 1024**2)
        if sha512(content).digest() != b64decode(digest):
            raise ValueError(f"Invalid integrity for {name}")
        folder = root / name
        with tarfile.open(fileobj=BytesIO(content), mode="r:gz") as archive:
            for item in archive:
                if not item.isfile() or not item.name.startswith("package/"):
                    continue
                relative = item.name[len("package/"):]
                if not relative.startswith(prefixes) and not relative.lower().startswith(
                        ("license", "notice", "thirdparty", "package.json")):
                    continue
                path = PurePosixPath(relative)
                if path.is_absolute() or ".." in path.parts:
                    raise ValueError("Invalid npm path")
                dest = folder / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(item) as source, dest.open("wb") as target:
                    shutil.copyfileobj(source, target)
        metadata = json.loads((folder / "package.json").read_text())
        if metadata["version"] != version or not any(p.name.lower().startswith("license") for p in folder.iterdir()):
            raise ValueError(f"Missing license or unexpected version for {name}")
        if name == "cesium":
            (folder / "Build/Cesium/provenance.json").write_text(json.dumps({
                "name": name, "version": version, "sha512_base64": digest, "url": url, "license": metadata["license"]}))


def use_installed(web):
    """Rewrite the image's copies only. The normal checkout keeps its CDN configuration."""
    bases = {
        "https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/": "/comm-cesium/",
        "https://cdn.jsdelivr.net/npm/three@0.180.0/": "/static/engine/three/",
        "https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.1/": "/static/engine/mp4-muxer/",
    }
    for page in ("index.html", "startup_resources.js", "library/model_gallery/three_runtime.js"):
        path = web / page
        text = path.read_text(encoding="utf-8")
        for before, after in bases.items():
            text = text.replace(before, after)
        if "cdn.jsdelivr.net/npm/" in text or "cesium.com/downloads/cesiumjs/releases/" in text:
            raise ValueError(f"Check the browser package pins for {page}")
        path.write_text(text, encoding="utf-8")
    for path in ("three/build/three.module.js", "mp4-muxer/build/mp4-muxer.mjs", "cesium/Build/Cesium/Cesium.js"):
        if not (web / "engine" / path).is_file():
            raise FileNotFoundError(path)


if __name__ == "__main__":
    task, directory = sys.argv[1:]
    {"install": install, "use": use_installed}[task](Path(directory))
