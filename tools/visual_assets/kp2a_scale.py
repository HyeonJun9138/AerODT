"""How big the KP-2A is drawn (2026-12-14): the true size, the span VehicleTwin flies (VDT DB kp2a_v04, 10.0 m).

Until 2026-12-14 the flight model was drawn 13.2 m across (the six-seat class of aircraft_render_scale.md, a
representative size, not the KP-2A's). The cabin, cockpit, tilt joint and landing gear were laid out in the file's own
units at that size. Since then the same file is drawn 10.0 m across, so every millimetre written in file units is
drawn 10/13.2 as large, and anything written in metres (the people, the seats' real size, the cockpit camera) is
converted with METRES_PER_UNIT. LAYOUT_METRES_PER_UNIT is kept only to read the earlier layout (parts that keep their
file-unit geometry and whose records are restated in metres at the true size).
"""
from __future__ import annotations

MEASURED_EXTENT = 7.351877379            # the flight GLB's largest side (span), file units, measured from its vertices
DISPLAY_EXTENT_M = 10.0                  # drawn span: VDT DB kp2a_v04 span, as VehicleTwin draws it
METRES_PER_UNIT = DISPLAY_EXTENT_M / MEASURED_EXTENT          # 1.360195
UNIT = MEASURED_EXTENT / DISPLAY_EXTENT_M                     # file units per metre

LAYOUT_EXTENT_M = 13.2                   # the earlier representative display the file-unit layout was made at
LAYOUT_METRES_PER_UNIT = LAYOUT_EXTENT_M / MEASURED_EXTENT    # 1.795460
GROWTH = LAYOUT_EXTENT_M / DISPLAY_EXTENT_M                   # 1.32: a part kept at its metric size grows this much in file units
