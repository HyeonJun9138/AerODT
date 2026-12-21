"""Orthophoto sheets to one Web Mercator tile package the map draws over Korea.

ADR 20261119_orthophoto_imagery. The NGII orthophoto GeoTIFFs arrive without a geotransform,
so a sheet list says where each one lies: its upper-left corner in a projected CRS (EPSG:5186
for these) and the pixel size, each with a note on how it was found. Sheets cut from one mosaic
overlap by about 100 m and agree there pixel for pixel; the importer checks that before it
builds, which also catches a corner written down wrong.

The package is an MBTiles 1.3 file (SQLite): XYZ tiles on the Web Mercator grid, stored with
TMS rows as that format says, WebP, levels `min_zoom`..`max_zoom`. The finest level (19 is
about 0.24 m on the ground at Seoul, the sheets are 0.25 m) is warped from the sheets with a
cubic kernel; each coarser level is the average of its four children. Colours are carried
premultiplied by coverage, so the outer edge of the covered area fades over `feather_m`
instead of ending in a hard line against the imagery underneath.

usage: python -I import_orthophoto.py <sheets.json> <out.mbtiles>
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import sqlite3
import sys
import warnings
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from rasterio.crs import CRS
from rasterio.errors import NotGeoreferencedWarning
from rasterio.transform import Affine
from rasterio.warp import Resampling, reproject, transform as transform_points, transform_bounds
from rasterio.windows import Window

SCHEMA = 1
TILE = 256
HALF_WORLD = math.pi * 6378137.0  # Web Mercator half extent, metres
WEB_MERCATOR = CRS.from_epsg(3857)
GEOGRAPHIC = CRS.from_epsg(4326)
MAX_ZOOM = 19
MIN_ZOOM = 12
BLOCK = 8                     # finest-level tiles per side warped at once
FEATHER_M = 12.0              # the outer edge fades over this much ground
QUALITY = 88                  # WebP
MAX_OVERLAP_DIFFERENCE = 1.0  # mean |difference| in grey levels where two sheets overlap
CREDIT = '국토지리정보원 정사영상'


@dataclass(frozen=True)
class Sheet:
    sheet: str
    name: str
    path: Path
    left: float
    top: float
    width: int
    height: int
    pixel: float
    size: int

    @property
    def right(self):
        return self.left + self.width * self.pixel

    @property
    def bottom(self):
        return self.top - self.height * self.pixel


def _open(path):
    with warnings.catch_warnings():
        # The sheets carry no geotransform; the sheet list places them.
        warnings.simplefilter('ignore', NotGeoreferencedWarning)
        return rasterio.open(path)


def load_sheets(listing):
    """The sheet list, checked: (spec, crs, pixel, sheets). Files sit beside the list."""
    listing = Path(listing)
    spec = json.loads(listing.read_text(encoding='utf-8'))
    if spec.get('schema_version') != SCHEMA:
        raise ValueError('Unknown sheet list schema')
    crs = CRS.from_user_input(spec['crs'])
    if not crs.is_projected:
        raise ValueError('Sheets must be placed in a projected CRS (metres)')
    pixel = float(spec['pixel_m'])
    if not 0 < pixel <= 10:
        raise ValueError('pixel_m out of range')
    folder = listing.parent.resolve()
    sheets = []
    for entry in spec.get('sheets') or []:
        path = (folder / entry['file']).resolve()
        if path.parent != folder:
            raise ValueError('Sheet files must sit beside the sheet list')
        with _open(path) as dataset:
            if dataset.count < 3 or any(kind != 'uint8' for kind in dataset.dtypes[:3]):
                raise ValueError(f'{path.name}: expected 8-bit RGB')
            width, height = dataset.width, dataset.height
        sheets.append(Sheet(str(entry['sheet']), str(entry.get('name') or entry['sheet']), path,
                            float(entry['left']), float(entry['top']), width, height, pixel, path.stat().st_size))
    if not sheets:
        raise ValueError('No sheets listed')
    if len({sheet.sheet for sheet in sheets}) != len(sheets):
        raise ValueError('A sheet is listed twice')
    first = sheets[0]
    for sheet in sheets[1:]:
        for offset in (sheet.left - first.left, sheet.top - first.top):
            if abs(offset / pixel - round(offset / pixel)) > 1e-6:
                raise ValueError(f'{sheet.sheet} is not on the pixel grid of {first.sheet}')
    return spec, crs, pixel, sheets


def corner_from_listed_range(bounds, width, height, pixel, *, listed='EPSG:5179', crs='EPSG:5186'):
    """Upper-left corner in `crs` of a sheet the order site lists as a box in `listed`.

    The site's box is the bounding box, in its own CRS, of the image's footprint; the footprint
    is a rectangle in `crs`, so both have the same centre. Returns (left, top, error): the corner
    on the pixel grid, and how far the box rebuilt from it lands from the listed one in metres
    (millimetres when the reading is right)."""
    minx, miny, maxx, maxy = bounds
    (cx,), (cy,) = transform_points(listed, crs, [(minx + maxx) / 2], [(miny + maxy) / 2])
    left = round((cx - width * pixel / 2) / pixel) * pixel
    top = round((cy + height * pixel / 2) / pixel) * pixel
    right, bottom = left + width * pixel, top - height * pixel
    xs, ys = transform_points(crs, listed, [left, right, left, right], [top, top, bottom, bottom])
    error = max(abs(min(xs) - minx), abs(min(ys) - miny), abs(max(xs) - maxx), abs(max(ys) - maxy))
    return left, top, error


def overlap_difference(a, b):
    """Mean |difference| over all bands where two sheets cover the same ground, or None."""
    left, right = max(a.left, b.left), min(a.right, b.right)
    top, bottom = min(a.top, b.top), max(a.bottom, b.bottom)
    if right <= left or top <= bottom:
        return None
    width, height = round((right - left) / a.pixel), round((top - bottom) / a.pixel)

    def window(sheet):
        return Window(round((left - sheet.left) / sheet.pixel), round((sheet.top - top) / sheet.pixel), width, height)

    with _open(a.path) as first, _open(b.path) as second:
        one = first.read((1, 2, 3), window=window(a)).astype(np.int16)
        two = second.read((1, 2, 3), window=window(b)).astype(np.int16)
    return float(np.abs(one - two).mean())


class Mosaic:
    """The sheets as one premultiplied RGBA surface on their common grid."""

    def __init__(self, sheets, crs, pixel, feather_m):
        self.sheets, self.crs, self.pixel = sheets, crs, pixel
        self.left, self.top = min(s.left for s in sheets), max(s.top for s in sheets)
        self.right, self.bottom = max(s.right for s in sheets), min(s.bottom for s in sheets)
        self.feather = max(feather_m / pixel, 1.0)
        self.datasets = [_open(sheet.path) for sheet in sheets]

    def close(self):
        for dataset in self.datasets:
            dataset.close()

    def read(self, left, bottom, right, top):
        """(4 x h x w float32, transform) covering the box: colour x coverage, then coverage 0..1.

        Zero where no sheet is. Each sheet's coverage ramps to 0 at its own edge; where sheets
        overlap the larger coverage wins, so only the outer edge of the whole area fades."""
        p = self.pixel
        c0, c1 = math.floor((left - self.left) / p), math.ceil((right - self.left) / p)
        r0, r1 = math.floor((self.top - top) / p), math.ceil((self.top - bottom) / p)
        out = np.zeros((4, r1 - r0, c1 - c0), np.float32)
        for sheet, dataset in zip(self.sheets, self.datasets):
            sc, sr = round((sheet.left - self.left) / p), round((self.top - sheet.top) / p)
            a0, a1 = max(c0, sc), min(c1, sc + sheet.width)
            b0, b1 = max(r0, sr), min(r1, sr + sheet.height)
            if a1 <= a0 or b1 <= b0:
                continue
            rgb = dataset.read((1, 2, 3), window=Window(a0 - sc, b0 - sr, a1 - a0, b1 - b0)).astype(np.float32)
            cols = np.arange(a0 - sc, a1 - sc) + .5
            rows = np.arange(b0 - sr, b1 - sr) + .5
            edge = np.minimum.outer(np.minimum(rows, sheet.height - rows), np.minimum(cols, sheet.width - cols))
            cover = np.clip(edge / self.feather, 0, 1).astype(np.float32)
            region = out[:, b0 - r0:b1 - r0, a0 - c0:a1 - c0]
            better = cover > region[3]
            region[:3] = np.where(better, rgb * cover, region[:3])
            region[3] = np.where(better, cover, region[3])
        return out, Affine(p, 0, self.left + c0 * p, 0, -p, self.top - r0 * p)


def tile_size(zoom):
    """Edge of one tile at `zoom`, Web Mercator metres."""
    return 2 * HALF_WORLD / 2 ** zoom


def tile_range(zoom, box):
    """Inclusive (x0, y0, x1, y1) of the XYZ tiles a Web Mercator box touches."""
    left, bottom, right, top = box
    size, last = tile_size(zoom), 2 ** zoom - 1

    def clamp(value):
        return min(max(value, 0), last)

    return (clamp(math.floor((left + HALF_WORLD) / size)), clamp(math.floor((HALF_WORLD - top) / size)),
            clamp(math.ceil((right + HALF_WORLD) / size) - 1), clamp(math.ceil((HALF_WORLD - bottom) / size) - 1))


def tms_row(zoom, y):
    return 2 ** zoom - 1 - y


def warp_block(mosaic, zoom, x0, y0, columns, rows):
    """Premultiplied RGBA (4 x rows*256 x columns*256) for a block of tiles, or None if empty."""
    size = tile_size(zoom)
    left, top = -HALF_WORLD + x0 * size, HALF_WORLD - y0 * size
    right, bottom = left + columns * size, top - rows * size
    box = transform_bounds(WEB_MERCATOR, mosaic.crs, left, bottom, right, top, densify_pts=21)
    pad = 4 * mosaic.pixel  # beyond the cubic kernel's reach
    if (box[2] + pad <= mosaic.left or box[0] - pad >= mosaic.right
            or box[3] + pad <= mosaic.bottom or box[1] - pad >= mosaic.top):
        return None
    source, source_transform = mosaic.read(box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad)
    if not source[3].any():
        return None
    destination = np.zeros((4, rows * TILE, columns * TILE), np.float32)
    reproject(source, destination, src_transform=source_transform, src_crs=mosaic.crs,
              dst_transform=Affine(size / TILE, 0, left, 0, -size / TILE, top), dst_crs=WEB_MERCATOR,
              resampling=Resampling.cubic, init_dest_nodata=False, num_threads=4)
    return destination


def to_rgba(premultiplied):
    """h x w x 4 uint8 with straight (not premultiplied) colour."""
    alpha = np.clip(premultiplied[3], 0, 1)
    colour = premultiplied[:3] / np.maximum(alpha, 1e-6)
    colour[:, alpha < 1 / 512] = 0
    out = np.empty(alpha.shape + (4,), np.uint8)
    out[..., :3] = np.clip(np.rint(colour), 0, 255).transpose(1, 2, 0)
    out[..., 3] = np.rint(alpha * 255)
    return out


def encode(rgba, quality):
    """WebP bytes, or None for a tile with nothing on it. Opaque tiles drop the alpha plane."""
    alpha = rgba[..., 3]
    if not alpha.any():
        return None
    image = Image.fromarray(np.ascontiguousarray(rgba[..., :3] if alpha.min() == 255 else rgba))
    buffer = io.BytesIO()
    image.save(buffer, 'WEBP', quality=quality, method=4)
    return buffer.getvalue()


def decode(data):
    """Premultiplied float32 (4 x 256 x 256) from stored tile bytes."""
    with Image.open(io.BytesIO(data)) as image:
        rgba = np.asarray(image.convert('RGBA'), np.float32)
    alpha = rgba[..., 3] / 255
    return np.concatenate([(rgba[..., :3] * alpha[..., None]).transpose(2, 0, 1), alpha[None]])


def _create(path):
    db = sqlite3.connect(path)
    db.executescript('''
        PRAGMA journal_mode = OFF;
        PRAGMA synchronous = OFF;
        CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);
        CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);
    ''')
    return db


INSERT = 'INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)'


def _coarser(db, zoom, quality):
    """Level `zoom` from the four children of each tile at `zoom + 1`. Returns tiles written."""
    child = zoom + 1
    parents = sorted({(column >> 1, tms_row(child, row) >> 1) for column, row in
                      db.execute('SELECT tile_column, tile_row FROM tiles WHERE zoom_level = ?', (child,))})
    written = 0
    for x, y in parents:
        canvas = np.zeros((4, 2 * TILE, 2 * TILE), np.float32)
        for dy in (0, 1):
            for dx in (0, 1):
                found = db.execute('SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?',
                                   (child, 2 * x + dx, tms_row(child, 2 * y + dy))).fetchone()
                if found:
                    canvas[:, dy * TILE:(dy + 1) * TILE, dx * TILE:(dx + 1) * TILE] = decode(found[0])
        data = encode(to_rgba(canvas.reshape(4, TILE, 2, TILE, 2).mean(axis=(2, 4))), quality)
        if data:
            db.execute(INSERT, (zoom, x, tms_row(zoom, y), data))
            written += 1
    db.commit()
    return written


def build(listing, output, *, min_zoom=MIN_ZOOM, max_zoom=MAX_ZOOM, feather_m=FEATHER_M, quality=QUALITY,
          block=BLOCK, log=lambda message: None):
    """Build the package; returns a summary. The file appears only once it is complete."""
    spec, crs, pixel, sheets = load_sheets(listing)
    if not 0 <= min_zoom <= max_zoom <= 22:
        raise ValueError('Zoom levels out of range')
    overlaps = {}
    for i, a in enumerate(sheets):
        for b in sheets[i + 1:]:
            difference = overlap_difference(a, b)
            if difference is None:
                continue
            overlaps[f'{a.sheet}/{b.sheet}'] = round(difference, 3)
            if difference > MAX_OVERLAP_DIFFERENCE:
                raise ValueError(f'Sheets {a.sheet} and {b.sheet} disagree where they overlap '
                                 f'(mean difference {difference:.1f}); check their corners')
    credit = str(spec.get('credit') or CREDIT)
    recipe = {'schema': SCHEMA, 'crs': crs.to_string(), 'pixel': pixel, 'zoom': [min_zoom, max_zoom],
              'feather_m': feather_m, 'quality': quality, 'credit': credit,
              'sheets': [[s.sheet, s.left, s.top, s.width, s.height, s.size] for s in sheets]}
    version = hashlib.sha256(json.dumps(recipe, sort_keys=True).encode()).hexdigest()[:16]

    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    partial = output.with_name(output.name + '.partial')
    partial.unlink(missing_ok=True)
    db, mosaic = _create(partial), Mosaic(sheets, crs, pixel, feather_m)
    try:
        box = transform_bounds(crs, WEB_MERCATOR, mosaic.left, mosaic.bottom, mosaic.right, mosaic.top, densify_pts=21)
        x0, y0, x1, y1 = tile_range(max_zoom, box)
        levels = {max_zoom: 0}
        for by in range(y0, y1 + 1, block):
            for bx in range(x0, x1 + 1, block):
                columns, rows = min(block, x1 + 1 - bx), min(block, y1 + 1 - by)
                warped = warp_block(mosaic, max_zoom, bx, by, columns, rows)
                if warped is None:
                    continue
                rgba = to_rgba(warped)
                found = []
                for j in range(rows):
                    for i in range(columns):
                        data = encode(rgba[j * TILE:(j + 1) * TILE, i * TILE:(i + 1) * TILE], quality)
                        if data:
                            found.append((max_zoom, bx + i, tms_row(max_zoom, by + j), data))
                db.executemany(INSERT, found)
                levels[max_zoom] += len(found)
            db.commit()
            log(f'level {max_zoom}: rows {min(by + block, y1 + 1) - y0}/{y1 - y0 + 1}, {levels[max_zoom]} tiles')
        for zoom in range(max_zoom - 1, min_zoom - 1, -1):
            levels[zoom] = _coarser(db, zoom, quality)
            log(f'level {zoom}: {levels[zoom]} tiles')
        west, south, east, north = transform_bounds(crs, GEOGRAPHIC, mosaic.left, mosaic.bottom, mosaic.right,
                                                    mosaic.top, densify_pts=21)
        own = {'schema_version': SCHEMA, 'version': version, 'credit': credit, 'crs': crs.to_string(),
               'pixel_m': pixel, 'feather_m': feather_m,
               'sheets': [{'sheet': s.sheet, 'name': s.name} for s in sheets], 'overlaps': overlaps}
        metadata = {
            'name': str(spec.get('name') or 'orthophoto'), 'format': 'webp', 'type': 'overlay', 'version': '1',
            'bounds': f'{west:.7f},{south:.7f},{east:.7f},{north:.7f}',
            'center': f'{(west + east) / 2:.7f},{(south + north) / 2:.7f},{max(min_zoom, max_zoom - 3)}',
            'minzoom': str(min_zoom), 'maxzoom': str(max_zoom), 'attribution': credit,
            'description': 'Orthophoto sheets on the Web Mercator grid (AeroDT import_orthophoto)',
            'aerodt': json.dumps(own, ensure_ascii=False),
        }
        db.executemany('INSERT INTO metadata (name, value) VALUES (?, ?)', metadata.items())
        db.commit()
    finally:
        mosaic.close()
        db.close()
    os.replace(partial, output)
    return {'version': version, 'levels': levels, 'overlaps': overlaps,
            'bounds': {'west': west, 'south': south, 'east': east, 'north': north}, 'bytes': output.stat().st_size}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('sheets', type=Path, help='sheet list (JSON) beside the GeoTIFFs')
    parser.add_argument('output', type=Path, help='package to write (.mbtiles)')
    parser.add_argument('--min-zoom', type=int, default=MIN_ZOOM)
    parser.add_argument('--max-zoom', type=int, default=MAX_ZOOM)
    args = parser.parse_args(argv)
    summary = build(args.sheets, args.output, min_zoom=args.min_zoom, max_zoom=args.max_zoom,
                    log=lambda message: print(message, flush=True))
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    sys.exit(main())
