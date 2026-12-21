"""The people of the vertiport (build_people.py): what a figure's file holds, how it stands and walks, and the
things that make a made figure frightening, each of which is kept out on purpose (2026-11-23: the first cast was
"too scary" - faces dark from the nose down, brows sloping to the nose, open hands turned to the front, feet that
touched nothing)."""
from __future__ import annotations

import functools
import hashlib
import io
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import build_people as people  # noqa: E402

LIBRARY = ROOT / 'digital_twin/model_library/visual_assets'
FOLDER = LIBRARY / people.CATEGORY
COMPONENT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
CAST = sorted(people.CAST)


def read_glb(path):
    raw = Path(path).read_bytes()
    size = struct.unpack('<I', raw[12:16])[0]
    return json.loads(raw[20:20 + size]), raw[20 + size + 8:]


def values(doc, blob, index):
    accessor = doc['accessors'][index]
    view = doc['bufferViews'][accessor['bufferView']]
    dtype, width = COMPONENT[accessor['componentType']], WIDTH[accessor['type']]
    start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    return np.frombuffer(blob, dtype, accessor['count'] * width, start).reshape(accessor['count'], width)


@functools.lru_cache(maxsize=None)
def body(asset_id):
    return people.assemble(people.CAST[asset_id])


def joints_at(asset_id, pose):
    made = body(asset_id)
    return {name: matrix[:3, 3] for name, matrix in people.world_matrices(made['joints'], pose, made['scale']).items()}


def bend(a, b, c):
    """Degrees by which the limb a-b-c is bent at b (0 is straight)."""
    u, v = b - a, c - b
    return math.degrees(math.acos(max(-1.0, min(1.0, float(u @ v) / (np.linalg.norm(u) * np.linalg.norm(v))))))


# ---- the files in the library ---------------------------------------------------------------------------------

@pytest.mark.parametrize('asset_id', CAST)
def test_every_figure_is_in_the_library_as_its_record_says(asset_id):
    folder = FOLDER / asset_id
    record = json.loads((folder / 'asset.json').read_bytes())
    raw = (folder / 'model.glb').read_bytes()
    assert record['model']['bytes'] == len(raw) and record['model']['sha256'] == hashlib.sha256(raw).hexdigest()
    assert record['source']['version'] == people.VERSION, 'the library holds what this builder makes now'
    assert record['display']['native_height'] == pytest.approx(people.CAST[asset_id]['height'])
    assert record['display']['role'] in people.ROLES and asset_id in people.ROLES[record['display']['role']]
    assert record['rights']['label'] == 'project-authored'
    catalog = json.loads((LIBRARY / 'catalog.json').read_bytes())
    assert {'asset_id': asset_id, 'metadata': f'{people.CATEGORY}/{asset_id}/asset.json'} in catalog['assets']
    assert len(raw) < 760_000, 'a figure is drawn many times over: its file stays small'


@pytest.mark.parametrize('asset_id', CAST)
def test_a_figure_keeps_the_conventions_the_page_draws_people_by(asset_id):
    spec = people.CAST[asset_id]
    doc, blob = read_glb(FOLDER / asset_id / 'model.glb')
    assert len(doc['meshes']) == 1 and len(doc['skins']) == 1 and len(doc['skins'][0]['joints']) == len(people.JOINT_ORDER) == 20
    figure, shade = doc['meshes'][0]['primitives']
    at = values(doc, blob, figure['attributes']['POSITION'])
    # +Y up with the feet on the ground, at the figure's own stature (hair and a cap stand a little over it)
    assert -0.002 <= at[:, 1].min() <= 0.03
    assert spec['height'] * 0.985 <= at[:, 1].max() <= spec['height'] * 1.06
    # facing +Z: the toes are ahead of the heels, the nose ahead of the back of the head
    names = [node.get('name') for node in doc['nodes']]
    assert doc['nodes'][names.index('toe_l')]['translation'][2] > 0.05
    head = at[at[:, 1] > spec['height'] * 0.9]
    assert head[:, 2].max() > 0.105 * spec['height'] / people.REFERENCE_M, 'the nose is at the front'
    clips = [animation['name'] for animation in doc['animations']]
    assert clips == ['walk', 'idle', 'sit'] + (['signal'] if 'signal' in spec.get('clips', ()) else [])
    triangles = values(doc, blob, figure['indices']).size // 3
    assert 11000 < triangles < 17000
    assert triangles + values(doc, blob, shade['indices']).size//3 < 17000
    image = doc['images'][doc['textures'][0]['source']]
    view = doc['bufferViews'][image['bufferView']]
    picture = Image.open(io.BytesIO(blob[view['byteOffset']:view['byteOffset'] + view['byteLength']]))
    assert picture.size == people.TEXTURE == (1024, 1024)
    # the shade a body leaves on the ground: a dark disc that fades to nothing, belonging to the figure's root
    assert doc['materials'][shade['material']]['alphaMode'] == 'BLEND'
    assert doc['materials'][shade['material']]['pbrMetallicRoughness']['baseColorFactor'] == [0.0, 0.0, 0.0, 1.0]
    ground = values(doc, blob, shade['attributes']['POSITION'])
    alpha = values(doc, blob, shade['attributes']['COLOR_0'])[:, 3] / 65535
    radius, depth, lift = people.GROUND_SHADE
    small = min(1.0, spec['height'] / people.REFERENCE_M)          # a child's shade is a child's size
    assert np.allclose(ground[:, 1], lift) and 0.25 * small < np.abs(ground[:, 0]).max() < 0.40
    assert alpha[0] == pytest.approx(depth, abs=1e-4) and alpha[-14:].max() == 0, 'darkest under the body, gone at its rim'
    assert (values(doc, blob, shade['attributes']['JOINTS_0']) == 0).all()
    assert np.allclose(values(doc, blob, shade['attributes']['WEIGHTS_0'])[:, 0], 1.0)


@pytest.mark.parametrize('asset_id', ['aerodt_person_03', 'aerodt_ground_crew_01'])
def test_every_clip_moves_every_joint_so_no_clip_leaves_a_limb_behind(asset_id):
    doc, _ = read_glb(FOLDER / asset_id / 'model.glb')
    names = [node.get('name') for node in doc['nodes']]
    moved = {names.index(name) for name in people.JOINT_ORDER[1:]}
    for animation in doc['animations']:
        turned = {channel['target']['node'] for channel in animation['channels'] if channel['target']['path'] == 'rotation'}
        shifted = [channel['target']['node'] for channel in animation['channels'] if channel['target']['path'] == 'translation']
        assert turned == moved, animation['name']
        assert shifted == [names.index('pelvis')], animation['name']


# ---- walking and standing ----------------------------------------------------------------------------------------

def test_children_are_drawn_as_children_not_as_small_adults():
    """2026-11-23 (user: "사람중에 애기들도"): a child's head is a larger part of its stature than an adult's, it has
    no bust, and its walk is quicker steps of its own legs."""
    children = people.ROLES['child']
    assert len(children) == 3 and all(people.CAST[c]['age'] < 13 and people.CAST[c]['height'] < 1.3 for c in children)
    adult = people.head_form(people.CAST['aerodt_person_01'])[0][1] * 2 * people.CAST['aerodt_person_01']['height'] / people.REFERENCE_M
    for child in children:
        spec = people.CAST[child]
        record = json.loads((FOLDER / child / 'asset.json').read_text(encoding='utf-8'))
        head = people.head_form(spec)[0][1] * 2 * spec['height'] / people.REFERENCE_M
        assert head / spec['height'] > 1.12 * adult / people.CAST['aerodt_person_01']['height'], 'a bigger head for the body'
        assert head > 0.8 * adult, 'nearly an adult head in size'
        assert record['walk']['cycle_s'] < 0.75 * json.loads(
            (FOLDER / 'aerodt_person_01' / 'asset.json').read_text(encoding='utf-8'))['walk']['cycle_s']


def test_a_foot_on_the_ground_stays_where_it_is_on_the_ground():
    """The body is drawn moving at the schedule's speed; a planted foot must go back under it at that speed."""
    assert people.STRIDE_M / people.WALK_S == pytest.approx(people.WALK_MPS)
    step = 0.01
    planted = [people.foot_track(phase)[0] for phase in np.arange(0.0, people.STANCE, step)]
    speed = -np.diff(planted) / (step * people.WALK_S)
    assert np.allclose(speed, people.WALK_MPS, rtol=1e-6)
    assert all(people.foot_track(phase)[1] == pytest.approx(people.ANKLE_Y) for phase in np.arange(0.11, 0.36, 0.05)), 'flat on the ground'
    assert max(people.foot_track(phase)[1] for phase in np.arange(people.STANCE, 1.0, 0.02)) > people.ANKLE_Y + 0.06, 'and lifted to swing'


@pytest.mark.parametrize('asset_id', CAST)
def test_people_stand_as_people_stand_each_in_their_own_way(asset_id):
    spec = people.CAST[asset_id]
    stand = spec.get('stand', {})
    kind, lean = stand.get('stand', 'relaxed'), stand.get('lean', 1)
    assert kind in people.STANDS and lean in (1, -1)
    at = joints_at(asset_id, people.clip_pose(spec, 'idle')(0.0))
    scale = body(asset_id)['scale']
    held, free = ('l', 'r') if lean == 1 else ('r', 'l')
    # the weight is on one leg: the hips are over it, that knee is straight and the other is easy
    assert at['pelvis'][0] * lean > 0.015 * scale
    assert bend(at[f'hip_{held}'], at[f'knee_{held}'], at[f'ankle_{held}']) < 8
    assert 8 < bend(at[f'hip_{free}'], at[f'knee_{free}'], at[f'ankle_{free}']) < 35
    assert at[f'ankle_{free}'][2] > at[f'ankle_{held}'][2] + 0.03 * scale, 'the easy foot is a little ahead'
    for side in 'lr':                                         # both feet are on the ground, toes turned a little out
        assert at[f'ankle_{side}'][1] == pytest.approx(people.ANKLE_Y * scale, abs=0.004)
        toe = at[f'toe_{side}'] - at[f'ankle_{side}']
        assert toe[2] > 0 and toe[0] * (1 if side == 'l' else -1) > 0.005
    middle, front = 0.10 * scale, 0.07 * scale
    if kind == 'clasped':
        assert all(abs(at[f'wrist_{side}'][0]) < middle and at[f'wrist_{side}'][2] > front for side in 'lr'), 'hands together in front'
        assert all(0.85 * scale < at[f'wrist_{side}'][1] < 1.08 * scale for side in 'lr')
    elif kind == 'behind':
        assert all(abs(at[f'wrist_{side}'][0]) < middle and at[f'wrist_{side}'][2] < -front for side in 'lr'), 'hands together behind'
    elif kind == 'phone':
        assert 'phone' in spec['extras']
        assert at['wrist_r'][1] > at['elbow_r'][1] + 0.12 * scale and at['wrist_r'][2] > 0.2 * scale, 'held up in front'
        made = body(asset_id)
        looks = people.world_matrices(made['joints'], people.clip_pose(spec, 'idle')(0.0), made['scale'])['head'][:3, :3] @ [0, 0, 1.0]
        assert looks[1] < -0.3, 'and looked down at'
    else:
        assert all(at[f'wrist_{side}'][1] < at[f'elbow_{side}'][1] for side in 'lr'), 'arms hanging'


def test_hands_hang_with_the_palm_to_the_thigh_not_open_to_the_front():
    made = body('aerodt_person_01')
    hand = np.array([w.get('wrist_l', 0.0) == 1.0 for w in made['weights']])
    at = made['positions'][hand]
    wrist = np.array(made['joints']['wrist_l'][1]) * made['scale']
    at = at[at[:, 1] < wrist[1] - 0.02]
    assert np.ptp(at[:, 2]) > 1.7 * np.ptp(at[:, 0]), 'seen from the front a hanging hand is its edge'
    assert 0.14 < wrist[1] - at[:, 1].min() < 0.20, 'and it is the length of a hand'


def test_a_seated_figure_sits_on_the_seat_with_its_hands_on_its_thighs():
    at = joints_at('aerodt_person_07', people.sit_pose(0.0))
    scale = body('aerodt_person_07')['scale']
    for side in 'lr':
        assert at[f'hip_{side}'][1] == pytest.approx((people.SEAT_M + 0.085) * scale, abs=0.01)
        assert abs(at[f'knee_{side}'][1] - at[f'hip_{side}'][1]) < 0.08, 'thighs along the seat'
        assert at[f'ankle_{side}'][1] == pytest.approx(people.ANKLE_Y * scale, abs=0.01)
        assert abs(at[f'wrist_{side}'][1] - (at[f'knee_{side}'][1] + 0.07)) < 0.09 and at[f'wrist_{side}'][2] > at[f'hip_{side}'][2] + 0.15


# ---- a face ------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize('asset_id', ['aerodt_person_01', 'aerodt_person_04', 'aerodt_person_05'])
def test_a_face_is_lit_whole_and_not_dark_from_the_nose_down(asset_id):
    made, spec = body(asset_id), people.CAST[asset_id]
    half, centre = people.head_form(spec)
    start, count = made['skull']
    at = made['positions'][start:start + count] / made['scale'] - centre
    normal, colour = made['normals'][start:start + count], made['colours'][start:start + count]
    face = (at[:, 2] > half[2] * 0.6) & (at[:, 1] > -half[1] * 0.92) & (at[:, 1] < half[1] * 0.55)
    assert face.sum() > 120
    to_the_mouth = face & (at[:, 1] > -half[1] * 0.68)
    assert normal[to_the_mouth][:, 1].min() > -0.08, 'from the brow to the mouth no part of a face is lit as if it faced the ground'
    for sun in ([0.0, 0.7, 0.7], [0.6, 0.6, 0.5], [-0.6, 0.6, 0.5]):   # the sun ahead, and to either side
        sun = np.array(sun) / np.linalg.norm(sun)
        lit = (people.AMBIENT + people.SUNLIGHT * np.clip(normal[face] @ sun, 0, 1)) * colour[face].mean(axis=1)
        below, above = lit[at[face][:, 1] < -half[1] * 0.35], lit[at[face][:, 1] > 0]
        assert below.mean() > 0.72 * above.mean(), sun
    assert colour[face].min() > 1 - people.FACE_FOLDS - 1e-6, 'the shade of its own folds is kept slight on a face'


@pytest.mark.parametrize('asset_id', ['aerodt_person_01', 'aerodt_person_02', 'aerodt_person_05', 'aerodt_staff_01', 'aerodt_pilot_01'])
def test_nothing_in_a_face_is_darker_than_it_has_to_be(asset_id):
    """Shade under a brow, beside a nose or round a mouth is what turns a face at a distance into a mask. Only the
    eyes, their lashes and the brows are dark; below the nose only the line of the mouth is."""
    spec = people.CAST[asset_id]
    picture = np.asarray(Image.open(io.BytesIO(people.face_texture(spec))).convert('RGB'), float)
    half, _ = people.head_form(spec)
    skin = np.array([int(spec['colours']['skin'][i:i + 2], 16) for i in (1, 3, 5)], float)
    light = lambda rgb: rgb @ [0.2126, 0.7152, 0.0722]

    def sample(x, y):
        theta, lat = people.face_point(spec, [float(v) for v in half], x, y)
        u = (theta / (2 * math.pi) + 0.5) * people.FACE_W
        v = (people.TEXTURE[1] / 2) * (1 - (0.02 + 0.96 * (lat / math.pi + 0.5)))
        return light(picture[int(v), int(u)])
    whole = np.array([sample(x, y) for x in range(-52, 53, 2) for y in range(-100, 56, 2)])
    lower = np.array([sample(x, y) for x in range(-52, 53, 2) for y in range(-100, -52, 2)])
    assert (whole < 0.55 * light(skin)).mean() < 0.07
    assert (lower < 0.55 * light(skin)).mean() < 0.025
    assert np.median(whole) > 0.93 * light(skin), 'a face is the colour of its skin'
    # the corners of the mouth are higher than its middle: found as the darkest place down each of three columns
    reach = 23.0 if spec['sex'] == 'f' else 25.0

    def mouth(x):
        heights = np.arange(-80.0, -62.0, 0.25)
        return heights[int(np.argmin([sample(x, y) for y in heights]))]
    assert mouth(-reach * 0.8) > mouth(0.0) + 0.5 and mouth(reach * 0.8) > mouth(0.0) + 0.5
    # a brow is level or rising from where it starts by the nose: never sloping down to it
    def brow(x):
        heights = np.arange(14.0, 30.0, 0.25)
        return heights[int(np.argmin([sample(x, y) for y in heights]))]
    for side in (-1, 1):
        assert brow(side * 30.0) >= brow(side * 16.0) - 0.5


def test_hair_worn_short_clears_the_ear_and_is_level_across_the_forehead():
    for style in ('crop', 'short', 'bun'):
        low, high, _ = people.HAIR[style]
        assert people.hairline(style, 0.0) == pytest.approx(high)
        assert people.hairline(style, math.radians(30)) == pytest.approx(high), 'level across the forehead'
        assert people.hairline(style, math.radians(92)) == pytest.approx(people.EAR_TOP, abs=0.01), 'over the ear'
        assert people.hairline(style, math.pi) == pytest.approx(low), 'down at the nape'
    for style in ('bob', 'long'):
        assert people.hairline(style, math.radians(90)) < 0, 'worn long it falls past the ear'


# ---- a head and a body of real form (2026-11-23, second request: "not like a person: the hair, the shape of the
# face, the contours") ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize('asset_id', ['aerodt_person_01', 'aerodt_person_04', 'aerodt_person_05'])
def test_seen_from_the_side_a_face_has_a_nose_lips_and_a_chin(asset_id):
    """Down the middle of the face: the nose stands well ahead of the lips, and the chin is not far behind them
    (a face is nearly upright from brow to chin; an egg's lower half falls away)."""
    spec = people.CAST[asset_id]
    half, _ = people.head_form(spec)
    ahead = lambda y: people.skull(spec, half, *people.face_point(spec, half, 0.0, y)[::-1])[2] * 1000
    nose, lips, chin = ahead(-41), max(ahead(-63), ahead(-77)), ahead(-100)
    assert nose > lips + 15
    assert chin > lips - 22
    assert ahead(-112) < chin - 10, 'and under the jaw the head goes back to the neck'


@pytest.mark.parametrize('asset_id', ['aerodt_person_01', 'aerodt_person_07', 'aerodt_staff_01'])
def test_ears_stand_out_where_the_hair_is_short_or_tied_back(asset_id):
    made, spec = body(asset_id), people.CAST[asset_id]
    half, centre = people.head_form(spec)
    at = made['positions'] / made['scale'] - centre
    level = (at[:, 1] > -0.045) & (at[:, 1] < 0.02) & (np.abs(at[:, 2]) < 0.05)
    assert np.abs(at[level][:, 0]).max() > half[0] + 0.004


@pytest.mark.parametrize('asset_id', ['aerodt_person_02', 'aerodt_person_05'])
def test_hair_lies_in_strands_that_average_to_its_own_colour(asset_id):
    spec = people.CAST[asset_id]
    picture = np.asarray(Image.open(io.BytesIO(people.face_texture(spec))).convert('L'), float) / 255
    u0, v0, u1, v1 = people.HAIR_UV
    w, h = people.TEXTURE
    strands = picture[int(v0 * h) + 2:int(v1 * h) - 2, int(u0 * w) + 2:int(u1 * w) - 2]
    linear = np.where(strands <= 0.04045, strands / 12.92, ((strands + 0.055) / 1.055) ** 2.4)
    assert linear.mean() == pytest.approx(people.HAIR_MEAN, rel=0.06)
    assert np.abs(np.diff(linear, axis=1)).mean() > 0.04, 'fine strands across'
    assert np.abs(np.diff(linear, axis=1)).mean() > 3 * np.abs(np.diff(linear, axis=0)).mean(), 'that run down the hair'
    made = body(asset_id)
    uv = made['uv']
    on_hair = (uv[:, 0] >= u0 - 1e-6) & (uv[:, 1] <= v1 + 1e-6)
    assert on_hair.sum() > 1500
    assert np.allclose(made['colours'][on_hair].max(axis=0), np.clip(people.srgb(spec['colours']['hair']) / people.HAIR_MEAN, 0, 1), rtol=0.1, atol=0.01)


def test_a_hand_has_fingers_apart():
    """Across the hand, near the ends of the fingers, there are four of them with skin-free gaps between."""
    made = body('aerodt_person_07')
    hand = np.array([w.get('wrist_l', 0.0) == 1.0 for w in made['weights']])
    wrist = np.array(made['joints']['wrist_l'][1]) * made['scale']
    at = made['positions'][hand]
    tips = at[(at[:, 1] < wrist[1] - 0.115) & (at[:, 1] > wrist[1] - 0.14)]
    z = np.sort(tips[:, 2])
    assert (np.diff(z) > 0.0025).sum() >= 3

@pytest.mark.parametrize('asset_id',CAST)
def test_wire_cast_preserves_texture_and_uses_only_weighted_joints(asset_id):
    doc, blob=read_glb(FOLDER/asset_id/'model.glb')
    mesh=next(i for i,n in enumerate(doc['nodes']) if 'skin' in n)
    assert mesh in doc['scenes'][doc['scene']]['nodes']
    a=doc['meshes'][0]['primitives'][0]['attributes']
    uv=doc['accessors'][a['TEXCOORD_0']]
    assert uv['componentType']==5123 and uv['normalized']
    assert np.max(np.abs(values(doc,blob,a['TEXCOORD_0'])/65535-body(asset_id)['uv'])) < 1/65535
    weights=values(doc,blob,a['WEIGHTS_0'])
    assert np.all(weights.sum(axis=1)==255)
    assert not np.any(values(doc,blob,a['JOINTS_0'])[weights==0])


@pytest.mark.parametrize("asset_id",["aerodt_person_01","aerodt_person_02","aerodt_pilot_01","aerodt_ground_crew_01"])
def test_collar_turns_off_the_body_and_the_heel_has_an_outsole(asset_id):
    b=body(asset_id)
    p=b['positions']/b['scale']
    w=b['weights']
    # Raised tailored surfaces are separate from the torso atlas, and skin
    # with the chest. Outsoles are stitched around both toes and heels.
    cloth=np.isclose(b['uv'],people.WHITE_UV,rtol=0,atol=1e-6).all(axis=1)
    collar=cloth & (p[:,1]>1.32) & (p[:,1]<1.483) & (p[:,2]>.08) & (np.abs(p[:,0])<.13)
    assert sum(w[k].get("chest",0)>.9 for k in np.flatnonzero(collar)) >= 12
    assert np.count_nonzero((p[:,1]<.021) & (p[:,2]<-.016))>=22
    for side in ('l','r'):
        ankle=np.array([v.get('ankle_'+side,0)>0 for v in w])
        assert np.any(ankle & (p[:,1]>.111) & (p[:,1]<.13)), "sock inside the hem, even on the steps"


def test_closed_sleeve_caps_have_outward_facing_triangles():
    x, y, z = np.eye(3)
    s = people.Surface()
    s.loft([dict(centre=y*h, u=x, w=z, a=.02, b=.03, colour=np.ones(3), weights={'chest':1.})
            for h in (0, .18)])
    tri = np.array(s.position)[s.faces]
    n = np.cross(tri[:,1]-tri[:,0], tri[:,2]-tri[:,0])
    assert ((n*(tri.mean(axis=1)-.09*y)).sum(axis=1) > 0).all()


@pytest.mark.parametrize('asset_id', CAST)
def test_no_undrawn_hair_vertices_or_collapsed_triangles_are_uploaded(asset_id):
    doc, blob = read_glb(FOLDER / asset_id / 'model.glb')
    fig = doc['meshes'][0]['primitives'][0]
    p = values(doc, blob, fig['attributes']['POSITION'])
    normal = values(doc, blob, fig['attributes']['NORMAL'])
    tri = values(doc, blob, fig['indices']).reshape(-1, 3)
    assert len(np.unique(tri)) == len(p)
    area = np.linalg.norm(np.cross(p[tri[:,1]]-p[tri[:,0]], p[tri[:,2]]-p[tri[:,0]]), axis=1)
    assert area.min() > 1.e-11
    assert np.allclose(np.linalg.norm(normal,axis=1),1.,atol=1.e-4)


def test_a_relaxed_finger_turns_inward_and_rounds_over_the_last_joint():
    b = body('aerodt_person_01')
    for side,sgn in (('l',1), ('r',-1)):
        elbow, wrist = [np.array(b['joints'][k+'_'+side][1]) for k in ('elbow','wrist')]
        long = (wrist-elbow) / people.FOREARM
        outward = np.cross([0.,0.,1.], long)*sgn
        outward /= np.linalg.norm(outward)
        width = np.cross(long, outward)*sgn
        hand = b['positions'][[w.get('wrist_'+side,0)>.95 for w in b['weights']]] / b['scale'] - wrist
        index = hand[(hand@long>.105) & (hand@width>.019) & (hand@width<.039)]
        distal = index[index@long>(index@long).max()-.012]
        proximal = index[index@long<.123]
        assert len(index) >= 40 and len(distal) >= 13
        assert (distal@outward).mean() < (proximal@outward).mean() - .008
        assert (hand@width).max() > .056


def test_hair_clears_the_neck_in_the_forward_view():
    for k in ('aerodt_person_02', 'aerodt_person_04'):
        b = body(k)
        u,v = b["uv"].T
        p = b['positions']/b['scale']
        hair = (u>=people.HAIR_UV[0]-1.e-6)&(v<=people.HAIR_UV[3]+1.e-6)
        front = (p[:,1]>1.477) & (p[:,1]<1.57) & (np.abs(p[:,0])<.047)
        assert p[hair & front,2].max() < -.025
        assert np.count_nonzero(hair & (p[:,1]>1.494) & (p[:,1]<1.60))>44


def test_officer_pilot_and_passenger_have_distinct_bone_structure_without_clothing():
    ids = ['aerodt_person_01','aerodt_pilot_01','aerodt_officer_01','aerodt_person_07']
    widths, protrusions = [], []
    for key in ids:
        who = people.CAST[key]
        half,_ = people.head_form(who)
        jaw = people.skull(who,half,np.arcsin(-.077/half[1]),np.deg2rad(68.))
        widths.append(float(jaw[0]/half[0]))
        tip = people.skull(who,half,np.arcsin(-.041/half[1]),0.)
        protrusions.append(float(tip[2]/half[2]))
    assert np.ptp(widths) > .07
    assert np.ptp(protrusions) > .03


@pytest.mark.parametrize('key', ['aerodt_pilot_01','aerodt_ground_crew_01'])
def test_headset_cushions_band_and_rim_travel_with_the_head(key):
    actor = body(key)
    half, mid = people.head_form(people.CAST[key])
    p = actor['positions']/actor['scale']-mid
    for side in (-1,1):
        ear = (p[:,0]*side > half[0]+.016) & (np.abs(p[:,1])<.038) & (np.abs(p[:,2])<.04)
        assert ear.sum() >= 42
        assert np.ptp(actor['colours'][ear].mean(axis=1)) > .043
        assert all(actor['weights'][i].get('head',0)==1 for i in np.flatnonzero(ear))


def test_cloth_folds_change_the_jacket_front_without_an_extra_material():
    pic = np.array(Image.open(io.BytesIO(people.face_texture(people.CAST['aerodt_person_01']))))
    x = int((.5+44/360)*people.TEXTURE[0])
    y = lambda h: int((1.5-h)/.72*512)+512
    # Between the shoulder and waist, away from placket and side seams.
    strip = pic[y(1.27):y(1.046),x,:3].mean(axis=1)
    assert np.ptp(strip) >= 6 and len(np.unique(strip)) >= 8


@pytest.mark.parametrize("asset_id", CAST)
def test_projected_material_is_registered_to_the_skull_before_skinning(asset_id):
    spec = people.CAST[asset_id]
    atlas, rows = people.cast_reference()
    assert atlas.shape == (1254, 1254, 3) and not atlas.flags.writeable
    assert len(set(s['portrait_id'] for s in people.CAST.values())) == len(CAST) == len(rows)
    key = spec['portrait_id']
    x1, y1, x2, y2, nx, ny, mx, my, _, _ = rows[key]
    eyes = spec['portrait'].eyes
    x = np.array([-eyes, eyes, 0., 0.])
    y = np.array([0., 0., -46., -70.5])
    u, v = people.portrait_pixels(spec, rows[key], x, y)
    assert np.allclose(u, [x1, x2, nx, mx], atol=.2)
    assert np.allclose(v, [y1, y2, ny, my], atol=.2)
    # Only sample the matching actor, even near the silhouette.
    x, y = np.meshgrid(np.arange(-72,73), np.arange(-106,55))
    u, v = people.portrait_pixels(spec, rows[key], x, y)
    assert np.max(np.abs(u - mx)) < 145
    assert np.max(np.abs(v - my)) < 191
    assert np.min(np.diff(u, axis=1)) > 0 and np.max(np.diff(v, axis=0)) < 0


def test_the_source_and_landmarks_are_reproducible_and_stay_out_of_the_browser():
    folder = ROOT / 'project_support/tools/visual_assets/cast_reference'
    config = json.loads((folder / 'projection.json').read_text('utf8'))
    assert hashlib.sha256((folder / config['source']).read_bytes()).hexdigest() == config['sha256']
    assert 'image_gen' in config['generator'] and config['prompt']
    for asset in CAST:
        doc, _ = read_glb(FOLDER / asset / 'model.glb')
        assert len(doc['images']) == 1 and 'uri' not in doc['images'][0]
        assert len(doc['materials']) == 2


@pytest.mark.parametrize("asset_id", CAST)
def test_forehead_and_jaw_do_not_carry_strands_from_the_reference(asset_id):
    spec = people.CAST[asset_id]
    half, _ = people.head_form(spec)
    # Material, before the actor's own three-dimensional hair is added.
    # A copied lock here looks like a second eyebrow, or a hole in the jaw.
    x = np.arange(-52., 52.5, 2.)
    y = np.r_[np.arange(-84., -54., 2.), np.arange(34., 49., 2.)]
    theta, latitude = np.meshgrid(np.arcsin(x / (half[0] * 1000)), np.arcsin(y / (half[1] * 1000)))
    neutral = np.array(list(bytes.fromhex(spec["colours"]["skin"][1:])))
    face = people.portrait_material(spec, half, theta, latitude, np.broadcast_to(neutral, (*theta.shape, 3)))
    luma = (face @ [.2126, .7152, .0722]) / (neutral @ [.2126, .7152, .0722])
    assert luma[15:].min() > .66
    assert luma[:15, np.abs(x) > 43].min() > .60


def test_short_hair_closes_behind_the_ear_without_a_bare_scallop():
    for style in people.SHORT_STYLES:
        assert people.hairline(style, math.radians(92)) >= .12
        assert people.hairline(style, math.radians(122)) < -.18
        assert people.hairline(style, math.radians(75)) < .08


@pytest.mark.parametrize("style", ["long", "bob"])
def test_long_hair_frames_the_face_without_covering_the_eyebrow_ends(style):
    assert people.hairline(style, math.radians(44.)) > .36
    assert people.hairline(style, math.radians(85.)) < -.12
