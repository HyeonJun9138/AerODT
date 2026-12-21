"""Copy registered NASA visual assets into independently verified ZIP bundles."""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys
import zipfile

from asset_library import read_glb, safe_path

ROOT = Path(__file__).resolve().parents[3]
LIBRARY = ROOT / "digital_twin/model_library/visual_assets"
sys.path.insert(0, str(ROOT / "data/python"))
from aerodt.data.run_logger import RunLogger


def digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8")


def select_assets() -> list[dict]:
    catalog = json.loads((LIBRARY / "catalog.json").read_text(encoding="utf-8"))
    selected = []
    for entry in catalog["assets"]:
        path = safe_path(LIBRARY, entry["metadata"])
        meta = json.loads(path.read_text(encoding="utf-8"))
        if meta.get("source", {}).get("provider", "").casefold() == "nasa":
            selected.append({"path": path, "metadata": meta})
    return sorted(selected, key=lambda item: item["metadata"]["asset_id"])


def export_bundle(folder: Path, assets: list[dict]) -> dict:
    archive = folder.with_suffix(".zip")
    if folder.exists() or archive.exists():
        raise FileExistsError(f"Export already exists: {folder.name}")
    folder.mkdir(parents=True, exist_ok=False)
    copied = []
    inventory = []
    warnings = []
    glb_count = 0
    extension_counts = Counter()
    for item in assets:
        source_dir = item["path"].parent
        meta = item["metadata"]
        relative_dir = Path("models") / source_dir.relative_to(LIBRARY)
        files = []
        for source in sorted(source_dir.rglob("*")):
            if not source.is_file():
                continue
            source.resolve().relative_to(source_dir.resolve())
            relative = relative_dir / source.relative_to(source_dir)
            target = folder / relative
            raw = source.read_bytes()
            document = read_glb(raw) if source.suffix == ".glb" else None
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)
            sha = digest(raw)
            if digest(target.read_bytes()) != sha:
                raise ValueError(f"Copy mismatch: {relative}")
            copied.append((source, target, sha))
            record = {"path": relative.as_posix(), "bytes": len(raw), "sha256": sha}
            if document is not None:
                glb_count += 1
                required = document.get("extensionsRequired", [])
                extension_counts.update(required)
                record["required_gltf_extensions"] = required
            files.append(record)
        for key in ("model", "thumbnail", "flight_visual"):
            entry = meta.get(key, {})
            if not entry.get("path"):
                continue
            actual_path = safe_path(source_dir, entry["path"])
            actual = actual_path.read_bytes()
            differences = []
            if entry.get("sha256") and entry["sha256"] != digest(actual):
                differences.append("sha256")
            if "bytes" in entry and entry["bytes"] != len(actual):
                differences.append("bytes")
            if differences:
                warnings.append({
                    "asset_id": meta["asset_id"], "field": key,
                    "stale_source_metadata_fields": differences,
                    "note": "Source metadata retained unchanged. inventory.json records current file values."
                })
        inventory.append({
            "asset_id": meta["asset_id"],
            "title": meta.get("title", meta["asset_id"]),
            "category": meta["category"],
            "metadata_path": (relative_dir / "asset.json").as_posix(),
            "model_path": (relative_dir / meta["model"]["path"]).as_posix(),
            "current_flight_model_path": (
                (relative_dir / meta["flight_visual"]["path"]).as_posix()
                if meta.get("flight_visual", {}).get("path") else None),
            "source": meta["source"],
            "rights": meta.get("rights", {}),
            "display": meta.get("display", {}),
            "files": files,
        })
    categories = dict(Counter(a["category"] for a in inventory))
    write_json(folder / "catalog.json", {
        "schema_version": 1,
        "assets": [{"asset_id": a["asset_id"], "metadata": a["metadata_path"]}
                   for a in inventory],
    })
    write_json(folder / "inventory.json", {
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "selection": "Registered catalog assets with source.provider equal to NASA, case insensitive",
        "asset_count": len(inventory), "categories": categories,
        "assets": inventory,
    })
    write_json(folder / "validation.json", {
        "scope": "Byte-preserving copy, GLB 2.0 container and embedded-resource checks",
        "asset_count": len(inventory), "source_file_count": len(copied),
        "glb_count": glb_count, "external_glb_resources": 0,
        "required_gltf_extensions": dict(extension_counts),
        "source_metadata_warnings": warnings,
        "new_browser_render_performed": False,
        "flight_dynamics_validation_performed": False,
    })
    rows = "\n".join(f"- {a['asset_id']}: {a['title']}\n  {a['model_path']}"
                     for a in inventory)
    readme = f"""AeroDT NASA 출처 3D 모델 모음

현재 AeroDT 라이브러리에 등록된 NASA 출처 외형 {len(inventory)}종을 모았습니다.
GLB 파일은 변형하거나 재변환하지 않고 현재 파일 그대로 복사했습니다.
기존 항목의 썸네일, 출처 표시(attribution.txt), asset.json도 함께 보존했습니다.

사용 방법
1. ZIP 전체를 한 폴더에 압축 해제합니다.
2. 각 모델 폴더의 model.glb를 glTF 2.0을 지원하는 프로그램에서 엽니다.
3. inventory.json에서 경로, 출처, 표시 크기/축과 현재 파일 SHA-256을 확인합니다.
4. 원본 asset.json의 rotors/flight_visual 항목은 AeroDT의 노드 구동 설정입니다.
   GLB를 여는 것만으로 AeroDT의 로터 회전이나 틸트 제어가 자동 실행되지는 않습니다.

폴더와 파일
- models/aircraft/civilian: UAM 기준형상과 X-57(포함된 경우)
- models/aircraft/military: NASA 연구용 Global Hawk(포함된 경우)
- models/spacecraft/satellites: 위성·우주기기(포함된 경우)
- catalog.json: 이 묶음에 포함된 모델만 가리키는 상대 경로 색인
- inventory.json: 현재 복사본의 파일 목록, 실제 용량, SHA-256, 출처
- validation.json: 파일/GLB 검사 결과와 기존 메타데이터의 불일치 내역
- checksums.sha256: 이 파일을 제외한 모든 파일의 SHA-256

외부에서 불러올 때
- Draco 압축을 사용하는 GLB는 KHR_draco_mesh_compression 지원이 필요합니다.
  모델별 필수 확장은 inventory.json의 required_gltf_extensions에 있습니다.
- 텍스처와 버퍼는 각 GLB 내부에 포함되어 있습니다. 외부 리소스 누락 0건입니다.
- 단위·기수 방향·표시 배율은 모델마다 다릅니다. 기존 display/geometry 설정을
  확인하세요. 형상의 중심점을 동역학 무게중심으로 간주하지 마세요.
- X-57의 flight_model.glb/turnaround_model.glb가 포함된 경우 AeroDT에서 가공한
  시각 모델입니다. 실제 X-57의 VTOL 능력을 나타내지 않습니다.
- NASA UAM은 현재 AeroDT에서 변환·보정해 사용하는 GLB입니다.
  별도의 OpenVSP 원본(.vsp3)이나 비행 동역학·제어기 패키지는 이 묶음에 없습니다.

출처와 파일 검증
기존 rights/attribution 문구를 그대로 보존했습니다. 모델별 사용 조건과 수정
이력은 각 폴더의 attribution.txt 및 asset.json에서 확인할 수 있습니다.
기존 메타데이터의 hash/bytes와 현재 파일이 다른 항목 {len(warnings)}건이 있습니다.
원본 메타데이터를 덮어쓰지 않았으며, 이 묶음의 실제 파일 값은 inventory.json과
checksums.sha256을 사용하세요. 복사된 파일은 현재 원본과 바이트 단위로 같습니다.
이번 검증은 복사/압축 무결성과 GLB 구조·외부 의존성 검사입니다.
신규 화면 렌더링이나 비행성능 검증을 수행한 것으로 해석하지 않습니다.

모델 목록
{rows}
"""
    (folder / "readme.txt").write_text(readme, encoding="utf-8-sig")
    payload = sorted(p for p in folder.rglob("*") if p.is_file())
    hashes = {p.relative_to(folder).as_posix(): digest(p.read_bytes()) for p in payload}
    (folder / "checksums.sha256").write_text(
        "".join(f"{sha}  {name}\n" for name, sha in hashes.items()), encoding="utf-8")
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for path in sorted(p for p in folder.rglob("*") if p.is_file()):
            z.write(path, f"{folder.name}/{path.relative_to(folder).as_posix()}")
    with zipfile.ZipFile(archive) as z:
        if z.testzip() is not None:
            raise ValueError("ZIP CRC verification failed")
        expected_names = {f"{folder.name}/{name}" for name in hashes}
        expected_names.add(f"{folder.name}/checksums.sha256")
        if set(z.namelist()) != expected_names or len(z.namelist()) != len(expected_names):
            raise ValueError("ZIP member list mismatch")
        for name, sha in hashes.items():
            if digest(z.read(f"{folder.name}/{name}")) != sha:
                raise ValueError(f"ZIP SHA-256 mismatch: {name}")
        if z.read(f"{folder.name}/checksums.sha256") != (folder / "checksums.sha256").read_bytes():
            raise ValueError("ZIP checksum manifest mismatch")
    for source, target, sha in copied:
        if digest(source.read_bytes()) != sha or digest(target.read_bytes()) != sha:
            raise ValueError(f"Source or exported file changed: {target.name}")
    return {
        "folder": folder.relative_to(ROOT).as_posix(),
        "zip": archive.relative_to(ROOT).as_posix(),
        "zip_bytes": archive.stat().st_size, "zip_sha256": digest(archive.read_bytes()),
        "asset_count": len(inventory), "categories": categories,
        "source_files_verified": len(copied), "glb_files_verified": glb_count,
        "zip_members": len(expected_names), "payload_hashes_verified": len(hashes),
        "source_metadata_warnings": warnings, "archive_verified": True,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", default=datetime.now().strftime("%Y%m%d"))
    args = parser.parse_args()
    if not args.tag.replace("_", "").isalnum():
        parser.error("--tag must contain only letters, digits and underscores")
    log = RunLogger(ROOT / "data/workspace", "nasa_visual_asset_export", {"tag": args.tag})
    try:
        assets = select_assets()
        uam = [a for a in assets if "/uam-refs" in a["metadata"]["source"].get("url", "")]
        if not assets or not uam:
            raise ValueError("Expected registered NASA and NASA UAM assets")
        exports = ROOT / "data/workspace/exports"
        results = []
        for name, selected in (("nasa_3d_models", assets), ("nasa_uam_3d_models", uam)):
            result = export_bundle(exports / f"{name}_{args.tag}", selected)
            results.append(result)
            log.log("archive_verified", "NASA visual asset ZIP verified", data=result)
            print(json.dumps({k: v for k, v in result.items() if k != "source_metadata_warnings"}))
        write_json(log.run_dir / "evidence.json", {"exports": results})
        log.finish("completed")
        print("Evidence:", log.run_dir.relative_to(ROOT).as_posix())
    except Exception as error:
        log.finish("failed", str(error))
        raise


if __name__ == "__main__":
    main()
