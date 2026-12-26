"""Where a route meets the buildings under it, and what a request about it may say. Calculated in C++: src/route_conflicts.cpp."""
from foundation.native import load

_native = load('route_conflicts')
TIGHT_CLEARANCE_M = _native.TIGHT_CLEARANCE_M
LINE_HALF_WIDTH_M = _native.LINE_HALF_WIDTH_M
MAX_LINKS_PER_REQUEST = _native.MAX_LINKS_PER_REQUEST
MAX_CLEARED_RINGS = _native.MAX_CLEARED_RINGS
MAX_CLEARED_POINTS = _native.MAX_CLEARED_POINTS
LinkFrame = _native.LinkFrame
overlaps_cleared = _native.overlaps_cleared
height_profile = _native.height_profile
path_height = _native.path_height
ground_along = _native.ground_along
half_width_of = _native.half_width_of
strip_hit = _native.strip_hit
cells_for_link = _native.cells_for_link
check_link = _native.check_link
validate_request = _native.validate_request
validate_cleared = _native.validate_cleared


def buildings_under(cells_of_link, cells):
    """The buildings of these map cells, those a link crosses. The map gives one that stands on the border of two cells in both: it counts once."""
    found, named = [], set()
    for cell in cells_of_link:
        for building in (cells.get(cell) or {}).get('buildings', ()):
            identifier = building.get('id')
            if identifier and identifier in named:
                continue
            named.add(identifier)
            found.append(building)
    return found
