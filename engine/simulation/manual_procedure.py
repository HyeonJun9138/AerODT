"""What a pilot who flies by hand asks, reports and is told, over the PSU and the observations of the day.

Nothing here moves an aircraft. A reservation is no permission to take off or to land, and a report cannot make up a movement
that was not observed.

Written in C++: manual_procedure.hpp. How long a pose is known is asked of `time`, and the messages of the PSU get their number
from `new_message_id`: a comparison puts its own into this module. C++ looks at every call whether somebody did.
"""
import time

from engine.contracts.pilot_psu import new_message_id
from foundation.native import load

_native = load('manual_procedure')
fresh, pad_point, earliest_departure = _native.fresh, _native.pad_point, _native.earliest_departure
departure_stop_reason = _native.departure_stop_reason
ground_chart, guidance = _native.ground_chart, _native.guidance
