"""Operating rules of the ISDC close cluster, for its representative missions (missions.py).

Four satellites with the roles the 운용 시나리오 viewer gives them: A images and keeps each
original, B keeps copy 1 and relays, C keeps copy 2, D is the one that talks to the ground.
The rules are written out, and calculated in C++: cluster_functions.hpp and src/cluster_functions.cpp.
"""
from foundation.native import load

_native = load('cluster_functions')
KEEP_BELOW_CLOUD = _native.KEEP_BELOW_CLOUD      # observation analysis: as the stand-in rules
HOLDERS = _native.HOLDERS                        # storage placement: the original and two copies
decide = _native.decide
# The seat of engine/contracts/sdc.py OperatingFunctions, filled by these rules. `watch`: target ids whose scenes
# show an event. `urgent`, `reroute` and `rereplicate` turn one rule off, to see what it was there for.
ClusterFunctions = _native.ClusterFunctions
