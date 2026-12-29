"""Model the parts of the VoloCity in Blender and pin them for build_volocity_airframe.py.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P volocity_parts.py -- [near|far] [--out FILE] [--shots FOLDER] [--no-bake]

near writes source/parts.glb: every fixed surface of the exterior, the doors, the cabin and the seats, and the rotating head
of one rotor, each object named `<node of the flown model>__<part>` and its materials `<finish>:<tint>`
(volocity_airframe_parts.py), with the occlusion baked into COLOR_0. far writes source/parts_far.glb: the exterior alone at
low detail. The builder needs no Blender: it reads these two files, whose sha256 the asset's record keeps."""
import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import volocity_shapes as S  # noqa: E402
from volocity_shapes import K  # noqa: E402

import bpy  # noqa: E402
import volocity_cabin  # noqa: E402
import volocity_exterior  # noqa: E402

SOURCE = Path(__file__).resolve().parents[3] / "models/visual_assets/aircraft/civilian/volocity/source"
CLEAR = ("glass", "glass_in")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("which", nargs="?", choices=("near", "far"), default="near")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--shots", type=Path)
    parser.add_argument("--no-bake", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    near = args.which == "near"
    K.reset()
    outside = volocity_exterior.build(near)
    head = volocity_exterior.rotor_head(near)
    inside = []
    if near:
        inside = volocity_cabin.build()
    if not args.no_bake:
        clear = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.data.materials[0].name.split(":")[0] in CLEAR]
        for o in clear:
            o.hide_render = True
        for o in head:
            o.hide_render = True
        # the thin fittings on the skin would stain it, its points standing far apart: they take shade and give it none
        skin = [o for o in outside if o not in clear]
        flush = [o for o in skin if any(k in o.name for k in ("__services", "__fittings", "__hinges", "__skid"))]
        if flush:
            S.bake(flush, .22, .52, 160)
        for o in flush:
            o.hide_render = True
        S.bake([o for o in skin if o not in flush], .22, .52, 160 if near else 64)
        for o in outside + inside:
            o.hide_render = True
        for o in head:
            o.hide_render = False
        S.bake(head, .06, .45, 160 if near else 64)
        for o in outside + inside:
            o.hide_render = o in clear
        S.bake([o for o in inside if o not in clear], .16, .42, 160)
        for o in clear:
            o.hide_render = False
    counts = K.triangles()
    print("TRIANGLES", sum(counts.values()), {k: v for k, v in sorted(counts.items(), key=lambda q: -q[1])})
    out = args.out or SOURCE / ("parts.glb" if near else "parts_far.glb")
    out.parent.mkdir(parents=True, exist_ok=True)
    K.export(str(out))
    print("WROTE", out, os.path.getsize(out))


main()
