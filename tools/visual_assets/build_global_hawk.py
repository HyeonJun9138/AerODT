"""Builds the Global Hawk from its pinned Blender parts and writes its record; it repeats byte for byte without Blender.

    python tools/visual_assets/build_global_hawk.py [--parts <folder>] [--views]
"""
import argparse, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_airliners import ROOT, jpeg, pack, publish, read_parts, shaded  # noqa: E402
from global_hawk_textures import paint  # noqa: E402
from global_hawk_type import GROUND, HEIGHT, LENGTH, SPAN, Atlas, Craft  # noqa: E402

FOLDER = ROOT / 'models/visual_assets/aircraft/military/global_hawk'
FINISH = {'body': ('Global Hawk hull and tail', None, 0, .42), 'wing': ('Global Hawk wings', None, 0, .42),
          'glass': ('Global Hawk sensor glass', (.012, .020, .030), 0, .06), 'metal': ('Global Hawk bare metal', (.52, .53, .54), .22, .34),
          'dark': ('Global Hawk dark parts', (.016, .018, .021), 0, .55)}


def assemble(source, path):
    craft, source = Craft(), Path(source)
    pictures = {k: (jpeg(shaded(i, source / f'near_{k}_ao.png', .62), 90), None) for k, i in paint(craft, Atlas(craft)).items()}
    nodes = [(k, a, f, FINISH[k]) for k, a, f in sorted(read_parts(source / 'parts_near.glb'), key=lambda r: list(FINISH).index(r[0]))]
    pack(nodes, pictures, path, 'global_hawk', 'AeroDT build_global_hawk.py')


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--parts', type=Path)
    ap.add_argument('--views', action='store_true')
    a = ap.parse_args()
    publish(FOLDER, 'aircraft/military', 'Global Hawk', {'model.glb': assemble},
            {'length_m': LENGTH, 'span_m': SPAN, 'height_m': HEIGHT, 'ground_y': GROUND, 'gear': 'extended'},
            ['tools/visual_assets/global_hawk_type.py', 'tools/visual_assets/blender/global_hawk_parts.py',
             'tools/visual_assets/global_hawk_textures.py', 'tools/visual_assets/build_global_hawk.py'],
            'RQ-4B proportions: antenna dome over a low nose, radar bulge under the belly, engine housing standing off the spine, V tail with ruddervators, gear down.',
            a.parts, a.views)


if __name__ == '__main__':
    main()
