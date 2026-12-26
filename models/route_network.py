"""UAM route network: waypoint nodes, segment links and the FATO endpoints. Calculated in C++:
src/route_network_definition.cpp (what an editor may draw, and the network made of the stored records)."""
from foundation.native import load

_native = load('route_network')
validate_node = _native.validate_node
validate_link = _native.validate_link
network = _native.network
describe_options = _native.describe_options
fato_id = _native.fato_id
fato_endpoints = _native.fato_endpoints
fato_segment = _native.fato_segment
link_problem = _native.link_problem
pair_key = _native.pair_key

MERGED_SEGMENTS = _native.MERGED_SEGMENTS
FATO_HOVER_M = _native.FATO_HOVER_M
DEFAULT_WIDTH_M = _native.DEFAULT_WIDTH_M
CORRIDOR_SEGMENT = _native.CORRIDOR_SEGMENT
