"""Versioned vertiport resource reports shared with a PSU.

The report is an observation, not a second world state.  A vertiport operator
builds it from the authoritative runtime observation plus its own operational
availability decisions.  A PSU may sequence traffic from the report, but may
not infer that an unreported or stale resource is free.

Written in C++: src/vertiport_resources.cpp.
"""
from foundation.native import load

_native = load('vertiport_resources')
SCHEMA_VERSION = _native.SCHEMA_VERSION
RESOURCE_TYPES = _native.RESOURCE_TYPES
OPERATIONAL_STATES = _native.OPERATIONAL_STATES
VertiportResourceState = _native.VertiportResourceState
VertiportResourceReport = _native.VertiportResourceReport
