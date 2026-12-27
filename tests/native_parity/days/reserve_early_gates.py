"""As reserve_crowd, with stands that are chosen before the touchdown: low charge changes the order of landing, but gives no other pad.

With operators: the proposal also mended the review of pads and stands, which stopped the program before it with a TypeError.
"""
from day import day_file
from reserve_day import seen  # noqa: F401 - day.py calls it

crowd = day_file('reserve_crowd')
SCHEDULE, PHYSICAL, MINUTES, given, act = crowd.SCHEDULE, crowd.PHYSICAL, crowd.MINUTES, crowd.given, crowd.act
POLICY = {'psu': dict(crowd.POLICY['psu'], assign_gate_after_touchdown=False), 'pilot': crowd.POLICY['pilot']}
MUST_HAPPEN = ('arrival_priority:priority', 'arrival_priority:emergency', 'gives up its slot', 'touchdown')
