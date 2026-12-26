"""Direction-specific operational messages between a Pilot and a PSU.

Requests and reports travel Pilot -> PSU.  Responses, clearances and
directives travel PSU -> Pilot.  These messages authorize or describe an
operation; none of them is a vehicle control command.

Written in C++: src/pilot_psu.cpp.
"""
from foundation.native import load

_native = load('pilot_psu')
SCHEMA_VERSION = _native.SCHEMA_VERSION
PILOT_REQUEST_KINDS = _native.PILOT_REQUEST_KINDS
PILOT_REPORT_KINDS = _native.PILOT_REPORT_KINDS
PSU_MESSAGE_KINDS = _native.PSU_MESSAGE_KINDS
PSU_OUTCOMES = _native.PSU_OUTCOMES
PilotPsuRequest = _native.PilotPsuRequest
PilotPsuReport = _native.PilotPsuReport
PsuPilotMessage = _native.PsuPilotMessage
new_message_id, psu_message_kind = _native.new_message_id, _native.psu_message_kind
