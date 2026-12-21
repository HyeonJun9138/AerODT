"""The vertiport's companion dog (build_dog.py): what its file holds, the conventions the page draws people by, and
a walk whose planted paws stay where they are on the ground. The walk is checked from the file itself: the joints'
rest translations, the clip's keys and the skin's inverse bind matrices, put together as a viewer puts them."""
from __future__ import annotations

import functools
import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'project_support/tools/visual_assets'))
import build_dog as dog  # noqa: E402

FOLDER = ROOT / 'digital_twin/model_library/visual_assets' / dog.CATEGORY / dog.ASSET_ID
COMPONENT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
LEGS = [(leg, side) for leg in ('fore', 'hind') for side in 'lr']


def read_glb(path):
    raw = Path(path).read_bytes()
    size = struct.unpack('<I', raw[12:16])[0]
    return json.loads(raw[20:20 + size]), raw[20 + size + 8:]


def values(doc, blob, index):
    accessor = doc['accessors'][index]
    view = doc['bufferViews'][accessor['bufferView']]
    dtype, width = COMPONENT[accessor['componentType']], WIDTH[accessor['type']]
    start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    data = np.frombuffer(blob, dtype, accessor['count'] * width, start).reshape(accessor['count'], width)
    if accessor.get('normalized'):
        data = data / float(np.iinfo(dtype).max)
    return data


@functools.lru_cache(maxsize=None)
def model():
    return read_glb(FOLDER / 'model.glb')


@functools.lru_cache(maxsize=None)
def body():
    return dog.assemble()


def quaternion_matrix(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def file_joint_matrices(clip):
    """Every key of `clip`: the time and each joint's skinning matrix (world @ inverse bind), from the file alone."""
    doc, blob = model()
    names = [node.get('name') for node in doc['nodes']]
    skin = doc['skins'][0]
    inverse = values(doc, blob, skin['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)   # column-major
    parent = {}
    for i, node in enumerate(doc['nodes']):
        for child in node.get('children', []):
            parent[child] = i
    animation = next(a for a in doc['animations'] if a['name'] == clip)
    times = values(doc, blob, animation['samplers'][0]['input']).ravel()
    rotation, translation = {}, {}
    for channel in animation['channels']:
        sampler = animation['samplers'][channel['sampler']]
        (rotation if channel['target']['path'] == 'rotation' else translation)[channel['target']['node']] = values(doc, blob, sampler['output'])
    out = []
    for k, t in enumerate(times):
        world = {}
        for j in skin['joints']:                                # parents come before their children in the file
            local = np.eye(4)
            local[:3, 3] = translation[j][k] if j in translation else doc['nodes'][j].get('translation', [0, 0, 0])
            if j in rotation:
                local[:3, :3] = quaternion_matrix(rotation[j][k])
            world[j] = world[parent[j]] @ local if parent.get(j) in world else local
        out.append((float(t), {names[j]: world[j] @ inverse[i] for i, j in enumerate(skin['joints'])}))
    return out


# ---- the file in the library -------------------------------------------------------------------------------------

def test_the_dog_is_in_the_library_as_its_record_says():
    record = json.loads((FOLDER / 'asset.json').read_bytes())
    raw = (FOLDER / 'model.glb').read_bytes()
    thumbnail = (FOLDER / 'thumbnail.jpg').read_bytes()
    assert record['model']['bytes'] == len(raw) and record['model']['sha256'] == hashlib.sha256(raw).hexdigest()
    assert record['thumbnail']['bytes'] == len(thumbnail) and record['thumbnail']['sha256'] == hashlib.sha256(thumbnail).hexdigest()
    assert record['asset_id'] == dog.ASSET_ID and record['category'] == 'people/civilian' and record['title'] == 'AeroDT companion dog'
    assert record['source']['version'] == dog.VERSION, 'the library holds what this builder makes now'
    assert record['rights']['label'] == 'project-authored' and record['display']['role'] == 'pet'
    assert record['animation_clips'] == ['walk', 'idle', 'sit']
    assert record['walk']['speed_mps'] == 1.15 and record['walk']['cycle_s'] == pytest.approx(dog.WALK_S, abs=1e-4)
    assert record['walk']['stride_m'] / record['walk']['cycle_s'] == pytest.approx(1.15, rel=1e-3)
    at = values(*model(), model()[0]['meshes'][0]['primitives'][0]['attributes']['POSITION'])
    assert record['display']['native_height'] == pytest.approx(at[:, 1].max(), abs=0.001), 'its height to the tops of its ears'
    assert (FOLDER / 'attribution.txt').read_text(encoding='utf-8').startswith('AeroDT companion dog')
    assert len(raw) < 500_000, 'drawn beside many people: its file stays small'


def test_the_dog_keeps_the_conventions_the_page_draws_people_by():
    doc, blob = model()
    assert len(doc['meshes']) == 1 and len(doc['skins']) == 1 and len(doc['skins'][0]['joints']) == len(dog.JOINT_ORDER)
    figure, shade = doc['meshes'][0]['primitives']
    at = values(doc, blob, figure['attributes']['POSITION'])
    triangles = values(doc, blob, figure['indices']).size // 3
    assert 3000 <= triangles <= 8000
    # metres, +Y up, the paws on the ground
    assert at[:, 1].min() == pytest.approx(0.0, abs=0.001)
    size = dog.measures(body())
    assert size['shoulder_height_m'] == pytest.approx(0.38, abs=0.01)
    assert size['length_m'] == pytest.approx(0.60, abs=0.03), 'nose to rump'
    assert 0.48 < size['head_top_m'] < at[:, 1].max() < 0.60
    # facing +Z: the nose is ahead and the curled tail behind
    names = [node.get('name') for node in doc['nodes']]
    head = doc['nodes'][names.index('head')]['translation']
    assert at[:, 2].max() > 0.33 and at[:, 2].min() < -0.24
    assert dog.BIND['head'][2] > 0.2 and dog.BIND['tail_1'][2] < -0.2 and head[2] > 0
    for leg, side in LEGS:                                   # each paw's toes forward of its heel, on the ground
        toe = dog.toe_point(leg, side)
        assert toe[1] == 0.0 and toe[2] > dog.BIND[f'{leg}_paw_{side}'][2]
    # one texture (the face), and the shade on the ground that belongs to the root
    assert len(doc['images']) == 1 and doc['materials'][figure['material']]['pbrMetallicRoughness']['baseColorTexture']['index'] == 0
    assert doc['materials'][shade['material']]['alphaMode'] == 'BLEND'
    alpha = values(doc, blob, shade['attributes']['COLOR_0'])[:, 3]
    assert alpha[0] == pytest.approx(dog.GROUND_SHADE[2], abs=1e-4) and alpha[-16:].max() == 0
    assert (values(doc, blob, shade['attributes']['JOINTS_0']) == 0).all()


def test_the_lights_are_the_dashboards():
    import build_people
    assert (dog.AMBIENT, dog.SUNLIGHT) == (build_people.AMBIENT, build_people.SUNLIGHT)


def test_every_clip_moves_every_joint_so_no_clip_leaves_a_limb_behind():
    doc, blob = model()
    names = [node.get('name') for node in doc['nodes']]
    moved = {names.index(name) for name in dog.JOINT_ORDER[1:]}
    assert [a['name'] for a in doc['animations']] == ['walk', 'idle', 'sit']
    for animation in doc['animations']:
        turned = {channel['target']['node'] for channel in animation['channels'] if channel['target']['path'] == 'rotation'}
        shifted = [channel['target']['node'] for channel in animation['channels'] if channel['target']['path'] == 'translation']
        assert turned == moved, animation['name']
        assert shifted == [names.index('pelvis')], animation['name']
        times = values(doc, blob, animation['samplers'][0]['input']).ravel()
        assert times[-1] == pytest.approx(dog.CLIPS[animation['name']][1], rel=1e-6)
        assert all(s['interpolation'] == 'LINEAR' for s in animation['samplers'])
        # and each joint really turns through the clip; standing and sitting, the toes are flat on the ground and
        # stay so, and sitting, the hind legs lie folded beside the body
        held = {'walk': set(), 'idle': {f'{leg}_toe_{side}' for leg, side in LEGS},
                'sit': {f'{leg}_toe_{side}' for leg, side in LEGS} | {'hind_lower_l', 'hind_lower_r'}}[animation['name']]
        still = []
        for channel in animation['channels']:
            if channel['target']['path'] == 'rotation':
                keys = values(doc, blob, animation['samplers'][channel['sampler']]['output'])
                if np.ptp(keys, axis=0).max() < 1e-4:
                    still.append(names[channel['target']['node']])
        assert set(still) == held, (animation['name'], still)


# ---- walking -------------------------------------------------------------------------------------------------------

def test_the_walk_is_a_lateral_sequence_walk_at_the_schedules_speed():
    assert dog.STRIDE_M / dog.WALK_S == pytest.approx(dog.WALK_MPS)
    assert dog.DUTY > 0.5, 'a walk: each paw is down more than half the time'
    order = sorted(dog.FOOTFALL, key=dog.FOOTFALL.get)
    assert order == [('hind', 'l'), ('fore', 'l'), ('hind', 'r'), ('fore', 'r')]


@pytest.mark.parametrize('leg, side', LEGS)
def test_a_planted_paw_stays_where_it_is_on_the_ground(leg, side):
    """The page moves the dog forward at 1.15 m/s; through each stance the tips of a paw's toes and the ball of the
    paw, carried by the file's own skeleton and keys, go back under the body at that speed, so on the ground they do
    not move (the heel may rise before the paw lifts; the toes stay flat)."""
    toe = f'{leg}_toe_{side}'
    tip, ball = np.r_[dog.toe_point(leg, side), 1.0], np.r_[dog.BIND[toe], 1.0]
    planted, lifted = [], []
    for t, joints in file_joint_matrices('walk'):
        phase = (t / dog.WALK_S - dog.FOOTFALL[(leg, side)]) % 1.0
        moved = np.array([0.0, 0.0, dog.WALK_MPS * phase * dog.WALK_S])      # how far the dog has gone since this paw came down
        if 0.005 < phase < dog.DUTY - 0.005:
            planted.append(((joints[toe] @ tip)[:3] + moved, (joints[toe] @ ball)[:3] + moved))
        elif 0.3 < (phase - dog.DUTY) / (1 - dog.DUTY) < 0.7:
            lifted.append((joints[toe] @ tip)[:3])
    planted = np.array(planted)
    assert len(planted) >= 0.5 * dog.CLIPS['walk'][2]
    assert np.abs(planted[:, 0, 1]).max() < 0.001, 'the toes on the ground'
    assert np.abs(planted[:, 1, 1] - dog.BIND[toe][1]).max() < 0.001, 'and the ball of the paw'
    for k in range(2):
        assert np.ptp(planted[:, k, 0]) < 0.001 and np.ptp(planted[:, k, 2]) < 0.001, 'and neither slides'
    assert min(p[1] for p in lifted) > 0.012, 'and lifted clear as it swings'


def test_the_paws_meet_the_ground_through_the_walk():
    """The skinned mesh too: through the walk no paw sinks into the ground, and at every moment at least two are on it."""
    made = body()
    paws = {(leg, side): np.array([w.get(f'{leg}_toe_{side}', 0.0) > 0.99 for w in made['weights']]) for leg, side in LEGS}
    for k in range(dog.CLIPS['walk'][2]):
        at = dog.skinned(made['positions'], made['weights'], dog.walk_pose(k / dog.CLIPS['walk'][2]))
        assert at[:, 1].min() > -0.004, k
        down = sum(at[mask][:, 1].min() < 0.003 for mask in paws.values())
        assert down >= 2, k


# ---- standing and sitting ------------------------------------------------------------------------------------------

def test_standing_the_paws_stay_put_while_the_dog_breathes_looks_about_and_wags():
    for t in np.linspace(0, 1, 13):
        world = dog.world_matrices(dog.idle_pose(t))
        for leg, side in LEGS:
            toe = f'{leg}_toe_{side}'
            tip = world[toe][:3, :3] @ (dog.toe_point(leg, side) - dog.BIND[toe]) + world[toe][:3, 3]
            assert np.allclose(tip, dog.toe_point(leg, side), atol=1e-6)
    tail = [dog.world_matrices(dog.idle_pose(t))['tail_3'][:3, 3][0] for t in np.linspace(0, 1 / 12, 9)]
    assert np.ptp(tail) > 0.01, 'the tail wags'


def test_sitting_the_rump_is_on_the_ground_and_the_forelegs_straight():
    made = body()
    pose = dog.sit_pose(0.0)
    at = dog.skinned(made['positions'], made['weights'], pose)
    assert at[:, 1].min() == pytest.approx(0.0, abs=0.005)
    torso = at[made['torso'][0]:sum(made['torso'])]
    assert torso[:, 1].min() < 0.012, 'sitting on its haunches'
    world = dog.world_matrices(pose)
    for side in 'lr':
        shoulder, elbow, carpus = (world[f'fore_{p}_{side}'][:3, 3] for p in ('upper', 'lower', 'paw'))
        assert carpus[1] < 0.07 and abs(carpus[2] - shoulder[2]) < 0.07, 'the forelegs under the shoulders'
        hip, hock = world[f'hind_upper_{side}'][:3, 3], world[f'hind_paw_{side}'][:3, 3]
        assert hip[1] < 0.12 and hock[1] < 0.05, 'the hind legs folded, the hocks down'
    assert world['head'][:3, 3][1] > dog.BIND['head'][1] - 0.04, 'the head up'


# ---- the face ----------------------------------------------------------------------------------------------------

def test_the_face_is_lit_whole_and_not_dark_from_the_eyes_down():
    made = body()
    start, count = made['head']
    local = made['positions'][start:start + count] - dog.BIND['head']
    normal = made['normals'][start:start + count]
    face = (local[:, 2] > 0.03) & (local[:, 1] > -0.02)
    assert face.sum() > 60
    assert normal[face][:, 1].min() > -0.15, 'nothing above the mouth is lit as if it faced the ground'
    for sun in ([0.0, 0.7, 0.7], [0.6, 0.6, 0.5], [-0.6, 0.6, 0.5]):
        sun = np.array(sun) / np.linalg.norm(sun)
        lit = dog.AMBIENT + dog.SUNLIGHT * np.clip(normal[face] @ sun, 0, 1)
        assert lit[local[face][:, 1] < 0.0].mean() > 0.75 * lit[local[face][:, 1] > 0.02].mean(), sun


def test_eyes_have_a_light_in_them_and_the_nose_is_dark():
    from PIL import Image
    import io
    picture = np.asarray(Image.open(io.BytesIO(dog.face_texture())).convert('RGB'), float) / 255
    h, w = picture.shape[:2]

    def texel(s, phi):
        u, v = dog.head_uv(s, phi)
        return picture[int(v * h), int(u * w) % w]
    grid_s = np.linspace(0, len(dog.HEAD_KEYS) - 1, 400)
    grid_phi = np.linspace(-math.pi, math.pi, 400)
    S, P = np.meshgrid(grid_s, grid_phi, indexing='ij')
    points = dog.head_point(S, P)
    for side in 'lr':
        centre, look, across, up = dog.eye_place(side)
        near = np.linalg.norm(points - centre, axis=-1) < 0.009
        colours = np.array([texel(s, p) for s, p in zip(S[near], P[near])])
        assert (colours.max(axis=1) < 0.25).mean() > 0.3, 'a dark eye'
        assert colours.min(axis=1).max() > 0.85, 'with a light in it'
    tip = np.array([texel(s, p) for s, p in zip(S[points[..., 2] > 0.112], P[points[..., 2] > 0.112])])
    assert np.median(tip.max(axis=1)) < 0.25, 'the nose is dark'


# ---- the same bytes again --------------------------------------------------------------------------------------------

def test_a_rebuild_makes_the_same_bytes(tmp_path):
    dog.build(library=tmp_path)
    made = tmp_path / dog.CATEGORY / dog.ASSET_ID
    for name in ('model.glb', 'asset.json', 'thumbnail.jpg', 'attribution.txt'):
        assert (made / name).read_bytes() == (FOLDER / name).read_bytes(), name
