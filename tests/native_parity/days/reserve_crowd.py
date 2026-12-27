"""A crowd arrives at three vertiports and half of it runs low: it lands first, on another pad, and departures wait for it."""
from reserve_day import drain, rush, seen  # noqa: F401 - day.py calls `seen`

SCHEDULE = 'example'
PHYSICAL = True
POLICY = {'psu': {'entry_spacing_s': 60., 'fato_landing_separation_s': 60.}, 'pilot': {'arrival_request_lead_s': 900.}}
MINUTES = 45
PORTS = ('VP015', 'VP009', 'VP011')
CHARGES = (None, 36., 27., None, 31., 23., None, 40.)
MUST_HAPPEN = ('arrival_priority:priority', 'arrival_priority:emergency', 'gives up its slot', 'touchdown')
drained = {}


def given(arguments):
    drained.clear()
    rush(arguments, PORTS, 60.)
    arguments['pilots'].policy = dict(POLICY['pilot'])  # day.compose makes the pilots without a policy
    return arguments


def act(engine, now, note):
    drain(engine, CHARGES, drained, note)
