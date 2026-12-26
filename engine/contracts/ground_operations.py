"""Immutable local north/east metre inputs and route-bound ground permissions. Written in C++: src/ground_operations.cpp."""
from foundation.native import load

_native = load('ground_operations')
GroundObservation = _native.GroundObservation
GroundRouteProposal = _native.GroundRouteProposal
GroundRequest = _native.GroundRequest
MovementAuthority = _native.MovementAuthority
