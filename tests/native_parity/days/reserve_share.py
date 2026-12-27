"""As reserve_crowd, with every shared pad kept for departures: only an emergency may land while somebody waits to leave."""
from day import day_file
from reserve_day import seen  # noqa: F401 - day.py calls it

crowd = day_file('reserve_crowd')
SCHEDULE, PHYSICAL, MINUTES, given, act = crowd.SCHEDULE, crowd.PHYSICAL, 40, crowd.given, crowd.act
POLICY = {'psu': dict(crowd.POLICY['psu'], departure_fato_reserve_ratio=1.), 'pilot': crowd.POLICY['pilot']}
MUST_HAPPEN = ('arrival_priority:emergency', 'share of departures used', 'touchdown')
