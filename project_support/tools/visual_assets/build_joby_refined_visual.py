"""Apply an N542AJ-inspired exterior finish to Joby's rigged cabin model."""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from build_detailed_cabins import texture
from build_ground_doors import split, triangles
from fit_cabin_floor import drawn
from kp2a_detail_geometry import MeshBatch
from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb


AIRCRAFT = (Path(__file__).resolve().parents[3]
            / 'digital_twin/model_library/visual_assets/aircraft/civilian/joby_s4')
BODY_X = (-2.05, 1.45)
BODY_Y = (.26, 1.66)
PROPELLER_RADIUS = .101  # In rotor-node coordinates, including a little texture padding.
CLEARCOAT = 'KHR_materials_clearcoat'
SPECULAR = 'KHR_materials_specular'
GLAZING = '03_-_Default'


def material(name, *, color=(1, 1, 1, 1), roughness, metal=0, image=None,
             clearcoat=0, specular=None, alpha='OPAQUE', two_sided=True):
    definition = {
        'name': name,
        'pbrMetallicRoughness': {
            'baseColorFactor': list(color), 'roughnessFactor': roughness, 'metallicFactor': metal,
        },
        'doubleSided': two_sided,
    }
    if image is not None:
        definition['pbrMetallicRoughness']['baseColorTexture'] = {'index': image}
    if clearcoat:
        definition.setdefault('extensions', {})[CLEARCOAT] = {
            'clearcoatFactor': clearcoat, 'clearcoatRoughnessFactor': .22,
        }
    if specular is not None:
        definition.setdefault('extensions', {})[SPECULAR] = {'specularFactor': specular}
    if alpha != 'OPAQUE':
        definition['alphaMode'] = alpha
    if alpha == 'MASK':
        definition['alphaCutoff'] = .43
    return definition


def add_material(doc, name, **finish):
    index = len(doc['materials'])
    doc['materials'].append(material(name, **finish))
    return index


def body_paint(rng):
    x = np.linspace(*BODY_X, 1024)
    y = np.linspace(*reversed(BODY_Y), 448)[:, None]
    # The lower paint line rises on the tail boom and curves below the forward cabin.
    split_y = np.interp(x, [-2.05, -1.18, -.78, -.43, -.20, .16, .46, .83, 1.45],
                        [.64, .64, .575, .516, .457, .417, .391, .375, .378])
    distance = y - split_y
    white = np.clip(distance / .009 + .5, 0, 1)[..., None]
    graphite = np.array([48, 54, 60])
    pearl = np.array([233, 236, 236])
    paint = graphite + white * (pearl - graphite)
    grain = rng.normal(0, 1.15, size=distance.shape)
    return paint + grain[..., None]


def blade_finish(rng):
    row, col = np.mgrid[:512, :512] - 255.5
    radius = np.hypot(row, col) / 256 * PROPELLER_RADIUS
    # Soft composite weave under satin resin and a light inspection band near each tip.
    weave = 2.0 * np.sin((col + row) * np.pi / 3) * np.sin((col - row) * np.pi / 3)
    tip = np.clip((radius - .084) / .016, 0, 1)
    base = np.array([36, 40, 44]) + (tip * 21 + weave + rng.normal(0, .85, row.shape))[..., None]
    band = np.clip((radius - .0898) / .0008, 0, 1) * np.clip((.0948 - radius) / .0008, 0, 1)
    return base * (1 - band[..., None]) + np.array([169, 175, 175]) * band[..., None]


def pod_finish(*, spinner=False):
    height = np.linspace(1, 0, 256)
    if spinner:
        stops = [0, .10, .105, .18, .186, .31, 1]
        colors = [[36, 41, 47], [52, 59, 66], [133, 143, 150], [143, 152, 157],
                  [73, 81, 88], [60, 69, 76], [113, 121, 125]]
    else:
        stops = [0, .05, .075, .68, .685, .695, .702, .946, .952, 1]
        colors = [[73, 84, 94], [85, 96, 104], [207, 215, 218], [232, 236, 235],
                  [145, 155, 162], [150, 161, 167], [232, 236, 235], [235, 238, 237],
                  [166, 176, 181], [122, 133, 141]]
    strips = np.column_stack([np.interp(height, stops, channel) for channel in zip(*colors)])
    return np.repeat(strips[:, None, :], 8, axis=1)


def lettering(image, label, box, color):
    font = ImageFont.load_default(size=144)
    left, top, right, bottom = font.getbbox(label)
    mask = Image.new('L', (right - left, bottom - top))
    ImageDraw.Draw(mask).text((-left, -top), label, font=font, fill=255)
    mask = mask.resize((box[2] - box[0], box[3] - box[1]), Image.Resampling.LANCZOS)
    image.paste(color, box, mask)


def markings():
    ink = (27, 33, 39, 255)
    registration = Image.new('RGBA', (640, 288), (*ink[:3], 0))
    lettering(registration, 'J O B Y', (64, 35, 189, 62), ink)
    lettering(registration, 'N542AJ', (64, 91, 574, 195), ink)

    placard = Image.new('RGBA', (384, 128), (27, 33, 39, 0))
    paper = (219, 190, 108, 255)
    draw = ImageDraw.Draw(placard)
    draw.rounded_rectangle((54, 31, 330, 97), radius=5, fill=paper, outline=ink, width=4)
    draw.polygon([(68, 64), (93, 48), (93, 57), (131, 57), (131, 70), (93, 70), (93, 79)], fill=ink)
    lettering(placard, 'RESCUE', (147, 50, 311, 79), ink)
    return np.array(registration), np.array(placard)


def exterior_materials(doc, binary):
    extensions = doc.setdefault('extensionsUsed', [])
    extensions.extend(extension for extension in (CLEARCOAT, SPECULAR) if extension not in extensions)
    rng = np.random.default_rng(542)
    registration, placard = markings()
    for index, old in enumerate(doc['materials']):
        if old.get('name') == GLAZING:
            doc['materials'][index] = material(
                GLAZING, color=(.024, .037, .054, 1), roughness=.21, clearcoat=.67, two_sided=False)
    return {
        'body': add_material(doc, 'Joby | Pearl and graphite livery', roughness=.34, metal=.06, clearcoat=.54,
                             image=texture(doc, binary, body_paint(rng), 'Joby_pearlescent_paint')),
        'blade': add_material(doc, 'Joby | Satin composite propeller', roughness=.56, specular=.42,
                              image=texture(doc, binary, blade_finish(rng), 'Joby_composite_and_tip_band')),
        'pod': add_material(doc, 'Joby | Painted motor nacelle', roughness=.31, metal=.08, clearcoat=.46,
                            image=texture(doc, binary, pod_finish(), 'Joby_nacelle_and_panel_seams')),
        'spinner': add_material(doc, 'Joby | Spinner and turned collar', roughness=.30, metal=.37,
                                image=texture(doc, binary, pod_finish(spinner=True), 'Joby_spinner_collar')),
        'neck': add_material(doc, 'Joby | Satin tilt hardware', color=(.29, .33, .37, 1), roughness=.38, metal=.62),
        'gear': add_material(doc, 'Joby | Brushed landing strut', color=(.35, .38, .40, 1), roughness=.37, metal=.55),
        'tire': add_material(doc, 'Joby | Rubber landing tire', color=(.040, .042, .044, 1), roughness=.76),
        'interior_glass': add_material(doc, 'Joby | Cabin-facing glazing', color=(.44, .54, .64, .14), roughness=.26,
                                       alpha='BLEND', two_sided=False),
        'registration': add_material(doc, 'Joby | Registration stencil', roughness=.37, alpha='MASK', two_sided=False,
                                     image=texture(doc, binary, registration, 'Joby_N542AJ_registration')),
        'placard': add_material(doc, 'Joby | Door rescue placard', roughness=.43, alpha='MASK', two_sided=False,
                               image=texture(doc, binary, placard, 'Joby_rescue_placard')),
    }


def add_uv(doc, binary, primitive, uv):
    primitive['attributes']['TEXCOORD_0'] = add_accessor(
        doc, binary, uv.tolist(), kind='VEC2', component=5126, target=34962)


def mark_panel(doc, binary, paint, world, side, bounds, material_index):
    """Project a sticker onto the outward shell, clipped to the artwork rectangle."""
    xmin, xmax, ymin, ymax = bounds
    faces = []
    for primitive, positions in paint:
        indices = np.array(read_accessor(doc, binary, primitive['indices'])).reshape(-1, 3)
        shell = positions[indices]
        low, high = shell.min(axis=1), shell.max(axis=1)
        facing = np.cross(shell[:, 1] - shell[:, 0], shell[:, 2] - shell[:, 0])[:, 2]
        nearby = ((facing * side > 1e-9) & (high[:, 0] > xmin) & (low[:, 0] < xmax)
                  & (high[:, 1] > ymin) & (low[:, 1] < ymax))
        for face in shell[nearby]:
            clipped = list(face)
            for axis, bound, direction in ((0, xmin, 1), (0, xmax, -1), (1, ymin, 1),
                                            (1, ymax, -1), (2, side * .17, side)):
                clipped, _ = split(clipped, axis, bound, direction)
            faces.extend(triangles(clipped))
    faces = np.array(faces).reshape(-1, 3, 3)
    normals = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
    keep = np.linalg.norm(normals, axis=1) > 1e-9
    if not keep.any():
        raise ValueError(f'No exterior surface at decal bounds {bounds}, side {side}')
    positions = faces[keep].reshape(-1, 3)
    u = (positions[:, 0] - xmin) / (xmax - xmin)
    v = (ymax - positions[:, 1]) / (ymax - ymin)
    uv = np.column_stack((u if side > 0 else 1 - u, v))
    positions[:, 2] += side * .0007  # Keep the painted overlay off the shell's depth plane.
    local = (positions - world[:3, 3]) @ np.linalg.inv(world[:3, :3]).T
    primitive = {'attributes': {'POSITION': add_accessor(
        doc, binary, local.tolist(), kind='VEC3', component=5126, target=34962)},
        'material': material_index}
    add_uv(doc, binary, primitive, np.clip(uv, 0, 1))
    return primitive


def cabin_side(doc, binary, window, world, material_index):
    # Cesium's translucent pass also draws the outward pane from inside.
    # The opaque exterior occludes the slightly inset pane in an outside view.
    indices = np.array(read_accessor(doc, binary, window['indices'])).reshape(-1, 3)[:, [0, 2, 1]]
    attributes = window['attributes'].copy()
    normals = -np.array(read_accessor(doc, binary, attributes['NORMAL']))
    positions = np.array(read_accessor(doc, binary, attributes['POSITION']))
    world_lengths = np.linalg.norm(normals @ world[:3, :3].T, axis=1)
    positions += .002 * normals / np.where(world_lengths > 0, world_lengths, 1)[:, None]
    attributes['POSITION'] = add_accessor(
        doc, binary, positions.tolist(), kind='VEC3', component=5126, target=34962)
    attributes['NORMAL'] = add_accessor(doc, binary, normals.tolist(), kind='VEC3', component=5126, target=34962)
    return {
        'attributes': attributes, 'material': material_index,
        'indices': add_accessor(doc, binary, indices.reshape(-1, 1).tolist(), kind='SCALAR',
                                component=5123, target=34963),
    }


def nose_gear(doc, binary, parent, world, finish):
    # The acquired nose wheel has no strut. Fit the fork to its existing axle
    # at (.0917 m above the ground) and mount it into the under-nose shell.
    mount = MeshBatch()
    mount.cone((1.281, .409, 0), (1.275, .444, 0), .035, .055, segments=20)
    mount.write(doc, binary, 'Joby_nose_gear_mount', finish['neck'], parent, np.linalg.inv(world))

    gear = MeshBatch()
    gear.cone((1.293, .241, 0), (1.280, .413, 0), .026, .033, segments=20)
    gear.cylinder((1.300, .181, 0), (1.293, .253, 0), .017, segments=16)
    gear.cylinder((1.300, .181, -.043), (1.300, .181, .043), .014, segments=16)
    for side in (-1, 1):
        gear.cylinder((1.300, .181, side * .044), (1.300, .092, side * .044), .012, segments=16)
    gear.cylinder((1.300, .092, -.059), (1.300, .092, .059), .015, segments=16)
    gear.write(doc, binary, 'Joby_nose_gear_fork', finish['gear'], parent, np.linalg.inv(world))


def normalize_normals(doc, binary):
    replacements = {}
    for mesh in doc['meshes']:
        for primitive in mesh['primitives']:
            attributes = primitive['attributes']
            if 'NORMAL' not in attributes:
                continue
            original = attributes['NORMAL']
            if original not in replacements:
                normals = np.array(read_accessor(doc, binary, original))
                lengths = np.linalg.norm(normals, axis=1)
                replacements[original] = original
                if np.any(np.abs(lengths - 1) > 1e-6):
                    # The hatch cut interpolates its source normals along the seam.
                    normals /= np.where(lengths > 0, lengths, 1)[:, None]
                    normals[lengths == 0] = [0, 1, 0]
                    replacements[original] = add_accessor(
                        doc, binary, normals.tolist(), kind='VEC3', component=5126, target=34962)
            attributes['NORMAL'] = replacements[original]


def build(source, output):
    doc, binary = read_glb(source)
    if doc.get('extras', {}).get('joby_exterior_finish'):
        raise ValueError('Expected the original detailed cabin as input')
    finish = exterior_materials(doc, binary)
    for index, world in drawn(doc):
        node = doc['nodes'][index]
        name = node.get('name', '')
        primitives = doc['meshes'][node['mesh']]['primitives']
        paint = []
        glazing = []
        for primitive in primitives:
            slot = doc['materials'][primitive['material']]['name']
            if slot == GLAZING:
                glazing.append(cabin_side(doc, binary, primitive, world, finish['interior_glass']))
                continue
            if name.startswith(('Joby_tilt_neck_', 'Joby_nacelle_4_')):
                primitive['material'] = finish['neck']
                primitive['attributes'].pop('TEXCOORD_0', None)
                continue
            if slot == '07_-_Default':
                primitive['material'] = finish['gear']
            if slot == '04_-_Default' and name == 'AeroDTExport_joby_s4':
                primitive['material'] = finish['tire']
            if slot not in {'Material__25', '01_-_Default', '04_-_Default'}:
                continue
            if slot == '04_-_Default' and not name.startswith('Joby_nacelle_0_'):
                continue
            xyz = np.array(read_accessor(doc, binary, primitive['attributes']['POSITION']))
            positions = xyz @ world[:3, :3].T + world[:3, 3]
            if name.startswith('AeroDT_Rotor_'):
                uv, part = .5 + xyz[:, [0, 2]] / (2 * PROPELLER_RADIUS), 'blade'
            elif name.startswith(('Joby_nacelle_0_', 'Joby_nacelle_1_')):
                y = positions[:, 1]
                uv = np.column_stack((np.full(len(y), .5), (y.max() - y) / np.ptp(y)))
                part = 'spinner' if name.startswith('Joby_nacelle_0_') else 'pod'
            else:
                uv = np.column_stack(((positions[:, 0] - BODY_X[0]) / (BODY_X[1] - BODY_X[0]),
                                      (BODY_Y[1] - positions[:, 1]) / (BODY_Y[1] - BODY_Y[0])))
                part = 'body'
                paint.append((primitive, positions))
            add_uv(doc, binary, primitive, np.clip(uv, 0, 1))
            primitive['material'] = finish[part]

        if name == 'AeroDTExport_joby_s4':
            for side in (1, -1):
                primitives.append(mark_panel(
                    doc, binary, paint, world, side, (-.96, -.30, .592, .881), finish['registration']))
            nose_gear(doc, binary, index, world, finish)
        if name in ('Ground_door_left', 'Ground_door_right'):
            side = 1 if name == 'Ground_door_left' else -1
            primitives.append(mark_panel(
                doc, binary, paint, world, side, (-.05, .24, .401, .479), finish['placard']))
        primitives.extend(glazing)

    normalize_normals(doc, binary)
    doc.setdefault('extras', {})['joby_exterior_finish'] = 'n542aj_inspired'
    write_glb(output, doc, binary)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=Path, default=AIRCRAFT / 'detailed_cabin_model.glb')
    parser.add_argument('--output', type=Path, default=AIRCRAFT / 'flight_joby_s4_refined_model.glb')
    args = parser.parse_args()
    if args.input.resolve() == args.output.resolve():
        parser.error('Use a separate output file for the refined model')
    build(args.input, args.output)
