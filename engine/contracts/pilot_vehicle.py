"""Pilot -> Vehicle Runtime command contract, and the state that comes back. Calculated in C++: src/pilot_vehicle.cpp.

Manual controls, automatic guidance and pilot-assist output use the same
envelope.  The command contains pilot intent only; the Runtime and simulation
still own controller execution, actuators and physical state.

`Telemetry` is what is known of an aircraft right now (`aircraft.telemetry`), `GuidanceStatus` what its guidance says it is
doing. Both read and write like the dicts they were. The answer of a pilot has every name, None where there is no value;
in a record that came another way a name without a value is not there.
"""
from foundation.native import load

_native = load('pilot_vehicle')
PilotGuidanceGoal = _native.PilotGuidanceGoal
PilotVehicleCommand = _native.PilotVehicleCommand
GuidanceStatus = _native.GuidanceStatus
Telemetry = _native.Telemetry
