"""Surveyed paint and block paving of the Konkuk campus as small images beside the aerial photograph.

The V-World z19 aerial photograph samples the ground every 24 cm, and no finer photograph is open (in
Korea aerial photographs finer than 25 cm are restricted). The flight scene therefore keeps the
photograph's colours and closes up its blurred edges while it draws (campus_ground_detail.js). Paint is
too narrow for that: a 15 cm centre line is spread over a metre. This tool writes where the surveyed
paint and curbs lie, exactly, and how much of each the photograph already shows through its blur, so
the scene can move that brightness back inside the paint's edge. One image for each z19 tile that holds
paint or block paving, in the tile's own frame:

  R  block paving (walks, forecourts), 255 inside
  G  distance to the edge of paint and curbs over PAINT_RANGE_M, inside above one half
  B  how much paint the photograph shows there through its own blur (0 where the paint is drawn in)
  A  255 - 4 * code, code = paint kind + 8 where the blurred paint is the yellow centre line

No pixel of the photograph is stored: the images hold positions only, like the survey's traced lines.

Usage, with the dashboard running for any tile not yet in the cache:
  python build_campus_ground_detail.py --cache <folder of z19 tiles> [--server http://127.0.0.1:18874]
  python build_campus_ground_detail.py --grain <folder with the two Poly Haven photographs>
"""
import argparse
import json
import math
import urllib.request
import zlib
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
SITE = ROOT / 'data/simulation/drone/konkuk_campus.json'
ASSETS = ROOT / 'digital_twin/model_library/visual_assets/environment/urban_photography'
ZOOM, TILE = 19, 256
PAINT_RANGE_M = 1.2      # G spans -0.6 m .. +0.6 m
BLUR_SIGMA_M = .22       # the photograph's own blur, measured across the lakeside centre line
FINE, COARSE = 1024, 512  # image side for a tile with paint, and for one with block paving only
MARGIN = 8               # photograph pixels worked around a tile
# Paint kinds. `shown`: the photograph holds this paint, blurred, and the scene moves its brightness back
# inside the edge; the others are drawn in. `ratio`: brightness against the asphalt beside it, per channel.
KINDS = {
    'bar': dict(code=1, shown=True, ratio=None),      # crosswalk bars, measured below
    'centre': dict(code=2, shown=True, ratio=None),   # the yellow centre line, measured below
    'bay': dict(code=3, shown=False, ratio=[2.3, 2.3, 2.3]),   # parking bay lines, mostly under photographed cars
    'curb': dict(code=4, shown=False, ratio=[1.42, 1.38, 1.32]),
}


class Frame:
    """Site metres and z19 pixels of the campus, on the WGS 84 tangent the scene uses."""

    def __init__(self, origin):
        e2 = 6.69437999014e-3
        self.lat, self.lon = math.radians(origin['latitude']), math.radians(origin['longitude'])
        s = math.sin(self.lat)
        f = 1 - e2 * s * s
        prime = 6378137 / math.sqrt(f)
        self.e_scale = prime * math.cos(self.lat)
        self.n_scale = 6378137 * (1 - e2) / f ** 1.5
        self.side = TILE * 2 ** ZOOM
        self.metres = 2 * math.pi * self.e_scale / self.side   # one photograph pixel, east to west

    def pixel(self, north, east):
        lat, lon = self.lat + north / self.n_scale, self.lon + east / self.e_scale
        return np.array([(lon / math.pi + 1) / 2 * self.side,
                         (1 - math.asinh(math.tan(lat)) / math.pi) / 2 * self.side])


def linear(srgb):
    return np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4).astype(np.float32)


def photograph(cache, server, tiles):
    """The z19 tiles as one sRGB picture with its top-left tile, fetching what the cache lacks."""
    xs, ys = [t[0] for t in tiles], [t[1] for t in tiles]
    x0, x1, y0, y1 = min(xs) - 1, max(xs) + 1, min(ys) - 1, max(ys) + 1
    picture = np.zeros(((y1 - y0 + 1) * TILE, (x1 - x0 + 1) * TILE, 3), np.float32)
    cache.mkdir(parents=True, exist_ok=True)
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            path = cache / f'{x}_{y}.jpeg'
            if not path.exists():
                if not server:
                    raise SystemExit(f'tile {x}/{y} is not in the cache; pass --server')
                url = f'{server.rstrip("/")}/api/visualization/vworld/tiles/Satellite/{ZOOM}/{y}/{x}.jpeg?v=2'
                path.write_bytes(urllib.request.urlopen(url, timeout=30).read())
            tile = cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
            picture[(y - y0) * TILE:(y - y0 + 1) * TILE, (x - x0) * TILE:(x - x0 + 1) * TILE] = tile[..., ::-1] / 255
    return picture, (x0, y0)


def box_distance(x, y, centre, axis, half_length, half_width):
    dx, dy = x - centre[0], y - centre[1]
    u = np.abs(dx * axis[0] + dy * axis[1]) - half_length
    v = np.abs(-dx * axis[1] + dy * axis[0]) - half_width
    return -(np.hypot(np.maximum(u, 0), np.maximum(v, 0)) + np.minimum(np.maximum(u, v), 0))


def line_distance(x, y, a, b, half):
    span = b - a
    t = np.clip(((x - a[0]) * span[0] + (y - a[1]) * span[1]) / max(span @ span, 1e-9), 0, 1)
    return half - np.hypot(x - a[0] - t * span[0], y - a[1] - t * span[1])


class Paint:
    """One painted shape in photograph pixels: a bar (box) or a line of segments."""

    def __init__(self, kind, group, half_m, frame, box=None, points=None):
        self.kind, self.group, self.half = kind, group, half_m / frame.metres
        self.box, self.points = box, points
        self.bound()

    def bound(self):
        if self.box:
            reach = self.box[2] + self.half
            self.low, self.high = self.box[0] - reach, self.box[0] + reach
        else:
            self.low, self.high = np.min(self.points, 0) - self.half, np.max(self.points, 0) + self.half

    def moved(self, shift):
        if self.box:
            self.box = (self.box[0] + shift, self.box[1], self.box[2])
        else:
            self.points = [p + shift for p in self.points]
        self.bound()

    def distance(self, x, y):
        """Pixels inside the shape (negative outside)."""
        if self.box:
            return box_distance(x, y, self.box[0], self.box[1], self.box[2], self.half)
        best = None
        for a, b in zip(self.points, self.points[1:]):
            d = line_distance(x, y, a, b, self.half)
            best = d if best is None else np.maximum(best, d)
        return best


def painted(site, survey, frame):
    """Paint and curbs of the street survey, in photograph pixels."""
    shapes = []
    origin = np.array(survey['origin_px'], float)
    bars = []
    for crossing in survey.get('crosswalks', []):
        rows = crossing['bars']
        # The survey read each bar's width off the blurred photograph. A bar is no wider than half the pitch.
        centres = np.array([row[:2] for row in rows], float)
        across = np.array([-math.sin(math.radians(rows[0][4])), math.cos(math.radians(rows[0][4]))])
        pitch = float(np.median(np.abs(np.diff(np.sort(centres @ across))))) if len(rows) > 1 else 4.
        for x, y, length, width, degrees, *_ in rows:
            angle = math.radians(degrees)
            centre = origin + (x, y)
            bars.append(centre)
            shapes.append(Paint('bar', crossing['id'], min(width, pitch / 2) * frame.metres / 2, frame,
                                box=(centre, np.array([math.cos(angle), math.sin(angle)]), length / 2)))
    bars = np.array(bars) if bars else np.zeros((0, 2))
    last, crossing = None, 0
    for index, line in enumerate(site['street_survey']['lines']):
        points = [frame.pixel(*p) for p in line['points']]
        kind = {'divider': 'centre', 'curb': 'curb'}.get(line['kind'])
        if line['kind'] == 'mark':
            kind = 'bar' if line['width_m'] > .25 else 'bay'
        if not kind:
            continue
        if kind == 'bar':
            middle = (points[0] + points[-1]) / 2
            if len(bars) and np.min(np.hypot(*(bars - middle).T)) < 3:   # the bar survey already has this crossing
                continue
            span = points[-1] - points[0]
            length = float(np.hypot(*span))
            if last is None or np.hypot(*(middle - last)) > 3 / frame.metres:
                crossing += 1
            last = middle
            shapes.append(Paint('bar', 'marks-%d' % crossing, line['width_m'] / 2, frame,
                                box=(middle, span / length, length / 2)))
        else:
            shapes.append(Paint(kind, f'{kind}-{index}', line['width_m'] / 2, frame, points=points))
    return shapes


def coverage(shapes, low, size, scale):
    """Paint coverage of `shapes` on a grid of `scale` cells a pixel starting at pixel `low`."""
    grid = np.zeros(size[::-1], np.float32)
    for shape in shapes:
        x0 = max(0, int((shape.low[0] - low[0]) * scale) - 2)
        y0 = max(0, int((shape.low[1] - low[1]) * scale) - 2)
        x1 = min(size[0], int((shape.high[0] - low[0]) * scale) + 3)
        y1 = min(size[1], int((shape.high[1] - low[1]) * scale) + 3)
        if x1 <= x0 or y1 <= y0:
            continue
        # Whole-earth pixel numbers need double precision.
        y, x = np.mgrid[y0:y1, x0:x1].astype(np.float64)
        d = shape.distance((x + .5) / scale + low[0], (y + .5) / scale + low[1]) * scale
        grid[y0:y1, x0:x1] = np.maximum(grid[y0:y1, x0:x1], np.clip(d + .5, 0, 1))
    return grid


def follow_ridge(shape, grey, first, frame, reach_m=.45, step_m=1.):
    """Lay a traced centre line on the bright ridge it left in the photograph.

    The traced line has a vertex every twenty metres or so and cuts the bends by up to 0.3 m. It is
    resampled every metre, and each point moves across the line to the brightest place within `reach_m`,
    the moves smoothed along the line. A stretch with no clear ridge (shade, a car) keeps its place."""
    points = [shape.points[0]]
    for a, b in zip(shape.points, shape.points[1:]):
        count = max(1, int(np.hypot(*(b - a)) * frame.metres / step_m))
        points += [a + (b - a) * (i + 1) / count for i in range(count)]
    points = np.array(points)
    tangent = np.gradient(points, axis=0)
    tangent /= np.maximum(np.hypot(tangent[:, 0], tangent[:, 1]), 1e-9)[:, None]
    normal = np.stack([-tangent[:, 1], tangent[:, 0]], 1)
    offsets = np.arange(-reach_m, reach_m + 1e-6, .03) / frame.metres
    local = np.array(first, float) * TILE
    spots = points[:, None, :] + normal[:, None, :] * offsets[None, :, None] - local - .5
    profile = cv2.remap(grey, spots[..., 0].astype(np.float32), spots[..., 1].astype(np.float32), cv2.INTER_LINEAR)
    profile = cv2.blur(profile, (1, 7))                      # along the line, three metres each way
    profile = profile - profile.mean(1, keepdims=True)
    best = profile.argmax(1)
    clear = (profile.max(1) > .012) & (best > 1) & (best < len(offsets) - 2)
    move = np.where(clear, offsets[best], 0.)
    if clear.sum() >= 3:
        move = np.interp(np.arange(len(move)), np.flatnonzero(clear), move[clear])
        move = cv2.blur(cv2.medianBlur(move.astype(np.float32).reshape(-1, 1), 5), (1, 5)).ravel()
    else:
        move[:] = 0
    shape.points = list(points + normal * move[:, None])
    shape.bound()
    return float(np.abs(move).max() * frame.metres), int(clear.sum()), len(points)


def register(shapes, light, first, frame, scale=4):
    """Slide each group of bars onto the brightness it left in the photograph, and measure paint ratios.

    A group moves only across its bars, up to 0.6 m (they may be traced most of a pitch off), and stays
    where it was traced unless the move matches clearly better.
    Returns {group: (shift in pixels, correlation, ratio per channel, kind)}."""
    groups = {}
    for shape in shapes:
        if KINDS[shape.kind]['shown']:
            groups.setdefault(shape.group, []).append(shape)
    sigma = BLUR_SIGMA_M / frame.metres * scale
    result = {}
    for group, members in groups.items():
        first_shape = members[0]
        if first_shape.box:
            along = np.mean([m.box[1] * np.sign(m.box[1] @ first_shape.box[1]) for m in members], 0)
            across = np.array([-along[1], along[0]]) / np.hypot(*along)
            steps = int(round(.6 / frame.metres * scale))
        else:
            across, steps = np.zeros(2), 0
        low = np.floor(np.min([s.low for s in members], 0)) - 8
        high = np.ceil(np.max([s.high for s in members], 0)) + 8
        size = (int(high[0] - low[0]), int(high[1] - low[1]))
        fine = cv2.GaussianBlur(coverage(members, low, (size[0] * scale, size[1] * scale), scale), (0, 0), sigma)
        ox, oy = int(low[0] - first[0] * TILE), int(low[1] - first[1] * TILE)
        patch = light[oy:oy + size[1], ox:ox + size[0]]
        if patch.shape[:2] != (size[1], size[0]):
            continue
        grey = patch @ np.array([.2126, .7152, .0722], np.float32)
        detail = grey - cv2.GaussianBlur(grey, (0, 0), 5)
        # Only the ground beside the paint is compared: about a metre around it.
        beside = cv2.GaussianBlur(cv2.resize(fine, size, interpolation=cv2.INTER_AREA), (0, 0), 2.5) > .01
        if beside.sum() < 12:
            continue
        scores = {}
        for step in range(-steps, steps + 1):
            sx, sy = across * step
            moved = cv2.warpAffine(fine, np.float32([[1, 0, sx], [0, 1, sy]]), fine.shape[::-1])
            seen = cv2.resize(moved, size, interpolation=cv2.INTER_AREA)
            a, b = seen[beside] - seen[beside].mean(), detail[beside] - detail[beside].mean()
            scores[step] = (float((a * b).sum() / math.sqrt(max((a * a).sum() * (b * b).sum(), 1e-12))), seen)
        step = max(scores, key=lambda k: scores[k][0])
        if steps and (abs(step) == steps or scores[step][0] < scores[0][0] + .03):
            step = 0
        score, seen = scores[step]
        ratio = []
        for channel in range(3):
            slope, base = np.polyfit(seen[beside], patch[..., channel][beside], 1)
            ratio.append(1 + slope / max(base, 1e-3))
        shift = across * step / scale
        for member in members:
            member.moved(shift)
        result[group] = (shift, score, ratio, first_shape.kind)
    return result


def tile_kinds(x, y, shapes, blocks, frame):
    """The four channels of one tile, or None where it holds neither paint nor block paving."""
    near = [s for s in shapes if s.high[0] > x * TILE - 3 and s.low[0] < (x + 1) * TILE + 3
            and s.high[1] > y * TILE - 3 and s.low[1] < (y + 1) * TILE + 3]
    span = TILE + 2 * MARGIN
    low = np.array([x * TILE - MARGIN, y * TILE - MARGIN], float)
    paved = [p for p in blocks if p[:, 0].max() > low[0] and p[:, 0].min() < low[0] + span
             and p[:, 1].max() > low[1] and p[:, 1].min() < low[1] + span]
    if not near and not paved:
        return None
    scale = (FINE if near else COARSE) // TILE
    cells = span * scale
    paving = np.zeros((cells * 2, cells * 2), np.uint8)
    for polygon in paved:
        cv2.fillPoly(paving, [np.round((polygon - low) * scale * 2).astype(np.int32)], 255)
    paving = cv2.resize(paving, (cells, cells), interpolation=cv2.INTER_AREA)
    paint = np.full((cells, cells), -PAINT_RANGE_M, np.float32)
    kind = np.zeros((cells, cells), np.uint8)
    yellow = np.zeros((cells, cells), bool)
    shown = np.zeros((cells, cells), np.float32)
    best_shown = np.full((cells, cells), -1e6, np.float32)
    grid_y, grid_x = np.mgrid[0:cells, 0:cells].astype(np.float64)
    px, py = (grid_x + .5) / scale + low[0], (grid_y + .5) / scale + low[1]
    reach = PAINT_RANGE_M / frame.metres
    for shape in near:
        x0 = max(0, int((shape.low[0] - reach - low[0]) * scale))
        y0 = max(0, int((shape.low[1] - reach - low[1]) * scale))
        x1 = min(cells, int((shape.high[0] + reach - low[0]) * scale) + 1)
        y1 = min(cells, int((shape.high[1] + reach - low[1]) * scale) + 1)
        if x1 <= x0 or y1 <= y0:
            continue
        window = (slice(y0, y1), slice(x0, x1))
        d = shape.distance(px[window], py[window]) * frame.metres
        nearer = d > paint[window]
        paint[window] = np.where(nearer, d, paint[window])
        kind[window] = np.where(nearer, KINDS[shape.kind]['code'], kind[window])
        if KINDS[shape.kind]['shown']:
            nearer = d > best_shown[window]
            best_shown[window] = np.where(nearer, d, best_shown[window])
            yellow[window] = np.where(nearer, shape.kind == 'centre', yellow[window])
    edge = np.clip(np.round((.5 + paint / PAINT_RANGE_M) * 255), 0, 255).astype(np.uint8)
    inner = slice(MARGIN * scale, (MARGIN + TILE) * scale)
    if near and not edge[inner, inner].any():
        return tile_kinds(x, y, [], blocks, frame)   # the paint beside this tile does not reach into it
    kind[edge == 0] = 0     # further from paint than the edge channel reaches
    held = [s for s in near if KINDS[s.kind]['shown']]
    if held:
        shown = cv2.GaussianBlur(coverage(held, low, (cells, cells), scale), (0, 0), BLUR_SIGMA_M / frame.metres * scale)
    code = kind + 8 * yellow
    image = np.dstack([paving, edge, np.clip(np.round(shown * 255), 0, 255).astype(np.uint8),
                       (255 - 4 * code).astype(np.uint8)])
    return image[inner, inner]


def path_polygon(points, width, frame):
    """A mapped path as a polygon of its width, in photograph pixels."""
    line = np.array([frame.pixel(*p) for p in points])
    half = width / 2 / frame.metres
    left, right = [], []
    for i, p in enumerate(line):
        a, b = line[max(i - 1, 0)], line[min(i + 1, len(line) - 1)]
        t = (b - a) / max(np.hypot(*(b - a)), 1e-9)
        n = np.array([-t[1], t[0]])
        left.append(p + n * half)
        right.append(p - n * half)
    return np.array(left + right[::-1])


def block_paving(site, frame):
    """Surfaces laid in blocks: surveyed walks and paving, the forecourt and mapped footways."""
    polygons = [np.array([frame.pixel(*p) for p in area['points']])
                for area in site['street_survey']['areas'] if area['kind'] in ('walk', 'paving')]
    polygons += [np.array([frame.pixel(*p) for p in area['points']]) for area in site.get('paved', [])]
    polygons += [path_polygon(path['points'], path['width_m'], frame)
                 for path in site['paths'] if path['kind'] in ('walk', 'plaza')]
    return polygons


def build_grain(sources):
    """Block paving, lawn and leaf clumps as brightness about one half, from two CC0 photographs of Poly Haven."""
    def blur(picture, sigma):
        # The photographs repeat, so the blur reads across the seam.
        pad = int(3 * sigma)
        return cv2.GaussianBlur(np.pad(picture, pad, mode='wrap'), (0, 0), sigma)[pad:-pad, pad:-pad]

    def brightness(name, spread):
        picture = np.asarray(Image.open(sources / name).convert('RGB'), np.float32) / 255
        grey = linear(picture) @ np.array([.2126, .7152, .0722], np.float32)
        grey = np.log(np.maximum(grey, 1e-4))
        grey -= blur(grey, 96)
        return np.clip(.5 + grey / grey.std() * spread, 0, 1)
    pavers = brightness('concrete_pavers_diff_1k.jpg', .125)
    lawn = brightness('leafy_grass_diff_1k.jpg', .17)
    clumps = blur(lawn, 5) - blur(lawn, 22)
    clumps = np.clip(.5 + clumps / clumps.std() * .2, 0, 1)
    image = np.round(np.dstack([pavers, lawn, clumps]) * 255).astype(np.uint8)
    Image.fromarray(image).save(ASSETS / 'ground_grain.webp', quality=90, method=6)
    print('ground_grain.webp', image.shape, (ASSETS / 'ground_grain.webp').stat().st_size, 'bytes')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--cache', type=Path)
    parser.add_argument('--server')
    parser.add_argument('--grain', type=Path)
    args = parser.parse_args()
    if args.grain:
        build_grain(args.grain)
        return
    site = json.loads(SITE.read_text(encoding='utf-8'))
    survey = json.loads((ASSETS / 'campus_street_survey.json').read_text(encoding='utf-8'))
    frame = Frame(site['origin'])
    shapes = painted(site, survey, frame)
    blocks = block_paving(site, frame)
    marks = np.concatenate([np.array([s.low, s.high]) for s in shapes] + blocks)
    tiles = [(x, y) for y in range(int(marks[:, 1].min() // TILE), int(marks[:, 1].max() // TILE) + 1)
             for x in range(int(marks[:, 0].min() // TILE), int(marks[:, 0].max() // TILE) + 1)]
    picture, first = photograph(args.cache, args.server, tiles)
    for key, value in survey['crc32'].items():
        x, y = key.split('/')
        if format(zlib.crc32((args.cache / f'{x}_{y}.jpeg').read_bytes()) & 0xffffffff, '08x') != value:
            raise SystemExit(f'tile {key} is not the photograph the street survey was traced on')
    light = linear(picture)
    grey = light @ np.array([.2126, .7152, .0722], np.float32)
    grey = grey - cv2.GaussianBlur(grey, (0, 0), 5)
    for shape in shapes:
        if shape.kind == 'centre':
            moved, clear, count = follow_ridge(shape, grey, first, frame)
            print(f'{shape.group:24s} follows the ridge at {clear} of {count} points, moved up to {moved:.2f} m')
    measured = register(shapes, light, first, frame)
    for name, clear in (('bar', .5), ('centre', .25)):
        rows = [ratio for shift, score, ratio, kind in measured.values() if kind == name and score > clear]
        KINDS[name]['ratio'] = [round(float(v), 3) for v in np.median(rows, 0)] if rows else [3.5, 3.5, 3.5]
    for group, (shift, score, ratio, kind) in sorted(measured.items()):
        print(f'{group:24s} {kind:7s} moved {shift[0] * frame.metres:+.2f} {shift[1] * frame.metres:+.2f} m, '
              f'match {score:.2f}, ratio {np.round(ratio, 2)}')
    print('ratios', {name: kind['ratio'] for name, kind in KINDS.items()})
    out = ASSETS / 'ground_detail'
    out.mkdir(exist_ok=True)
    for stale in out.glob('*.png'):
        stale.unlink()
    index, size = {}, 0
    for x, y in tiles:
        image = tile_kinds(x, y, shapes, blocks, frame)
        if image is None:
            continue
        path = out / f'{x}_{y}.png'
        Image.fromarray(image, 'RGBA').save(path, optimize=True)
        index[f'{x}/{y}'] = image.shape[0]
        size += path.stat().st_size
    document = dict(version=1, zoom=ZOOM, source='Street survey of the V-World Satellite z19 aerial photograph, positions only',
                    paint_range_m=PAINT_RANGE_M, blur_sigma_m=BLUR_SIGMA_M,
                    paint=[dict(code=kind['code'], name=name, ratio=kind['ratio'], shown=kind['shown'])
                           for name, kind in KINDS.items()],
                    tiles=index)
    (out / 'index.json').write_text(json.dumps(document, separators=(',', ':')) + '\n', encoding='utf-8', newline='\n')
    print(len(index), 'tiles', size, 'bytes,', sum(v == FINE for v in index.values()), 'with paint')


if __name__ == '__main__':
    main()
