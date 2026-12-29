"""The river buses of Seoul: writes models/visual_assets/environment/river_bus/river_bus.bin.

    python build_river_bus.py

Needs numpy, shapely, matplotlib and fontTools (anaconda has them) and Noto Sans KR. Reads river_bus_sites.json
(OpenStreetMap, cut out by river_bus_osm.py) and the map of open water for how high the river stands.

The file: 'RBS1', then one zlib stream of
    u32 length of the JSON, the JSON padded to 4 bytes, corners (16 bytes each), triangles (u16), track steps (i16).
A corner: i16 x, y, z in UNIT metres and `along` in ALONG metres; i8 normal, u8 material; u8 colour, u8 spare.
A track: its first point in the JSON, then steps east and north in centimetres and the heading in HEADING radians.
"""
import hashlib
import json
import math
import struct
import zlib
from pathlib import Path

import numpy as np

import river_bus_model as model
import river_bus_track as track

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'models/visual_assets/environment/river_bus'
WATER = ROOT / 'models/visual_assets/environment/water/water_capital.bin'
UNIT, ALONG, HEADING = 1 / 500, 1 / 500, 1 / 2000


def water_levels():
    data = WATER.read_bytes()
    u16, u32, f32 = (lambda kind: lambda at: struct.unpack_from(kind, data, at)[0])('<H'), (lambda at: struct.unpack_from('<I', data, at)[0]), (lambda at: struct.unpack_from('<f', data, at)[0])
    columns, rows, cell, west, south, base, step = u16(4), u16(6), f32(24), f32(28), f32(32), f32(36), f32(40)
    longitude, latitude = struct.unpack_from('<dd', data, 8)
    cells, at = columns * rows, u32(48)
    raw = zlib.decompress(data[64:])
    known = np.unpackbits(np.frombuffer(raw, np.uint8, (cells + 7) // 8, at))[:cells].reshape(rows, columns).astype(bool)
    code = np.frombuffer(raw, np.uint8, cells, at + (cells + 7) // 8).reshape(rows, columns)
    level = base + step * (np.cumsum(code, 1) & 255)
    k = math.pi / 180
    w = math.sqrt(1 - 6.69437999014e-3 * math.sin(latitude * k) ** 2)
    mx, my = 6378137. / w * math.cos(latitude * k) * k, 6378137. * (1 - 6.69437999014e-3) / w ** 3 * k

    def at_place(points):
        sx, sy = track.plane()
        x = ((points[:, 0] / sx + track.ORIGIN[0] - longitude) * mx - west) / cell
        y = ((points[:, 1] / sy + track.ORIGIN[1] - latitude) * my - south) / cell
        i, j = x.astype(int), y.astype(int)
        found = np.where(known[j, i], level[j, i], np.nan)
        good = ~np.isnan(found)
        n = np.arange(len(found))
        return np.interp(n, n[good], found[good])
    return at_place


def corners(mesh):
    p, n, look, faces = mesh.arrays()
    out = np.zeros(len(p), dtype=[('p', '<i2', 4), ('n', 'i1', 3), ('m', 'u1'), ('c', 'u1', 4)])
    out['p'][:, :3] = np.round(p[:, :3] / UNIT)
    out['p'][:, 3] = np.round(p[:, 3] / ALONG)
    size = np.linalg.norm(n, axis=1, keepdims=True)
    out['n'] = np.round(n / np.maximum(size, 1e-9) * 127 * (size > 1e-9))
    out['m'] = look[:, 3]
    out['c'][:, :3] = look[:, :3]
    # Corners that are the same in everything are kept once.
    kept, where = np.unique(out, return_inverse=True)
    order = np.full(len(kept), -1)
    faces, sorted_, count = where.reshape(-1)[faces], np.empty_like(kept), 0
    for f in faces.flat:
        if order[f] < 0:
            order[f] = count
            sorted_[count] = kept[f]
            count += 1
    return sorted_[:count], order[faces]


def main():
    name = model.lettering('한강버스')
    ways = model.Mesh()
    meshes = {f'ship{d}': model.ship(d, name) for d in (2, 1, 0)}
    for kind in ('large', 'small'):
        for d in (2, 1, 0):
            meshes[f'{kind}{d}'] = model.pier(kind, d, name)
    for x in (-8.5, 8.5):
        model.gangway(ways, x, -4.8, 15.5, 1.1)
    meshes['ways'] = ways
    # At Magok the scenery has the greater part of both ways: a float where they end, and the rest of them.
    ways = model.Mesh()
    for x in (-11.3, 7.3):
        ways.box((x - 2.2, x + 2.2), (-19.6, -15.2), (-.8, .74), (150, 152, 150), 'matte')
        model.gangway(ways, x, -4.8, 10.6, -.1)
    meshes['ways2'] = ways
    vertices, triangles, table, first, start = [], [], {}, 0, 0
    for key, mesh in meshes.items():
        v, f = corners(mesh)
        table[key] = dict(vertex=first, vertices=len(v), index=start, indices=int(f.size))
        vertices.append(v)
        triangles.append(f.astype('<u2').reshape(-1))
        first, start = first + len(v), start + int(f.size)
    tracks = track.tracks()
    lines = track.timetable(tracks)
    level, steps, rows = water_levels(), [], {}
    for (a, b), points in tracks.items():
        z = track.soften(level(points)[:, None], 400., track.STEP)[:, 0]
        q = np.c_[np.round(points[:, :2] * 100), np.round(points[:, 2] / HEADING)].astype(np.int64)
        d = np.diff(q, axis=0)
        if np.abs(d).max() > 32000:
            raise ValueError('a step of a track is too long')
        rows[f'{a}>{b}'] = dict(at=sum(map(len, steps)) , first=q[0].tolist(), length=round(track.length(points), 2),
                                level=[round(float(x), 2) for x in np.interp(np.linspace(0, len(z) - 1, 9), np.arange(len(z)), z)], points=len(q))
        steps.append(d.astype('<i2'))
    piers = []
    for key, (x, y, long_, wide, turn, side) in track.PIERS.items():
        heading = math.radians(turn) + (math.pi if side < 0 else 0)
        z = float(np.median(level(np.array([[x, y]] * 2) - side * 0)))
        piers.append(dict(name=key, x=x, y=y, level=round(z, 2), heading=round(math.atan2(math.sin(heading), math.cos(heading)), 5),
                          kind='large' if wide > 12 else 'small', ways={'oksu': 'ways', 'seoulsup': 'ways', 'magok': 'ways2'}.get(key)))
    info = dict(origin=track.ORIGIN, metres=[round(v, 4) for v in track.plane()], unit=UNIT, along=ALONG, heading=HEADING, step=track.STEP,
                length=track.LENGTH, beam=track.BEAM, meshes=table, tracks=rows, piers=piers, corners=first, indices=start,
                lines=[dict(name=l['name'], ships=l['ships'], phase=l['phase'], stride=l['stride'], round=l['round'],
                            legs=[[f'{a}>{b}', *(round(v, 2) for v in rest)] for a, b, *rest in l['legs']]) for l in lines])
    text = json.dumps(info, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    body = struct.pack('<I', len(text)) + text + np.concatenate(vertices).tobytes()
    body += np.concatenate(triangles).tobytes()
    body += b'\0' * (-len(body) % 4) + np.concatenate(steps).tobytes()
    data = b'RBS1' + zlib.compress(body, 9)
    FOLDER.mkdir(parents=True, exist_ok=True)
    (FOLDER / 'river_bus.bin').write_bytes(data)
    print(len(data), 'bytes,', first, 'corners,', start // 3, 'triangles,', {k: v['indices'] // 3 for k, v in table.items()})
    sources = {'input': 'https://download.geofabrik.de/asia/south-korea/south-korea-261211.osm.pbf',
               'attribution': '© OpenStreetMap contributors, via Geofabrik', 'license': 'https://opendatacommons.org/licenses/odbl/1-0/',
               'lettering': 'Noto Sans KR, SIL Open Font License 1.1 (outlines of four letters)',
               'files': {'river_bus.bin': {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}}}
    (FOLDER / 'sources.json').write_text(json.dumps(sources, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
