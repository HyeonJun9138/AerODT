"""Install pinned Cesium distribution into this portable bundle, verifying npm SRI."""
import base64
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
URL = "https://registry.npmjs.org/cesium/-/cesium-1.143.0.tgz"
SRI = "EHz61NBp/2UPYE4iWCZ+YK9Jcb0d2hzRfqkj4DRaUM3cJmA9hE2FTmcPPZ2iL7w+W0YUScI0gc9XeSTXlPIQtA=="


def main():
    data = urllib.request.urlopen(URL, timeout=60).read()
    if base64.b64encode(hashlib.sha512(data).digest()).decode("ascii") != SRI:
        raise ValueError("Cesium distribution checksum mismatch")
    base = ROOT / "viewer/vendor/cesium"
    base.mkdir(parents=True, exist_ok=False)
    files = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            prefix = "package/Build/Cesium/"
            if member.name.startswith(prefix):
                relative = PurePosixPath(member.name[len(prefix):])
            elif member.name in ("package/LICENSE.md", "package/ThirdParty.json", "package/package.json"):
                relative = PurePosixPath(member.name).relative_to("package")
            else:
                continue
            target = (base / relative).resolve()
            if relative.is_absolute() or not target.is_relative_to(base.resolve()):
                raise ValueError("Archive path escaped dependency folder")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.extractfile(member).read())
            files += 1
    (base / "provenance.json").write_text(json.dumps(
        {"name": "cesium", "version": "1.143.0", "url": URL, "sha512_base64": SRI,
         "license": "Apache-2.0", "files": files}, indent=2), encoding="utf-8")
    print(f"Verified Cesium 1.143.0: {files} files")


if __name__ == "__main__":
    main()
