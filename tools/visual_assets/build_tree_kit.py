"""Grows the plants of Seoul and photographs them: far pictures, near and middle meshes and their leaf atlas.

    <python with numpy, scipy, Pillow> build_tree_kit.py [out=<folder>] [work=<scratch folder>] [only=zelkova_a,...] [node=<exe>]

Everything is grown from rules (tree_kit/species.py: habit, tree_kit/sprays.py: twigs and leaves), nothing is bought or
copied; the bark strips start from Poly Haven's CC0 photograph of Tree Small 02. The pictures are taken on the graphics
card through a browser (tree_kit/shoot.mjs, needs Playwright and Edge). The format is described in models/visual_assets/environment/tree_kit/README.md.
"""
import json
import math
import os
import pickle
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

for _name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS'):      # one thread for each plant
    os.environ.setdefault(_name, '1')
import numpy as np  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tree_kit import assembly, atlas, cards, grasses, pictures, species, sprays  # noqa: E402
from tree_kit.assembly import LEAF_REF, lin  # noqa: E402
from tree_kit.growth import smooth, unit  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'models/visual_assets/environment/tree_kit'
AZIMUTHS, ELEVATIONS, CELL = 8, (5, 30, 65), 128

# What the renderer is told about each plant. autumn: the span of its colours then (sRGB in the sun). far, borrows: the far
# pictures are those of another plant at its own size, for all looks or for one (a bare maple whose short trunk stands
# below the ground is a bare shrub).
PLANTS = [
    dict(id='zelkova_a', name='느티나무', kind='tree', where=['street', 'park', 'estate', 'bank'], weight=1.0, tint='broadleaf', autumn=[[176, 106, 44], [150, 74, 42]], looks=['leaf', 'bare']),
    dict(id='ginkgo_a', name='은행나무', kind='tree', where=['street', 'park', 'estate'], weight=1.0, tint='broadleaf', autumn=[[222, 178, 44], [206, 160, 40]], looks=['leaf', 'bare']),
    dict(id='plane_a', name='플라타너스', kind='tree', where=['street', 'park'], weight=0.7, tint='broadleaf', autumn=[[164, 124, 58], [140, 100, 54]], looks=['leaf', 'bare']),
    dict(id='oak_a', name='참나무', kind='tree', where=['hill', 'park'], weight=1.0, tint='broadleaf', autumn=[[172, 122, 54], [146, 88, 44]], looks=['leaf', 'bare']),
    dict(id='cherry_a', name='벚나무', kind='tree', where=['park', 'bank', 'street', 'estate', 'hill'], weight=0.7, tint='broadleaf', autumn=[[186, 88, 48], [196, 124, 54]], looks=['leaf', 'bare', 'blossom']),
    dict(id='maple_a', name='단풍나무', kind='tree', where=['estate', 'park', 'hill'], weight=0.6, tint='broadleaf', autumn=[[176, 44, 32], [206, 88, 40]], looks=['leaf', 'bare']),
    dict(id='metasequoia_a', name='메타세쿼이아', kind='tree', where=['street', 'park', 'bank'], weight=0.2, tint='broadleaf', autumn=[[158, 86, 46], [176, 104, 54]], looks=['leaf', 'bare']),
    dict(id='red_pine_a', name='소나무', kind='tree', where=['estate', 'park', 'hill'], weight=0.8, tint='pine', evergreen=True, looks=['leaf']),
    dict(id='red_pine_b', name='소나무', kind='tree', where=['hill', 'estate', 'park'], weight=1.0, tint='pine', evergreen=True, looks=['leaf']),
    dict(id='korean_pine_a', name='잣나무', kind='tree', where=['hill', 'park', 'estate'], weight=0.5, tint='pine', evergreen=True, looks=['leaf']),
    dict(id='hedge_a', name='회양목', kind='shrub', where=['estate', 'street', 'park'], weight=1.0, tint='broadleaf', evergreen=True, looks=['leaf']),
    dict(id='shrub_a', name='개나리', kind='shrub', where=['park', 'bank', 'hill', 'estate'], weight=1.0, tint='broadleaf', autumn=[[150, 110, 56], [130, 84, 50]], looks=['leaf', 'bare'],
         borrows={'bare': 'maple_a'}),
    dict(id='silver_grass_a', name='억새', kind='grass', where=['bank', 'park', 'hill'], weight=1.0, tint='reed', looks=['leaf']),
    dict(id='reed_a', name='갈대', kind='reed', where=['bank'], weight=1.0, tint='reed', looks=['leaf'], far='silver_grass_a'),
    dict(id='grass_a', name='들풀', kind='grass', where=['park', 'bank', 'hill'], weight=1.0, tint='meadow', looks=['leaf'], far='silver_grass_a'),
]


def own_looks(plant):
    """The looks a plant has far pictures of its own for."""
    return [] if plant.get('far') else [look for look in plant['looks'] if look not in plant.get('borrows', {})]


def options(argv):
    return dict(a.split('=', 1) for a in argv if '=' in a)


def say(*what):
    print(time.strftime('%H:%M:%S'), *what, flush=True)


def grow(plant, look, work):
    """The full mesh of a plant in one look, with everything the camera needs per vertex."""
    name = plant['id']
    if name in grasses.GRASSES:
        kind = dict(grasses.GRASSES[name])
        mesh = grasses.tuft(name)
        rng = np.random.default_rng(1)
        n = len(mesh['pos'])
        c = lin(LEAF_REF)[None] * mesh['shade'][:, None]
        c = grasses.plumed(c, mesh)
        out = dict(pos=mesh['pos'], tri=mesh['tri'], colour=c, leaf=np.ones(n), centre=mesh['pos'], radius=np.zeros(n))
        tree = placed = None
    else:
        tree, kind, rng = species.grown(name, work)
        placed = assembly.clothe(tree, kind, rng)
        out = assembly.plant(tree, kind, placed, look)
    light = assembly.light_of(out, kind)
    p = out['centre']
    out['bulge'] = unit(light.sample(light.normal, p))
    out['open'] = light.free(p)
    if name in grasses.GRASSES:
        out['open'] = grasses.openness(out['pos'][:, 2] / kind['height'])
    elif kind['height'] < 3:            # low plants: dark at the foot
        out['open'] *= 0.35 + 0.65 * smooth(0, 0.55, out['pos'][:, 2] / kind['height'])
    # leaves and twigs take half of their light as part of the crown, as the cards of the near trees do
    out['share'] = np.where(out['leaf'] > 0.5, 0.55, 0.10 + 0.45 * (1 - smooth(0.012, 0.040, out['radius'])))
    return out, kind, tree, placed, light


def frame_of(out, kind):
    """The square of metres that holds the plant from every side: (span, height of its centre)."""
    p = out['pos']
    r = np.linalg.norm(p[:, :2], axis=1)
    low, high = p[:, 2].min(), p[:, 2].max()
    best = None
    for centre in np.linspace(0.40, 0.60, 21) * high:
        half = r.max()
        for e in ELEVATIONS:
            c, s = math.cos(math.radians(e)), math.sin(math.radians(e))
            half = max(half, np.max(np.abs((p[:, 2] - centre) * c) + r * s))
        if best is None or half < best[0]:
            best = (half, centre)
    return round(best[0] * 2 * 1.045, 3), round(best[1], 3)


def views(centre):
    """Eight sides at each height of the eye; right, up and back are the camera's axes in the plant's frame."""
    out = []
    for e in ELEVATIONS:
        for k in range(AZIMUTHS):
            a, b = 2 * math.pi * k / AZIMUTHS, math.radians(e)
            back = np.array([math.sin(a) * math.cos(b), math.cos(a) * math.cos(b), math.sin(b)])
            right = unit(np.cross(-back, np.array([0, 0, 1.0])))
            up = np.cross(right, -back)
            out.append(dict(right=right.tolist(), up=up.tolist(), back=back.tolist(), centre=[0, 0, centre]))
    return out


NODE = os.environ.get('AERODT_NODE') or shutil.which('node') or 'node'


def for_camera(path, mesh):
    """A mesh as the camera reads it: positions, colour and openness, crown normal and its share, triangles."""
    n = len(mesh['pos'])
    with open(path, 'wb') as f:
        f.write(np.asarray(mesh['pos'], '<f4').tobytes())
        f.write(np.column_stack([mesh['colour'], mesh['open']]).astype('<f2').tobytes())
        f.write(np.round(np.column_stack([mesh['bulge'], mesh['share']]).clip(-1, 1) * 127).astype('i1').tobytes())
        f.write(np.asarray(mesh['tri'], '<u4').tobytes())
    return dict(mesh=str(path), vertices=n, triangles=len(mesh['tri']))


def photograph(shots, work, node):
    path = work / 'job.json'
    path.write_text(json.dumps(dict(shots=shots)))
    run = subprocess.run([node, str(Path(__file__).resolve().parent / 'tree_kit/shoot.mjs'), str(path)], capture_output=True, text=True, encoding='utf-8', errors='replace')
    say('camera', run.returncode, *['\n  ' + l for l in run.stdout.splitlines()])
    if run.returncode:
        raise SystemExit(run.stderr[-3000:])


def developed(path, places, cell):
    """The photographs of one shot, row 0 at the top: places x height x width x 8, premultiplied by coverage
    (colour linear 3, coverage, normal 3, openness)."""
    q = np.fromfile(path, '<f2').reshape(places, 2, cell[1], cell[0], 4).astype(np.float32)
    return np.concatenate([q[:, 0], q[:, 1]], -1)[:, ::-1]


def one(plant, look, work):
    """Grows one look of one plant and lays it ready for the camera. Returns its frame and size."""
    t = time.time()
    mesh, kind, tree, placed, light = grow(plant, look, work)
    key = plant['id'] + '-' + look
    file = for_camera(work / (key + '.mesh'), mesh)
    (work / (key + '.light')).write_bytes(pickle.dumps(light))
    return key, frame_of(mesh, kind), file, float(mesh['pos'][:, 2].max()), float(mesh['open'].mean()), kind['height'], round(time.time() - t, 1)


PHOTO = Path(__file__).resolve().parent / 'tree_kit/bark_grain.webp'
# Limbs drawn as wood: thinnest radius (the first that fits), sides by radius, metres between rings; then the most
# triangles of a tree, how far its cards turn out of the crown and how loosely they hang (radians).
NEAR = {'leaf': ((0.014, 0.017, 0.020, 0.024, 0.030, 0.036, 0.045, 0.06), ((0.12, 8), (0.05, 5), (0, 3)), 0.62, 5900, 0.32, 0.40),
        'bare': ((0.007, 0.009, 0.011, 0.014, 0.017, 0.020, 0.025, 0.03), ((0.12, 9), (0.05, 6), (0.025, 4), (0, 3)), 0.62, 5900, 0.22, 0.45)}
MID = {'leaf': ((0.04, 0.05, 0.06, 0.075, 0.09, 0.12, 0.2), ((0.12, 5), (0, 3)), 1.3, 880, 0.50, 0.25),
       'bare': ((0.012, 0.015, 0.018, 0.021, 0.024, 0.03, 0.04, 0.05), ((0.12, 5), (0, 3)), 1.9, 880, 0.35, 0.30)}


def leaf_atlas(work, out, node, photo, shoot=True):
    items, strips, used = atlas.layout()
    say('leaf atlas', len(items), 'pictures, rows used', used, 'of', atlas.SIZE - atlas.STRIP_H)
    if shoot:
        file, n, u = for_camera(work / 'atlas.mesh', atlas.table(items)), atlas.SIZE // 512, 512 * atlas.UNIT
        places = [dict(right=[1, 0, 0], up=[0, 1, 0], back=[0, 0, 1], centre=[(x + 0.5 - n / 2) * u, (n / 2 - y - 0.5) * u, 0]) for y in range(n) for x in range(n)]
        photograph([dict(**file, out=str(work / 'atlas.views'), places=places, tile=[u, u], cell=[512, 512], k=6, margin=24, reach=18 * atlas.UNIT, deep=60 * atlas.UNIT * 10)], work, node)
        tiles = developed(work / 'atlas.views', n * n, (512, 512)).reshape(n, n, 512, 512, 8)
        np.save(work / 'atlas.npy', np.concatenate([np.concatenate(list(row), 1) for row in tiles], 0))
    atlas.finish(np.load(work / 'atlas.npy'), items, strips, photo, pictures, out)
    sheet = {}
    for it in items:
        p = it['mesh']['pos']
        leaf = it['mesh']['leaf'] > 0.5
        it['points'] = p[leaf] if leaf.any() else p
        sheet.setdefault((it['name'], it['look'] + '-bough' * bool(it.get('bough'))), []).append(it)
    return sheet, strips


def dress(sprites, windows, fold, crossing):
    for s in sprites:
        main_ = cards.card(s, s['points'][:: max(1, len(s['points']) // 4000)], windows, fold)
        s['cards'] = [main_] + ([cards.cross(*cards.card(s, s['points'][::9], max(1, windows - 1), False), crossing)] if crossing else [])
    return sprites


def close(plant, sheet, strips, work=None):
    """The near and the middle mesh of a plant in each of its looks: lists of packed vertices and triangles."""
    out = {}
    name = plant['id']
    if name in grasses.GRASSES:
        g = grasses.GRASSES[name]
        rng = np.random.default_rng(g['seed'])
        two = sheet[(name, 'leaf')]
        for level, count, windows in (('near', 9 if g['height'] > 1 else 7, 2), ('mid', 5, 1)):
            P, N, U, T, O, n = [], [], [], [], [], 0
            for i in range(count):
                s = two[i % 2]
                x0, x1, y0, y1 = s['box']
                a = math.pi * i / count + rng.normal(0, 0.12)
                off = g['foot'] * rng.uniform(-0.9, 0.9)
                xs, ys = np.linspace(x0, x1, 2), np.linspace(0, y1, windows + 1)
                q = np.array([[x, 0, z] for z in ys for x in xs])
                lean = rng.normal(0, 0.16) * (count > 3)
                q[:, 1] = off + q[:, 2] * lean + 0.25 * lean * q[:, 2] ** 2
                c, sn = math.cos(a), math.sin(a)
                q[:, :2] = np.column_stack([q[:, 0] * c - q[:, 1] * sn, q[:, 0] * sn + q[:, 1] * c])
                uv = np.array([[s['x'] + (x - x0) / (x1 - x0) * s['w'], s['y'] + (y1 - z) / (y1 - y0) * s['h']] for z in ys for x in xs])
                t = np.concatenate([[[2 * k, 2 * k + 1, 2 * k + 3], [2 * k, 2 * k + 3, 2 * k + 2]] for k in range(windows)]) + n
                P.append(q), U.append(uv), T.append(t)
                N.append(unit(np.column_stack([q[:, 0] * 0.5, q[:, 1] * 0.5, np.full(len(q), 0.9 * g['height'])])))
                O.append(grasses.openness(q[:, 2] / g['height']))
                n += len(q)
            out.setdefault('leaf', {})[level] = (cards.pack(np.concatenate(P), np.concatenate(N), np.concatenate(U), np.concatenate(O), (atlas.SIZE, atlas.SIZE)), np.concatenate(T), 0)
        return out
    tree, kind, rng = species.grown(name, work)
    placed = assembly.clothe(tree, kind, rng)
    length = sprays.SPRAYS[kind['spray']]['length']
    low = kind['height'] < 3
    if not low:
        placed = cards.settled(placed, tree, length, kind['base'])
    for look in plant['looks']:
        kept = work and work / f'{name}-{look}.light'
        light = pickle.loads(kept.read_bytes()) if kept and kept.exists() else assembly.light_of(assembly.plant(tree, kind, placed, look), kind)
        for level, table in (('near', NEAR), ('mid', MID)):
            thin, sides, spacing, most, share, loose = table[look if look in table else 'leaf']
            if low:
                thin = {'near': (0.006,), 'mid': ()}[level]
            dice = np.random.default_rng(7)
            strip = strips[kind['bark'] if kind['bark'] in strips else 'maple']
            if level == 'near':
                two = dress(sheet[(kind['spray'], look)], 2, look != 'bare', 0.40)
                P, N, U, T, O = cards.clothed(cards.turned(placed, light, length, share, loose, dice), two, light)
            else:
                bough = (kind['spray'], look + '-bough')
                two = dress(sheet[bough if bough in sheet else (kind['spray'], look)], 2, False, 0.40 if look != 'bare' else 0)
                # as much leaf as the sprays they stand for: an open bough has to be larger for that than a dense one
                full = 1.25 if look == 'bare' else 1.08 if kind['spray'] in atlas.SLIM else 0.84
                group = cards.gathered(placed, two, light, 40 if low else 90 if look != 'bare' else 80, length, np.random.default_rng(2), full)
                span = atlas.BOUGH if bough in sheet else 1
                group['frame'] = group['frame'] / span
                P, N, U, T, O = cards.clothed(cards.turned(group, light, length * span, share, loose, dice), two, light)
                O = O ** 0.8 * 0.94          # fewer cards show more of the dark within, their corners stand out into the light
            solid = 0
            if thin:
                stalk = 0 if low or level == 'mid' or look == 'bare' else 26
                (wp, wn, wu, wt, wr), least = cards.limbs(most - len(T) - stalk * cards.STALK, thin, tree, kind, sides, spacing, strip)
                extra = stalk and cards.stalks(placed, tree, least, length, strip, stalk)
                if extra:
                    wt = np.concatenate([wt, extra[3] + len(wp)])
                    wp, wn, wu = (np.concatenate([a, b]) for a, b in zip((wp, wn, wu), extra))
                wo = light.free(wp)
                P, N, U, T, O = np.concatenate([wp, P]), np.concatenate([wn, N]), np.concatenate([wu, U]), np.concatenate([wt, T + len(wp)]), np.concatenate([wo, O])
                solid = len(wt)
            if low:
                O = O * (0.35 + 0.65 * smooth(0, 0.55, P[:, 2] / kind['height']))
            out.setdefault(look, {})[level] = (cards.pack(P, N, U, O, (atlas.SIZE, atlas.SIZE)), T, solid)
    return out


def write_meshes(made, out):
    """near.bin and mid.bin: all vertices, then all indices (uint16, counted from the first vertex of the plant's look)."""
    info, places = {}, {}
    for level in ('near', 'mid'):
        V, I, first, base = [], [], 0, 0
        for name, looks in made.items():
            for look, levels in looks.items():
                v, t, solid = levels[level]
                assert len(v) < 65536
                places.setdefault(name, {}).setdefault(level, {})[look] = dict(first=first, count=int(t.size), wood=solid * 3, base=base, vertices=len(v))
                V.append(v), I.append(t.astype('<u2').ravel())
                first += t.size
                base += len(v)
        v, i = np.concatenate(V), np.concatenate(I)
        (out / (level + '.bin')).write_bytes(v.tobytes() + i.tobytes())
        info[level] = dict(file=level + '.bin', stride=20, vertices=len(v), index_offset=v.nbytes, indices=len(i), index_type='uint16', bytes=v.nbytes + i.nbytes)
        say(level, {n + ' ' + k: p[level][k]['count'] // 3 for n, p in places.items() for k in p[level]}, info[level]['bytes'] // 1024, 'KB')
    return info, places


def main():
    opt = options(sys.argv[1:])
    out, work = Path(opt.get('out', OUT)), Path(opt.get('work', Path(tempfile.gettempdir()) / 'aerodt_tree_kit'))
    node = opt.get('node', NODE)
    only = opt['only'].split(',') if 'only' in opt else None
    out.mkdir(parents=True, exist_ok=True), work.mkdir(parents=True, exist_ok=True)
    rows, row, wanted = {}, 0, []
    for plant in PLANTS:
        for look in own_looks(plant):
            rows[plant['id'] + '-' + look] = row
            row += len(ELEVATIONS)
            if not only or plant['id'] in only:
                wanted.append((plant, look))
    frames = json.loads((work / 'frames.json').read_text()) if (work / 'frames.json').exists() else {}
    shots = []
    if wanted and opt.get('grow', '1') == '1':
        made = {}
        with ProcessPoolExecutor(int(opt.get('jobs', 7))) as pool:
            for job in as_completed([pool.submit(one, plant, look, work) for plant, look in wanted]):
                key, frame, file, top, light, height, took = job.result()
                made[key] = height, file
                if key.endswith('-leaf'):
                    frames[key[:-5]] = frame
                say(key, file['triangles'], 'triangles, span', *frame, 'top', round(top, 2), 'open', round(light, 2), took, 's')
        (work / 'frames.json').write_text(json.dumps(frames))
        for key, (height, file) in made.items():
            span, centre = frames[key.rsplit('-', 1)[0]]
            shots.append(dict(**file, out=str(work / (key + '.views')), tile=[span, span], cell=[CELL, CELL], k=12, reach=0.75 if height > 3 else 0.12 * height, deep=span, places=views(centre)))
        photograph(shots, work, node)
    if opt.get('far', '1') == '1':
        pictures.far_sheet({p['id']: own_looks(p) for p in PLANTS}, rows, lambda key: developed(work / (key + '.views'), AZIMUTHS * len(ELEVATIONS), (CELL, CELL)), work, out, CELL, AZIMUTHS, ELEVATIONS, say)
    if opt.get('close', '1') == '1':
        sheet, strips = leaf_atlas(work, out, node, opt.get('photo', PHOTO), opt.get('shoot', '1') == '1')
        light_sheet = {k: [{f: s[f] for f in ('x', 'y', 'w', 'h', 'box', 'cover', 'points')} for s in v] for k, v in sheet.items()}
        with ProcessPoolExecutor(int(opt.get('jobs', 7))) as pool:
            made = dict(zip([p['id'] for p in PLANTS], pool.map(close, PLANTS, [light_sheet] * len(PLANTS), [strips] * len(PLANTS), [work] * len(PLANTS))))
        info, places = write_meshes(made, out)
        (work / 'meshes.json').write_text(json.dumps([info, places]))
    write_index(rows, frames, work, out, opt.get('revision', time.strftime('%m%d-%H%M')))


def write_index(rows, frames, work, out, revision):
    info, places = json.loads((work / 'meshes.json').read_text()) if (work / 'meshes.json').exists() else ({}, {})
    plants = []
    for p in PLANTS:
        far = p.get('far', p['id'])
        span, centre = frames[far]
        kind = grasses.GRASSES.get(p['id']) or species.KINDS[p['id']]
        scale = kind['height'] / (grasses.GRASSES.get(far) or species.KINDS[far])['height']
        plants.append({'id': p['id'], 'name': p['name'], 'kind': p['kind'], 'evergreen': bool(p.get('evergreen')), 'height_m': round(kind['height'], 2), 'crown_m': kind['crown'], 'crown_base_m': kind['base'],
                       'span_m': round(span * scale, 3), 'centre_m': round(centre * scale, 3), 'where': p['where'], 'weight': p['weight'], 'tint': p['tint'],
                       **({'autumn': p['autumn']} if 'autumn' in p else {}),
                       'looks': {look: {'row': rows[p.get('borrows', {}).get(look, far) + '-' + look], 'tinted': look == 'leaf'} for look in p['looks']}, **places.get(p['id'], {})})
    sheet = lambda tail, k: {'cell_px': CELL // k, 'size': [2 * AZIMUTHS * CELL // k, 32 * CELL // k], 'color': f'impostor_color{tail}.webp', 'normal': f'impostor_normal{tail}.webp',
                             'foliage_size': atlas.SIZE // k, 'foliage_color': f'foliage_color{tail}.webp', 'foliage_normal': f'foliage_normal{tail}.webp'}
    kit = {'version': 1, 'revision': revision, **sheet('', 1), 'half': sheet('_half', 2), 'azimuths': AZIMUTHS, 'elevations': list(ELEVATIONS), 'leaf_ref': list(LEAF_REF), 'meshes': info, 'plants': plants}
    text = json.dumps(kit, ensure_ascii=False, separators=(',', ':')).replace('{"id"', '\n{"id"')
    (out / 'kit.json').write_text(text + '\n', encoding='utf-8', newline='\n')
    say('kit', {p.name: p.stat().st_size // 1024 for p in sorted(out.iterdir())}, 'KB')


if __name__ == '__main__':
    main()
