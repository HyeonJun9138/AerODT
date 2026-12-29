"""Build mapped Seoul bus signs and shelters. No travel-time data or traffic control.

Run road_signal_models.py in Blender first. Then, with the built local elevation
reader, Pillow, NumPy, SciPy and osmium, run
python tools/ground_tiles/road_signals.py path/to/south-korea-261211.osm.pbf --font path/to/NotoSansKR-VF.ttf
The atlas contains lettering only. The font itself is not packaged.
"""
import argparse
from functools import lru_cache
import hashlib
from io import BytesIO
import json
import math
from pathlib import Path
import re
import struct
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
sys.path.insert(0, str(ROOT / 'tools/ground_tiles'))
from build_street_lights import CELL, Frame  # noqa: E402
from tree_tiles import ecef, enu_frame  # noqa: E402
import tree_glb  # noqa: E402

ASSETS = ROOT / 'models/visual_assets/environment'
WORK = ROOT / 'data/workspace/road_signals'
RANGE = 750
MAX_STOPS = 32
DECK_HEIGHT = .168
WIDTH, HEIGHT = 224, 512
CREDIT = '© OpenStreetMap contributors, via Geofabrik (ODbL 1.0)'


def candidates(pbf, sites):
    """Only pole locations mapped as named boarding platforms. A stop_position
    or a traffic_signals node on the road centreline is not street furniture."""
    from osm_extract import osmium

    stream = osmium.FileProcessor(str(pbf), osmium.osm.NODE)
    platforms = {key: [] for key in sites}
    for node in stream.with_filter(osmium.filter.TagFilter(('highway', 'bus_stop'))):
        tags = node.tags
        if not (node.location.valid() and tags.get('public_transport') == 'platform' and
                tags.get('bus') == 'yes' and tags.get('name') and tags.get('indoor') != 'yes' and
                tags.get('location') != 'underground' and tags.get('access') not in ('no', 'private')):
            continue
        lon, lat = node.location.lon, node.location.lat
        if not (37.2 < lat < 37.9 and 126.3 < lon < 127.7):
            continue
        d, key = min((math.hypot((lon-x)*88400, (lat-y)*110980), k) for k, (x, y) in sites.items())
        if 155 < d < RANGE:
            platforms[key].append((node.id, lon, lat, dict(tags), d))
    return platforms


class Pavement:
    """Use the same width and ground segments that the map paints. RL01 stores
    quarter-metres relative to the lower left of each 4096 m block."""
    def __init__(self, data):
        magic, cols, rows, count, lon, lat = struct.unpack_from('<4sIIIdd', data)
        if magic != b'RL01' or len(data) != 32 + 4*(cols*rows+1) + 12*count:
            raise ValueError('Invalid pavement header')
        self.frame = Frame(lon, lat)
        self.east, self.north, _ = enu_frame(lon, lat)
        offsets = np.frombuffer(data, '<u4', cols*rows+1, 32)
        cell = np.repeat(np.arange(cols*rows), np.diff(offsets))
        origin = np.column_stack((cell % cols - cols//2, cell//cols - rows//2))*CELL
        records = np.frombuffer(data, '<i2', 6*count, 32+offsets.nbytes).reshape(-1, 6)
        self.start = origin + records[:, :2]*.25
        self.line = (records[:, 2:4]-records[:, :2])*.25
        self.length2 = (self.line**2).sum(axis=1)
        flags = records[:, 5].astype('uint16')
        self.half = (flags >> 8)*.125
        self.bridge = (flags & 16) != 0
        self.segments = cKDTree(self.start + self.line*.5)

    def edge(self, site):
        # A road segment can be up to 256 m long. Include even one whose
        # endpoint alone is near this platform, plus the widest road.
        ids = np.asarray(self.segments.query_ball_point(site, 162), dtype=int)
        if not len(ids):
            return None
        relative = site - self.start[ids]
        norm = self.length2[ids]
        along = np.clip((relative*self.line[ids]).sum(axis=1)/norm, 0., 1.)
        vector = relative - self.line[ids]*along[:, None]
        distances = np.linalg.norm(vector, axis=1)-self.half[ids]
        i = int(distances.argmin())
        k = ids[i]
        return float(distances[i]), self.bridge[k], self.line[k]/math.sqrt(norm[i]), vector[i]

    def align(self, site):
        """Keep the actual platform node or omit it. Never move one out of a lane."""
        result = self.edge(site)
        if result is None:
            return None
        clearance, bridge, tangent, delta = result
        if bridge or clearance < .28 or clearance > 8:
            return None
        normal = np.array([-tangent[1], tangent[0]])
        if normal @ delta < 0:
            normal, tangent = -normal, -tangent
        if normal @ delta < .75*np.linalg.norm(delta):
            return None
        return normal, tangent, round(clearance, 2)

    def room(self, site, outward, along):
        """Require the entire landing to fit outside the mapped carriageways."""
        for s in np.linspace(-.45, 4.50, 21):
            for back in np.linspace(-.24, 1.86, 10):
                result = self.edge(site + along*s + outward*back)
                if result is None or result[0] < .075 or result[1]:
                    return False
        return True


def select(records, road, dem):
    from building_fit import rendered_ground

    stops, points = [], []
    for node, lon, lat, tags, distance in sorted(records, key=lambda row: (row[-1], row[0])):
        point = np.array(road.frame.local(lon, lat))
        alignment = road.align(point)
        if alignment is None or any(np.linalg.norm(point-other) < 6 for other in points):
            continue
        normal, tangent, gap = alignment
        # Map the outward direction from the road survey into local WGS84 ENU.
        axis = normal[0]*road.east + normal[1]*road.north
        east, north, _ = enu_frame(lon, lat)
        heading = math.atan2(axis @ east, axis @ north)
        shelter = tags.get('shelter') == 'yes' and road.room(point, normal, tangent)
        stops.append(dict(osm=node, lon=lon, lat=lat, name=tags.get('name:ko') or tags['name'],
                          english=tags.get('name:en', ''), ref=tags.get('ref', ''),
                          routes=[v.strip() for v in tags.get('route_ref', '').split(';') if v.strip()],
                          shelter=shelter, bench=shelter and tags.get('bench') == 'yes',
                          light=shelter and tags.get('lit') == 'yes', heading_deg=round(math.degrees(heading)%360, 3),
                          clearance_m=gap, distance_m=round(distance, 2)))
        points.append(point)
        if len(stops) == MAX_STOPS:
            break
    if not stops:
        return []
    # Also check the far corner under the canopy. A rigid roof does not
    # belong across a steep cut, and the posts can only absorb 0.3 m of slope.
    lon, lat, heading = np.array([(p['lon'], p['lat'], math.radians(p['heading_deg'])) for p in stops]).T
    base = rendered_ground(dem, lon, lat)
    cx, cy = np.cos(heading), np.sin(heading)
    corner = rendered_ground(dem, lon + (4.11*cx+1.47*cy)/(111320*np.cos(np.radians(lat))),
                             lat + (-4.11*cy+1.47*cx)/110980)
    if not np.isfinite(base).all():
        raise ValueError('Missing terrain under platform')
    for p, h, far in zip(stops, base, corner):
        p['ground_m'] = round(float(h), 3)
        if not np.isfinite(far) or abs(far-h) > .24:
            p.update(shelter=False, bench=False, light=False)
        p['platform_m'] = DECK_HEIGHT if p['shelter'] else 0.
    return stops


def sign(p, font):
    """The two printed faces use the same local name and recorded route references."""
    blue, ink = '#066ba9', '#113048'
    image = Image.new('RGB', (WIDTH, HEIGHT), '#f7f8ef')
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, WIDTH, 129), fill=blue)
    # Original bus pictogram: windscreen, wheels, mirrors and headlamps.
    draw.rounded_rectangle((76, 19, 148, 95), radius=11, fill='white')
    draw.rounded_rectangle((83, 35, 141, 70), radius=5, fill=blue)
    draw.rectangle((103, 24, 121, 29), fill=blue)
    for x in (89, 135):
        draw.rounded_rectangle((x-6, 89, x+6, 104), radius=3, fill='white')
        draw.ellipse((x-5, 76, x+5, 86), fill=blue)
    for x in (69, 155):
        draw.rounded_rectangle((x-3, 40, x+3, 60), radius=3, fill='white')
    draw.rectangle((0, 119, WIDTH, 129), fill='#fac340')

    def line(text, centre, size, colour, width=202):
        if not text:
            return
        f = font(size)
        w = max(1, math.ceil(f.getlength(text))+4)
        mask = Image.new('L', (w, size*2))
        ImageDraw.Draw(mask).text((w/2, size), text, fill=255, font=f, anchor='mm')
        if w > width:
            mask = mask.resize((width, mask.height), Image.Resampling.LANCZOS)
        image.paste(colour, (centre[0]-mask.width//2, centre[1]-size,
                             centre[0]-mask.width//2+mask.width, centre[1]+size), mask)

    name = p['name']
    if len(name) <= 8:
        line(name, (112, 185), 37, ink)
    else:
        mid = (len(name)+1)//2
        line(name[:mid], (112, 164), 29, ink)
        line(name[mid:], (112, 202), 29, ink)
    line(p['english'], (112, 239), 16, ink)
    draw.line((14, 262, 210, 262), fill='#77a5bf', width=3)
    routes = p['routes'][:6]
    if routes:
        line('버스 정류장', (112, 291), 22, ink)
    else:
        line('버스 정류장', (112, 330), 31, ink)
        line('BUS STOP', (112, 391), 22, blue)
    if len(p['routes']) > 6:
        routes[5] = '…'
    for i, code in enumerate(routes):
        x = 62+(i%2)*100
        y = 338+(i//2)*40
        draw.rounded_rectangle((x-46, y-17, x+46, y+17), radius=7, fill=ink)
        line(code, (x, y), 21, 'white', 84)
    draw.rectangle((0, 451, WIDTH, HEIGHT), fill=blue)
    if p['ref'] or routes:
        line(p['ref'] or 'BUS STOP', (112, 479), 30, 'white')
    return image


def fascia(p, font):
    """Printed shelter name strip, separate from the retroreflective post."""
    image = Image.new('RGB', (556, 40), '#056fa0')
    draw = ImageDraw.Draw(image)
    name = p['name']
    f = font(24)
    w = math.ceil(f.getlength(name))+4
    mask = Image.new('L', (w, 40))
    ImageDraw.Draw(mask).text((2, 18), name, fill=255, font=f, anchor='lm')
    if w > 430:
        mask = mask.resize((430, 40), Image.Resampling.LANCZOS)
    image.paste('white', (14, 0, 14+mask.width, 40), mask)
    if p['ref']:
        draw.rectangle((457, 0, 555, 40), fill='#163749')
        draw.text((506, 19), p['ref'], font=font(19), anchor='mm', fill='#ffdd75')
    return image


def png(image, roughness, emissive=None):
    data = BytesIO()
    image.save(data, 'PNG', optimize=True)
    return dict(image=data.getvalue(), mime='image/png', mask=False, wrap=33071, roughness=roughness, emissive=emissive)


def boards(stops, translations, yaw, font):
    """One atlas and one batch, with duplicated reverse faces for legible text on both sides."""
    cols = min(8, len(stops))
    strips = sum(p['shelter'] for p in stops)
    base = math.ceil(len(stops)/cols)*460
    atlas = Image.new('RGB', (max(cols*(WIDTH+4), min(3, strips)*560), base+math.ceil(strips/3)*44))
    points, normals, uv, indices = [], [], [], []
    strip = 0
    for i, (p, t, angle) in enumerate(zip(stops, translations, yaw)):
        x, y = i%cols*(WIDTH+4)+2, i//cols*460+2
        atlas.paste(sign(p, font).resize((WIDTH, 456), Image.Resampling.LANCZOS), (x, y))
        c, s = math.cos(angle), math.sin(angle)

        def panel(side, left, top, w, h, cx, height, span, depth, rise):
            start = len(points)
            for u, v in ((0, 1), (1, 1), (1, 0), (0, 0)):
                dx, dz = cx+(u-.5)*span*side, depth*side
                points.append(t+[c*dx+s*dz, height-v*rise, -s*dx+c*dz])
                normals.append((s*side, 0., c*side))
                uv.append(((left+u*(w-1)+.5)/atlas.width, (top+v*(h-1)+.5)/atlas.height))
            indices.extend(start+j for j in (0, 1, 2, 0, 2, 3))

        for side in (-1, 1):
            panel(side, x, y, WIDTH, 456, 0., 3.012, .606, .079, 1.464)
        if p['shelter']:
            x, y = strip%3*560+2, base+strip//3*44+2
            atlas.paste(fascia(p, font), (x, y))
            panel(1, x, y, 556, 40, 2.34, 2.758, 2.64, .091, .172)
            strip += 1
    arrays = dict(position=np.array(points), normal=np.array(normals), color=np.ones((len(points), 4)),
                  index=np.array(indices), uv=np.array(uv))
    return {'name': 'Printed stop names', 'parts': [(arrays, 'sign', (1, 1, 1))]}, atlas


@lru_cache(maxsize=2)
def paving_tile(bench):
    """4.95 x 2.10 m granite landing. 7.5 mm texels. The height field
    drives the normals of mortar grooves and raised tactile studs."""
    row, col = np.mgrid[:280, :660]
    x, y = (col+.5)*.0075-.45, (row+.5)*.0075-.24
    course = row//40
    stagger = col + (course%2)*30
    warning = (course == 1) & (col >= 100) & (col < 580)
    u = np.where(warning, (col-100)%40, stagger%60)
    left = np.minimum(u, np.where(warning, 39, 59)-u)
    edge = np.minimum(left, np.minimum(row%40, 39-row%40))
    height = np.where(edge == 0, -.0028, 0.)
    distance = np.hypot((u % 8)-3.5, row%8-3.5)
    studs = warning*np.clip(2.48-distance, 0., 1.)
    height += .0045*studs
    dy, dx = np.gradient(height, .0075)
    normals = np.dstack((-dx, -dy, np.ones_like(height)))
    normals /= np.linalg.norm(normals, axis=2, keepdims=True)

    rng = np.random.default_rng(539)
    values = rng.integers(-9, 10, (7, 12))[course, stagger//60]
    aggregate = rng.integers(-1, 2, row.shape)*3
    rgb = np.where(warning[:, :, None], [229., 175., 43.], [161., 166., 170.])
    rgb += (np.where(warning, studs*9., values)+aggregate)[:, :, None]
    ambient = np.where(edge == 0, .78, np.where(edge == 1, 1.04, 1.))
    # Broad penumbra under the roof, tighter occlusion at the steel feet.
    ambient *= 1-.14*np.exp(-((x-2.31)/2.13)**6-((y-.97)/1.14)**4)
    for px, py in [(0., 0.), (.57, 1.47), (2.34, 1.47), (4.11, 1.47)]:
        ambient *= 1-.51*np.exp(-((x-px)**2+(y-py)**2)/.041)
    if bench:
        ambient *= 1-.29*np.exp(-((x-2.34)/1.25)**6-((y-1.03)/.42)**2)
        for px in (1.32, 2.34, 3.36):
            ambient *= 1-.51*np.exp(-((x-px)**2+(y-1.018)**2)/.011)
    colour = np.rint(rgb*ambient[:, :, None]/3.)*3.
    return colour.astype('uint8'), np.rint(127.5*(normals+1.)).astype('uint8')


def landing(stops, translations, yaw):
    """Batch the slab edges and all tops, with an atlas variant only where
    needed for bench shadows. No per-stop material or texture fetch."""
    variants = sorted({s['bench'] for s in stops if s['shelter']})
    colours, normals = zip(*(paving_tile(v) for v in variants))
    heights = len(variants)*280
    points, indices, uv, norms, vertex = [], [], [], [], []
    for p, t, angle in zip(stops, translations, yaw):
        if not p['shelter']:
            continue
        c, s = math.cos(angle), math.sin(angle)
        offset = variants.index(p['bench'])*280
        corners = [(-.45, -.24), (4.50, -.24), (4.50, 1.86), (-.45, 1.86)]
        base = len(points)
        for (dx, dy), (u, v) in zip(corners, [(0, 0), (1, 0), (1, 1), (0, 1)]):
            points.append(t+[c*dx-s*dy, 0., -s*dx-c*dy])
            norms.append((0., 1., 0.))
            uv.append(((.5+659*u)/660, (.5+offset+279*v)/heights))
            vertex.append((1., 1., 1., 1.))
        indices.extend(base+i for i in (0, 1, 2, 0, 2, 3))
        for i, (nx, nz) in enumerate(((0, 1), (1, 0), (0, -1), (-1, 0))):
            start = len(points)
            for j, sink in ((0, 0.), (0, .49), (1, .49), (1, 0.)):
                points.append(points[base+(i+j)%4]-[0., sink, 0.])
                norms.append((c*nx+s*nz, 0., -s*nx+c*nz))
                # A patch away from the seams provides a valid tangent frame
                # when Cesium differentiates the normal-mapped edge UVs.
                uv.append((.21+.04*j, (offset+12+36*sink)/heights))
                vertex.append((.42, .42, .42, 1.) if sink else (.76, .76, .76, 1.))
            indices.extend(start+j for j in (0, 1, 2, 0, 2, 3))
    arrays = dict(position=np.array(points), normal=np.array(norms), color=np.array(vertex),
                  index=np.array(indices), uv=np.array(uv))
    return ({'name': 'Landing', 'parts': [(arrays, 'paving', (1, 1, 1))]},
            png(Image.fromarray(np.vstack(colours)), .83), png(Image.fromarray(np.vstack(normals)), .83)['image'])


def put_glb(path, kit, palette, stops, translations, yaw, nameplates):
    """One draw per kind of hardware. Each hardware part has one colour/normal mesh."""
    nodes = [nameplates]
    normal_map = None
    if any(p['shelter'] for p in stops):
        deck, palette['paving'], normal_map = landing(stops, translations, yaw)
        nodes.append(deck)
    rotations = np.column_stack((np.zeros_like(yaw), np.sin(yaw/2), np.zeros_like(yaw), np.cos(yaw/2)))
    for kind, shape in kit.items():
        ids = [i for i, p in enumerate(stops) if kind == 'pole' or p['shelter' if kind == 'glass' else kind]]
        if not ids:
            continue
        arrays = {k: np.asarray(v, dtype=float if k != 'index' else int) for k, v in shape.items()}
        arrays['uv'] = np.zeros((len(arrays['position']), 2))
        finish = kind if kind in ('glass', 'light') else 'metal'
        nodes.append(dict(name=kind, parts=[(arrays, finish, (1, 1, 1))],
                          instances=(translations[ids], rotations[ids], np.ones((len(ids), 3)))))
    tree_glb.glb(nodes, '', path, palette=palette)
    # The common tree packer writes opaque finishes. Keep its packed
    # geometry, and mark only the laminated windscreens translucent.
    data = path.read_bytes()
    size, = struct.unpack_from('<I', data, 12)
    doc = json.loads(data[20:20+size])
    blob = data[28+size:]
    if normal_map:
        view = len(doc['bufferViews'])
        doc['bufferViews'].append(dict(buffer=0, byteOffset=len(blob), byteLength=len(normal_map)))
        doc['textures'].append(dict(sampler=0, source=len(doc['images'])))
        doc['images'].append(dict(bufferView=view, mimeType='image/png'))
        blob += normal_map
        doc['buffers'][0]['byteLength'] = len(blob)
        blob += b'\0'*(-len(blob)%4)
    doc['asset'].update(generator='AeroDT road_signals / Blender', copyright=CREDIT)
    doc['extras'] = {'platforms': stops}
    for material in doc['materials']:
        pbr = material['pbrMetallicRoughness']
        if material['name'] == 'glass':
            material.update(alphaMode='BLEND')
            pbr['baseColorFactor'] = [1, 1, 1, .29]
        elif material['name'] == 'metal':
            pbr['metallicFactor'] = .28
        elif material['name'] == 'paving':
            material['normalTexture'] = {'index': len(doc['textures'])-1}
    payload = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf8')
    payload += b' '*(-len(payload)%4)
    length = 28 + len(payload) + len(blob)
    path.write_bytes(struct.pack('<4sIII4s', b'glTF', 2, length, len(payload), b'JSON') + payload +
                     struct.pack('<I4s', len(blob), b'BIN\0') + blob)
    return len(nodes)


def write(out, centre, kit, stops, font):
    out.mkdir(exist_ok=True, parents=True)
    east, north, up = enu_frame(*centre)
    origin = ecef(*centre, 0.)
    frame = np.eye(4)
    frame[:3, 0], frame[:3, 1], frame[:3, 2], frame[:3, 3] = east, north, up, origin
    lon, lat, h = np.array([(p['lon'], p['lat'], p['ground_m']) for p in stops]).T
    relative = ecef(lon, lat, h)-origin
    translations = np.column_stack((relative@east, relative@up, -(relative@north)))
    translations[:, 1] += [p['platform_m'] for p in stops]
    yaw = -np.radians([p['heading_deg'] for p in stops])
    plates, atlas = boards(stops, translations, yaw, font)
    white = Image.new('RGB', (2, 2), 'white')
    palette = {'sign': png(atlas, .52, (.15, .15, .15)), 'metal': png(white, .42),
               'glass': png(white, .18), 'light': png(white, .25, (.93, .86, .72))}
    model = out / 'structures.glb'
    draws = put_glb(model, kit, palette, stops, translations, yaw, plates)
    margin = .000065
    bounds = [math.radians(v) for v in (min(lon)-margin, min(lat)-margin, max(lon)+margin, max(lat)+margin)]
    bounds += [min(h)-.6, max(h)+3.4]
    root = dict(boundingVolume={'region': bounds}, transform=frame.T.ravel().tolist(), geometricError=0,
                refine='REPLACE', content={'uri': model.name})
    # Cesium skips the entire tileset at zero screen-space error. Only
    # the leaf has zero error, and both URLs share a cache generation.
    spec = dict(asset={'version': '1.1'}, geometricError=100, root=root)
    version = hashlib.sha256(json.dumps(spec).encode('utf8')+model.read_bytes()).hexdigest()[:12]
    root['content']['uri'] += f'?v={version}'
    tileset = out / 'tileset.json'
    tileset.write_text(json.dumps(spec), encoding='utf8')
    return dict(center=centre, version=version, stops=len(stops), shelters=sum(p['shelter'] for p in stops),
                benches=sum(p['bench'] for p in stops), lights=sum(p['light'] for p in stops), draws=draws,
                bytes=model.stat().st_size)


def build(pbf, font_path, out):
    import building_fit

    metadata = json.loads((ASSETS / 'street_lights/pavement_sources.json').read_bytes())
    paving = (ASSETS / 'street_lights/capital_pavement.bin').read_bytes()
    with pbf.open('rb') as source:
        if hashlib.file_digest(source, 'sha256').hexdigest() != metadata['input_sha256']:
            raise ValueError('Use the same OSM extract for stations and roads')
    if hashlib.sha256(paving).hexdigest() != metadata['capital']['sha256']:
        raise ValueError('Pavement checksum does not match the surveyed roads')
    index = {k: metadata[k] for k in ('attribution', 'copyright', 'license', 'input', 'input_sha256')}
    index.update(schema_version=1, places={}, pavement_sha256=metadata['capital']['sha256'],
                 description='ODbL 1.0 derived database. Platform names and positions are mapped. Sign designs, '
                             'orientation and shelter geometry are illustrative. Not a current transit schedule.')
    sites = {p['id'].lower(): (p['longitude'], p['latitude'])
             for p in json.loads((ROOT / 'data/workspace/simulation/vertiports.json').read_bytes())['vertiports']
             if p['latitude'] > 37 and re.fullmatch('vp[0-9]+', p['id'].lower())}
    kit = json.loads((WORK / 'kit.json').read_bytes())
    fonts = {}

    def font(size):
        if size not in fonts:
            fonts[size] = ImageFont.truetype(str(font_path), size)
            fonts[size].set_variation_by_axes([650 if size >= 24 else 500])
        return fonts[size]

    road = Pavement(paving)
    platforms = candidates(pbf, sites)
    dem = building_fit.LocalDem(ROOT / 'data/workspace/terrain/fabdem_v1_2/package')
    try:
        for key, centre in sorted(sites.items()):
            stops = select(platforms[key], road, dem)
            if not stops:
                continue
            record = write(out / key, centre, kit, stops, font)
            index['places'][key] = record
            print(key, record)
    finally:
        dem.close()
    (out / 'index.json').write_text(json.dumps(index, ensure_ascii=False, indent=1)+'\n', encoding='utf8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pbf', type=Path)
    parser.add_argument('--font', type=Path, required=True)
    parser.add_argument('--out', type=Path, default=ASSETS / 'road_signals')
    args = parser.parse_args()
    build(args.pbf, args.font, args.out)
