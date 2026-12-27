"""The first arrivals of the operator's day run low, and the pad of one closes while it is on its way down."""
from reserve_day import drain, earliest, seen  # noqa: F401 - day.py calls `seen`

SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 45
FLEET, CHARGES = 32, (24., 32., 28., None, 36., 21.)
CLOSED_S = 240.
MUST_HAPPEN = ('arrival_priority:priority', 'arrival_priority:emergency', 'arrival_reassigned:True', 'pad changed without a stand',
               'touchdown')
shut, drained = {}, {}


def given(arguments):
    shut.clear(), drained.clear()
    earliest(arguments, FLEET)
    return arguments


def act(engine, now, note):
    drain(engine, CHARGES, drained, note)
    for (port, pad), until in list(shut.items()):
        if until is not None and now >= until:
            shut[port, pad] = None
            note('opened', port, pad, bool(engine.vertiport_operators.set_operational_state(port, 'fato', pad, 'available', now_s=now)))
    for aircraft in engine.aircraft.values():
        permit = aircraft.clearance
        if permit is None or not aircraft.airborne or permit.final_authorized_s or not permit.approach_started_s:
            continue
        pad = permit.vertiport, permit.fato
        if pad not in shut and len(shut) < 12 and engine.psu.reserve_priority.level(permit.flight_id):
            shut[pad] = now+CLOSED_S
            note('closed', *pad, bool(engine.vertiport_operators.set_operational_state(*pad[:1], 'fato', pad[1], 'closed', now_s=now)))
