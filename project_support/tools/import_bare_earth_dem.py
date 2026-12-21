"""Package FABDEM bare-earth tiles as a LocalDem (schema 1) terrain package, once.

FABDEM V1-2 (University of Bristol / Fathom) is the Copernicus GLO-30 surface with
buildings and forests taken out: a 1 arc-second (about 30 m) bare-earth model.
The map's own terrain is SRTM-like and measures roofs and tree crowns in cities,
which shows as lumps under roads and swallows low buildings (ADR 0120). This
package replaces it inside its bounds for display only.

    python -m project_support.tools.import_bare_earth_dem
        --source data/workspace/terrain/fabdem_v1_2/source
        --geoid data/workspace/terrain_inputs/us_nga_egm96_15.tif
        --output data/workspace/terrain/fabdem_v1_2/package

What it does and does not do:
- Heights stay float32, unrounded, on the source 1 arc-second points. No
  smoothing, no super-resolution: what is drawn is what FABDEM says.
- A source tile holds 3600x3600 points from its west and north edges; the
  points on its east and south edges belong to the next tile. Each packaged
  grid gets that one extra column and row from its neighbours (or repeats its
  own last one where there is no neighbour), so a point is never between two
  grids. Without it every degree line would be an "exposed" edge and blend
  back to the world terrain.
- FABDEM heights are above the EGM2008 geoid. The package converts to the
  ellipsoid with the EGM96 grid the other packages use (h = H + N); the two
  geoids differ by about a metre or less here (not measured in this tool).
- The source tiles are read and never changed.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

import numpy as np
import rasterio

NAME = re.compile(r'^N(?P<lat>\d{2})E(?P<lon>\d{3})_FABDEM_V1-2\.tif$')
CREDIT = ('FABDEM V1-2 (University of Bristol, Fathom; CC BY-NC-SA 4.0) · Produced using Copernicus WorldDEM-30 '
          '© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018')
SOURCE = {'dataset': 'FABDEM V1-2', 'doi': '10.5523/bris.s5hqmjcdj8yo2ibzi9b4ew3sn',
          'url': 'https://data.bris.ac.uk/data/dataset/s5hqmjcdj8yo2ibzi9b4ew3sn',
          'licence': 'CC BY-NC-SA 4.0 (non-commercial; commercial use needs a licence from Fathom)'}


def sample_origin(dataset):
    """(west, north, dx, dy) of the first sample point, whatever the raster type."""
    t = dataset.transform
    if t.b != 0 or t.d != 0:
        raise ValueError(f'{dataset.name}: rotated raster')
    dx, dy = t.a, -t.e
    # GDAL already shifts a PixelIsPoint raster by half a cell, so the first
    # sample is at the centre of the first cell in both conventions.
    return t.c + dx / 2, t.f - dy / 2, dx, dy


def read_tile(path):
    with rasterio.open(path) as dataset:
        if dataset.crs is None or dataset.crs.to_epsg() != 4326:
            raise ValueError(f'{path.name}: expected WGS84 (EPSG:4326)')
        if dataset.count != 1:
            raise ValueError(f'{path.name}: expected one band')
        values = dataset.read(1).astype('<f4')
        west, north, dx, dy = sample_origin(dataset)
        nodata = dataset.nodata
    return values, west, north, dx, dy, nodata


def tiles_of(source):
    found = {}
    for path in sorted(source.glob('*.tif')):
        match = NAME.match(path.name)
        if match:
            found[int(match['lat']), int(match['lon'])] = path
    if not found:
        raise ValueError('No FABDEM V1-2 tiles (N##E###_FABDEM_V1-2.tif) in the source directory')
    return found


def padded(key, paths):
    """The tile with its neighbours' first column (east) and first row (south) added.
    Neighbours are read for one row or column each; memory stays at two tiles."""
    values, west, north, dx, dy, nodata = read_tile(paths[key])
    lat, lon = key
    if abs(west - lon) > dx / 4 or abs(north - (lat + 1)) > dy / 4:
        raise ValueError(f'{paths[key].name}: first sample at {west:.6f},{north:.6f}, expected the tile corner')
    h, w = values.shape
    out = np.empty((h + 1, w + 1), dtype='<f4')
    out[:h, :w] = values

    def edge_from(neighbour, take):
        if neighbour not in paths:
            return None
        other = read_tile(paths[neighbour])
        if other[0].shape != values.shape or abs(other[3] - dx) > 1e-12 or abs(other[4] - dy) > 1e-12:
            raise ValueError('Neighbouring tiles do not share a grid')
        return take(other[0])
    east = edge_from((lat, lon + 1), lambda a: a[:, 0])
    south = edge_from((lat - 1, lon), lambda a: a[0, :])
    corner = edge_from((lat - 1, lon + 1), lambda a: a[0, 0])
    out[:h, w] = east if east is not None else values[:, w - 1]
    out[h, :w] = south if south is not None else values[h - 1, :]
    if corner is not None:
        out[h, w] = corner
    elif east is not None:
        out[h, w] = east[h - 1]
    elif south is not None:
        out[h, w] = south[w - 1]
    else:
        out[h, w] = values[h - 1, w - 1]
    return out, west, north, dx, dy, nodata


def write_grid(output, name, values, west, north, dx, dy, nodata):
    data = np.ascontiguousarray(values, dtype='<f4').tobytes()
    (output / name).write_bytes(data)
    h, w = values.shape
    return {'file': name, 'dtype': 'float32', 'width': w, 'height': h, 'west': west, 'north': north,
            'dx': dx, 'dy': dy, 'bounds': [west, north - (h - 1) * dy, west + (w - 1) * dx, north],
            'nodata': None if nodata is None or not np.isfinite(nodata) else float(nodata),
            'sha256': hashlib.sha256(data).hexdigest()}


def build(source, geoid, output):
    if output.exists():
        raise ValueError('Output already exists; choose a new package directory')
    paths = tiles_of(source)
    output.mkdir(parents=True)
    grids = []
    for key in sorted(paths, key=lambda k: (-k[0], k[1])):
        values, west, north, dx, dy, nodata = padded(key, paths)
        grid = write_grid(output, f'n{key[0]:02d}_e{key[1]:03d}.bin', values, west, north, dx, dy, nodata)
        grid['source_name'] = paths[key].name
        grid['source_sha256'] = hashlib.sha256(paths[key].read_bytes()).hexdigest()
        grids.append(grid)
        print(f"{paths[key].name}: {values.shape[1]}x{values.shape[0]}, "
              f"{np.nanmin(values):.1f}..{np.nanmax(values):.1f} m", flush=True)
    with rasterio.open(geoid) as dataset:
        g_west, g_north, g_dx, g_dy = sample_origin(dataset)
        geoid_grid = write_grid(output, 'geoid.bin', dataset.read(1).astype('<f4'), g_west, g_north, g_dx, g_dy, None)
    manifest = {
        'schema_version': 1, 'vertical_datum': 'egm96', 'blend_degrees': .02, 'tiles': grids,
        'geoid': geoid_grid, 'geoid_source': 'https://cdn.proj.org/us_nga_egm96_15.tif (NGA/PROJ, Public Domain)',
        'credit': CREDIT, 'source': SOURCE, 'surface': 'bare_earth',
        'datum_note': 'FABDEM 높이는 EGM2008 지오이드 기준(정표고)입니다. 타원체고는 EGM96 지오이드로 더해 만듭니다(h = H + N). '
                      '건물·수목을 제거한 30 m 지형이며 측량 지형이 아닙니다.',
    }
    manifest['version'] = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()[:16]
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding='utf-8')
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--geoid', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    manifest = build(args.source, args.geoid, args.output)
    print(f"Prepared {len(manifest['tiles'])} grids in {args.output} (version {manifest['version']})")


if __name__ == '__main__':
    main()
