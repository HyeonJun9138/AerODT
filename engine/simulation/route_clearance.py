"""A planned flight over the real ground and between the real buildings: heights of decks and routes as metres above the
ellipsoid, and paths lifted over the roofs under the lane they are flown in. Calculated in C++: src/route_clearance.cpp.

`ground_height(latitude, longitude, fallback)` answers the fallback where it knows nothing. It is always asked with None: what
stands in for unknown ground is decided here.
"""
from foundation.native import load

_native = load('route_clearance')
ROOF_MARGIN_M, TRACKING_MARGIN_M = _native.ROOF_MARGIN_M, _native.TRACKING_MARGIN_M
deck_height, sample_height, resolve_height = _native.deck_height, _native.sample_height, _native.resolve_height
vertical_landing_s, hover_over_roofs = _native.vertical_landing_s, _native.hover_over_roofs
projected_phases = _native.projected_phases
RouteClearance = _native.RouteClearance
