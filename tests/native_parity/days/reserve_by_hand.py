"""The scripted crews of real_hand_flown fly among aircraft with little charge."""
from day import day_file
from reserve_day import drain, seen  # noqa: F401 - day.py calls `seen`

flown = day_file('real_hand_flown')
SCHEDULE, PHYSICAL, MINUTES, LOOKS_BACK = flown.SCHEDULE, flown.PHYSICAL, 45, True
CHARGES = (32., None, 26., 18., 36.)
MUST_HAPPEN = ('arrival_priority:priority', 'touchdown')
drained = {}


def given(arguments):
    drained.clear()
    return flown.given(arguments)


def act(engine, now, note):
    flown.act(engine, now, note)
    drain(engine, CHARGES, drained, note)
