"""KADA skid carrier. All distances are metres on the deck, in north/east order. Calculated in C++: src/skid_transport.cpp.

The empty AGV uses the taxi leg between a gate-side pocket and the pickup.
The loaded AGV follows the aircraft's authorised ground motion, never a second integrator.
"""
from foundation.native import load

_native = load('skid_transport')

LIFT_M, CLEAR_M = _native.LIFT_M, _native.CLEAR_M
GRIP_S, LIFT_S = _native.GRIP_S, _native.LIFT_S
EMPTY_MPS, CARRY_MPS = _native.EMPTY_MPS, _native.CARRY_MPS
EMPTY_RADIUS_M = _native.EMPTY_RADIUS_M

CarrierSpeeds = _native.CarrierSpeeds
MANUAL_SPEEDS = _native.MANUAL_SPEEDS
CarrierRouteUnavailable = _native.CarrierRouteUnavailable

skid_variant = _native.skid_variant
carrier_bays = _native.carrier_bays
EmptyRun = _native.EmptyRun
SkidTransfer = _native.SkidTransfer
