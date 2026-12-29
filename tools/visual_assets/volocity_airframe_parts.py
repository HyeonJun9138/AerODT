"""What the VoloCity's Blender scripts (blender/volocity_parts.py) and its builder (build_volocity_airframe.py) share.

The scripts draw the parts and name each surface `finish:tint`; the builder gathers all the tints of a finish into one
primitive and one draw call and writes the tint, times the baked occlusion, into COLOR_0. No Blender and no Pillow at
import, so that both sides can read this file.
"""
from __future__ import annotations

# linear base colours of the tints, by finish. White and black paint, the glazing and the lights have one tint of their own.
TINTS = {
    "metal": {"steel": (.60, .62, .64), "alloy": (.36, .385, .41), "dark": (.040, .043, .048), "cap": (.022, .024, .028),
              "bronze": (.40, .30, .17), "void": (.004, .004, .005)},
    "soft": {"rubber": (.013, .014, .016), "seam": (.050, .053, .058), "void": (.003, .003, .004), "liner": (.47, .465, .45),
             "frame": (.045, .048, .053), "carpet": (.040, .043, .050), "deck": (.017, .018, .021), "grip": (.024, .025, .028),
             "webbing": (.030, .034, .045), "band": (.010, .011, .013)},
    "hard": {"panel": (.026, .028, .032), "unit": (.036, .039, .044), "bezel": (.016, .017, .020), "console": (.060, .063, .070),
             "knob": (.012, .013, .015), "pale": (.44, .445, .45), "steel": (.42, .44, .46), "alloy": (.23, .245, .265),
             "red": (.42, .012, .010), "amber": (.50, .21, .012), "green": (.02, .22, .07), "shell": (.30, .305, .31),
             "void": (.003, .003, .004), "mark": (.72, .73, .74)},
    "leather": {"seat": (.050, .055, .066), "bolster": (.33, .325, .31), "stitch": (.55, .54, .51), "wrap": (.026, .027, .030),
                "belt": (.030, .034, .045)},
}
PLAIN = ("white", "black", "glass", "glass_in", "light_red", "light_green", "light_white")


def finish(name):
    """(builder material key, linear tint) of a Blender material name."""
    key, _, tint = name.partition(":")
    if key in PLAIN and not tint:
        return key, (1., 1., 1.)
    return key, TINTS[key][tint]
