"""Give the library's satellites the surfaces real spacecraft have (display only).

The NASA and ICDCDT models came in with flat, matt colours: gold blankets drawn as yellow
paint, solar arrays as lavender, a few parts transparent or glowing. This tool re-finishes
them: crinkled gold and silver blankets, glossy dark solar cells laid in a cell grid, white
paint, black Kapton and bare metal (satellite_finishes.json says which material gets which
and why). Shape, node tree, animations and every vertex position are kept.

Every run starts from the untouched originals kept under
data/workspace/visual_assets/satellite_finishes/original, so finishes never compound; the
first run takes them from the library. Then the GLB is validated (Khronos), drawn in
headless Edge for its thumbnail (satellite_thumbnails.mjs, in the model page's own orbit look) and
recorded in asset.json.

    python project_support/tools/visual_assets/satellite_finishes.py [asset_id ...]
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import struct
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
TOOLS = Path(__file__).resolve().parent
LIBRARY = ROOT / 'digital_twin/model_library/visual_assets'
SHELF = LIBRARY / 'spacecraft/satellites'
WORK = ROOT / 'data/workspace/visual_assets/satellite_finishes'
ORIGINALS = WORK / 'original'
RULES = TOOLS / 'satellite_finishes.json'
TOOL = 'project_support/tools/visual_assets/satellite_finishes.py'
SEED = 20261217
OPERATION = 'surface_finish'
# Built in AeroDT from published figures already (build_starlink_v2_mini.py has its own finishes).
SKIP = {'starlink_v2_mini'}


def node_binary() -> str:
    return os.environ.get('AERODT_NODE') or shutil.which('node') or 'node'


# ---- textures --------------------------------------------------------------------------

def jpeg(pixels, quality=90) -> bytes:
    data = io.BytesIO()
    Image.fromarray(np.clip(np.rint(pixels), 0, 255).astype(np.uint8)).save(
        data, 'JPEG', quality=quality, optimize=True, subsampling=0)
    return data.getvalue()


def solar_cells(rng) -> bytes:
    """Covered triple-junction cells, 8 x 4 cm, four across and eight down (0.32 m a repeat)."""
    size, cw, ch = 512, 128, 64
    y, x = np.mgrid[:size, :size]
    cx, cy = x % cw, y % ch
    tint = rng.normal(0, 1.0, (size // ch, size // cw, 3))[y // ch, x // cw]
    # Deep blue: darker and the arrays vanish on a black sky in Cesium, which lights them by the sun alone.
    image = np.zeros((size, size, 3)) + np.array([34.0, 52.0, 118.0])
    image += tint * np.array([1.4, 1.6, 3.2])
    image += ((cx % 5) == 0)[..., None] * np.array([2.0, 2.5, 4.0])              # grid fingers
    bar = (cy >= 3) & (cy < 6)
    image[bar] = (57, 59, 66)                                                     # busbar
    tab = (cy < 3) & (((cx > 18) & (cx < 30)) | ((cx > 98) & (cx < 110)))
    image[tab] = (88, 90, 100)                                                    # interconnects
    corner = (np.minimum(cx, cw - 1 - cx) + np.minimum(cy, ch - 1 - cy)) < 7
    image[corner] = (38, 40, 44)                                                  # cropped corners
    gap = (cx < 2) | (cy < 2)
    image[gap] = (70, 72, 80)                                                     # substrate between cells
    image += rng.normal(0, 0.9, image.shape)
    return jpeg(image, 92)


def periodic_noise(rng, size, slope, cutoff):
    """Tileable noise with a power-law spectrum up to `cutoff` cycles per tile."""
    f = np.fft.fftfreq(size) * size
    r = np.hypot(*np.meshgrid(f, f))
    amplitude = np.where((r > 0) & (r <= cutoff), np.power(np.maximum(r, 1), -slope), 0)
    phase = np.exp(2j * np.pi * rng.random((size, size)))
    field = np.real(np.fft.ifft2(amplitude * phase))
    return field / (np.abs(field).max() or 1)


def crinkle(rng) -> bytes:
    """Tangent-space normals of a crumpled blanket (0.6 m a repeat): flat facets tilted every
    which way, creases where they meet and a slow billow under them. Tileable both ways."""
    size, seeds = 512, 340
    points = rng.random((seeds, 2)) * size
    tilt = rng.normal(0, 0.2, (seeds, 2))
    y, x = np.mgrid[:size, :size].astype(np.float32)
    best = np.full((size, size), np.inf, np.float32)
    owner = np.zeros((size, size), np.int32)
    second = np.full((size, size), np.inf, np.float32)
    for k, (px, py) in enumerate(points):
        dx = np.abs(x - px); dx = np.minimum(dx, size - dx)
        dy = np.abs(y - py); dy = np.minimum(dy, size - dy)
        d = dx * dx + dy * dy
        closer = d < best
        second = np.where(closer, best, np.minimum(second, d))
        owner = np.where(closer, k, owner)
        best = np.where(closer, d, best)
    slope = tilt[owner]                                         # facet gradients (dh/dx, dh/dy)
    edge = np.sqrt(second) - np.sqrt(best)                       # distance to the nearest crease, px
    ridge = np.exp(-edge / 1.6)
    height = 6.0 * periodic_noise(rng, size, 1.6, 9) + 1.2 * periodic_noise(rng, size, 1.0, 60)
    gx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) / 2 + slope[..., 0]
    gy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) / 2 + slope[..., 1]
    # Soften facet edges by a pixel so the creases do not alias, then brighten the crease line.
    for g in (gx, gy):
        g[:] = (g + np.roll(g, 1, 0) + np.roll(g, -1, 0) + np.roll(g, 1, 1) + np.roll(g, -1, 1)) / 5
    normal = np.dstack([-gx, -gy, np.ones_like(gx) * (1.0 - 0.25 * ridge)])
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    return jpeg((normal * 0.5 + 0.5) * 255, 92)


def textures(folder: Path) -> dict:
    rng = np.random.default_rng(SEED)
    made = {'solar_cells': solar_cells(rng), 'crinkle': crinkle(rng)}
    folder.mkdir(parents=True, exist_ok=True)
    paths = {}
    for name, data in made.items():
        (folder / f'{name}.jpg').write_bytes(data)
        paths[name] = str(folder / f'{name}.jpg')
    return paths


# ---- the library -----------------------------------------------------------------------

def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding='utf-8')) if path.is_file() else {}


def write_json(path: Path, data) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def srgb_to_linear(values):
    values = np.asarray(values, np.float64)
    return np.where(values <= 0.04045, values / 12.92, ((values + 0.055) / 1.055) ** 2.4)


def texture_colours(glb: Path) -> dict:
    """Linear mean colour of each material's base colour picture, by material index (a white factor
    on a blue picture of cells is blue). Pictures PIL cannot read are left out."""
    data = glb.read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    document = json.loads(data[20:20 + length])
    binary_at = 20 + length
    binary = data[binary_at + 8:binary_at + 8 + struct.unpack_from('<I', data, binary_at)[0]]
    means = {}
    for index, material in enumerate(document.get('materials', [])):
        info = material.get('pbrMetallicRoughness', {}).get('baseColorTexture')
        if not info:
            continue
        texture = document['textures'][info['index']]
        source = texture.get('source')
        for extension in ('EXT_texture_webp', 'EXT_texture_avif'):
            source = texture.get('extensions', {}).get(extension, {}).get('source', source)
        image = document['images'][source] if source is not None else {}
        if 'bufferView' not in image:
            continue
        view = document['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        try:
            picture = Image.open(io.BytesIO(binary[start:start + view['byteLength']])).convert('RGB')
        except Exception:  # noqa: BLE001 - a picture we cannot read keeps its factor colour
            continue
        picture.thumbnail((128, 128))
        pixels = srgb_to_linear(np.asarray(picture, np.float64) / 255.0)
        means[str(index)] = [round(float(v), 4) for v in pixels.reshape(-1, 3).mean(0)]
    return means


def keep_original(asset_id: str) -> Path:
    """The untouched files this asset is re-finished from, copied once from the library."""
    kept, shelf = ORIGINALS / asset_id, SHELF / asset_id
    if (kept / 'model.glb').is_file():
        return kept
    meta = json.loads((shelf / 'asset.json').read_text(encoding='utf-8'))
    if meta['conversion'].get('operation') == OPERATION:
        raise SystemExit(f'{asset_id}: the library copy is already finished and its original is not kept in {kept}')
    if sha256((shelf / 'model.glb').read_bytes()) != meta['model']['sha256']:
        raise SystemExit(f'{asset_id}: model.glb does not match asset.json; refusing to keep it as the original')
    kept.mkdir(parents=True, exist_ok=True)
    for name in ('model.glb', 'asset.json', 'thumbnail.jpg', 'attribution.txt'):
        if (shelf / name).is_file():
            shutil.copy2(shelf / name, kept / name)
    return kept


def metres_per_unit(meta: dict) -> float:
    display = meta.get('display', {})
    native, real = display.get('native_extent'), display.get('reference_extent_m')
    if isinstance(native, (int, float)) and isinstance(real, (int, float)) and native > 0 and real > 0:
        return real / native
    return 1.0


def candidates(rules: dict) -> list[str]:
    ids = []
    for folder in sorted(SHELF.iterdir()):
        if folder.name in SKIP or not (folder / 'asset.json').is_file():
            continue
        ids.append(folder.name)
    return ids


def finish_counts(report: dict) -> dict:
    counts = {}
    for material in report['materials']:
        key = material['finish'] if 'kept' not in material or material['kept'] != 'authored PBR textures' else 'authored'
        counts[key] = counts.get(key, 0) + 1
    return dict(sorted(counts.items()))


def record(asset_id: str, original: Path, report: dict, render: dict, validation: dict) -> dict:
    shelf = SHELF / asset_id
    meta = json.loads((original / 'asset.json').read_text(encoding='utf-8'))
    model = (shelf / 'model.glb').read_bytes()
    meta['model'] = {'path': 'model.glb', 'bytes': len(model), 'sha256': sha256(model)}
    counts = finish_counts(report)
    meta['conversion'] = {
        'operation': OPERATION,
        'tool': TOOL,
        'rules': 'project_support/tools/visual_assets/satellite_finishes.json',
        'source_sha256': sha256((original / 'model.glb').read_bytes()),
        'source_conversion': json.loads((original / 'asset.json').read_text(encoding='utf-8'))['conversion'],
        'finishes': counts,
        'texture_coordinates': report['coordinates'],
        'removed_nodes': report['removed_nodes'],
        'removed_animations': report.get('removed_animations', []),
        'note': ('Surfaces re-finished for display: crinkled gold and silver blankets, glossy cells in a '
                 'cell grid, paint and bare metal, by material name and colour. Vertex positions, nodes and '
                 'animations are the original\'s unless listed as removed; faces that take a tiling texture have their vertices split '
                 'where the projection changes. Transmission, specular, IOR and sheen extensions and '
                 'emission were removed. Not an optical or thermal property claim.'),
    }
    if report['removed_nodes']:
        meta['conversion']['note'] += (' Stray nodes removed: ' + ', '.join(report['removed_nodes'])
                                       + '; with them the clips that only moved them.')
    used = sorted({ext for ext in report.get('extensions_required', [])})
    meta.setdefault('geometry', {})['required_extensions'] = used
    length = struct.unpack_from('<I', model, 12)[0]
    document = json.loads(model[20:20 + length])
    for key in ('meshes', 'materials', 'animations'):
        if key in meta['geometry']:
            meta['geometry'][key] = len(document.get(key, []))
    meta['geometry']['rendered_triangles'] = int(render['triangles'])
    meta['validation'] = {
        'container': 'passed',
        'gltf_validator': 'passed' if validation['errors'] == 0 else 'failed',
        'browser': 'passed' if not render['errors'] else 'failed',
        'gltf_validator_version': validation['version'],
        'gltf_errors': validation['errors'],
        'gltf_warnings': validation['warnings'],
        'browser_scope': ('three.js in headless Edge: scene load (Draco decoder), shader compilation and the '
                          'library thumbnail (satellite_thumbnails.mjs, the model page\'s orbit look). Not a scale, '
                          'attitude or optical certification.'),
        'browser_sha256': meta['model']['sha256'],
    }
    thumbnail = (shelf / 'thumbnail.jpg').read_bytes()
    meta['thumbnail'] = {'path': 'thumbnail.jpg', 'bytes': len(thumbnail), 'sha256': sha256(thumbnail)}
    write_json(shelf / 'asset.json', meta)
    attribution = (original / 'attribution.txt').read_text(encoding='utf-8').rstrip('\n').split('\n')
    lines = [line for line in attribution if not line.startswith('Changes:')]
    previous = next((line[len('Changes: '):] for line in attribution if line.startswith('Changes:')), '')
    kept = '' if previous.startswith('Original GLB bytes preserved') else f' Earlier: {previous}'
    removed = (' Stray nodes removed: ' + ', '.join(report['removed_nodes']) + '.') if report['removed_nodes'] else ''
    lines.append('Changes: surfaces re-finished by AeroDT for display (satellite_finishes.py); shape kept'
                 + (', nodes and animations kept.' if not removed else '.' + removed) + kept)
    (shelf / 'attribution.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    return meta


def refresh_web_catalog(changed: dict) -> int:
    """Point the rights-filtered web index at the new bytes; nothing else in it moves."""
    path = LIBRARY / 'web_catalog.json'
    text = path.read_text(encoding='utf-8')
    data = json.loads(text)
    count = 0
    for entry in data['assets']:
        if entry['asset_id'] in changed and entry['sha256'] != changed[entry['asset_id']]:
            old = f'"sha256": "{entry["sha256"]}"'
            if text.count(old) != 1:
                raise SystemExit(f'web_catalog.json: {entry["asset_id"]} hash is not unique')
            text = text.replace(old, f'"sha256": "{changed[entry["asset_id"]]}"')
            count += 1
    json.loads(text)
    path.write_text(text, encoding='utf-8')
    return count


def run(ids: list[str], render_thumbnails: bool = True) -> dict:
    rules = json.loads(RULES.read_text(encoding='utf-8'))
    WORK.mkdir(parents=True, exist_ok=True)
    texture_paths = textures(WORK / 'textures')
    plan = {'rules': str(RULES), 'textures': texture_paths, 'models': []}
    originals = {}
    for asset_id in ids:
        original = keep_original(asset_id)
        originals[asset_id] = original
        meta = json.loads((original / 'asset.json').read_text(encoding='utf-8'))
        own = rules.get('assets', {}).get(asset_id, {})
        plan['models'].append({'asset_id': asset_id, 'input': str(original / 'model.glb'),
                               'output': str(SHELF / asset_id / 'model.glb'),
                               'metres_per_unit': metres_per_unit(meta),
                               'materials': own.get('materials', {}), 'remove_nodes': own.get('remove_nodes', []),
                               'retexture': own.get('retexture', []),
                               'texture_colours': texture_colours(original / 'model.glb')})
    write_json(WORK / 'plan.json', plan)
    # This run's report, then folded into the shelf-wide one: finishing a few assets again keeps the others' records.
    run_path = WORK / 'report_run.json'
    subprocess.run([node_binary(), str(TOOLS / 'satellite_finishes.mjs'), '--plan', str(WORK / 'plan.json'),
                    '--report', str(run_path), '--validate', '1'], check=True, cwd=ROOT)
    reports = json.loads(run_path.read_text(encoding='utf-8'))
    write_json(WORK / 'report.json', {**read_json(WORK / 'report.json'), **reports})
    changed, summary = {}, {}
    if render_thumbnails:
        jobs = [{'asset_id': asset_id, 'model': str(SHELF / asset_id / 'model.glb'), 'out': str(WORK / 'renders' / asset_id)}
                for asset_id in ids]
        write_json(WORK / 'thumbnail_jobs.json', jobs)
        subprocess.run([node_binary(), str(TOOLS / 'satellite_thumbnails.mjs'), '--jobs', str(WORK / 'thumbnail_jobs.json')],
                       check=True, cwd=ROOT)
    for asset_id in ids:
        report = reports[asset_id]
        out = WORK / 'renders' / asset_id
        render = {'triangles': 0, 'errors': ['not rendered']}
        if render_thumbnails:
            render = json.loads((out / 'render.json').read_text(encoding='utf-8'))
            if render['sha256'] != sha256((SHELF / asset_id / 'model.glb').read_bytes()):
                render['errors'].append('rendered a different model')
            if (out / 'thumbnail.jpg').is_file() and not render['errors']:
                shutil.copy2(out / 'thumbnail.jpg', SHELF / asset_id / 'thumbnail.jpg')
        meta = record(asset_id, originals[asset_id], report, render, report['validation'])
        changed[asset_id] = meta['model']['sha256']
        summary[asset_id] = {'bytes': meta['model']['bytes'], 'finishes': meta['conversion']['finishes'],
                             'gltf_errors': report['validation']['errors'], 'browser': meta['validation']['browser']}
    summary['_web_catalog_updated'] = refresh_web_catalog(changed)
    write_json(WORK / 'summary.json', {**read_json(WORK / 'summary.json'), **summary})
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('assets', nargs='*', help='asset ids (default: every satellite but the procedural builds)')
    parser.add_argument('--no-thumbnails', action='store_true')
    args = parser.parse_args()
    rules = json.loads(RULES.read_text(encoding='utf-8'))
    ids = args.assets or candidates(rules)
    summary = run(ids, render_thumbnails=not args.no_thumbnails)
    print(json.dumps({'assets': len(ids), 'web_catalog_updated': summary['_web_catalog_updated'],
                      'failed': [k for k, v in summary.items() if not k.startswith('_') and (v['gltf_errors'] or v['browser'] != 'passed')]}))


if __name__ == '__main__':
    main()
