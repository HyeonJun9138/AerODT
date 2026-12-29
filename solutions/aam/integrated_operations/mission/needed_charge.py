"""The charge a flight has to leave with, for a flight plan that does not state it.

The app's own schedules state it for every flight, and the day keeps an aircraft on its stand until its battery holds that
much. A plan from outside gets the same estimate here. A flight beyond the range of its battery then stays on the ground,
with its reason, instead of running flat in the air.
"""
from models import aam_fleet, rotation_estimate, schedule_planning

_PHASES = 'gate_out_s', 'takeoff_s', 'air_s', 'landing_s', 'gate_in_s', 'climb_s', 'cruise_s', 'descent_s', 'turnaround_s'


def state_needed_charge(schedule, vertiports, network, survey=None):
    """Fill `required_departure_soc_pct` where it is missing. A flight whose way or type cannot be measured stays as it is.

    `survey(vertiports)` makes a PlanningSurvey: takeoffs and landings are then as high as the roofs around the pads ask for, as
    in the app's own schedules. Without it they take as long as over an ordinary deck.
    """
    missing = [flight for flight in schedule['flights'] if flight.get('required_departure_soc_pct') is None]
    if missing:
        estimate = _Estimate(vertiports, network, survey(vertiports) if survey else None)
        for flight in missing:
            need = estimate.needed_pct(flight)
            if need is not None:
                flight['required_departure_soc_pct'] = round(need, 6)
    return schedule


class _Estimate:
    """The scheduler's price of a leg: the longer of the time the plan gives the flight and the time the aircraft takes."""

    def __init__(self, vertiports, network, survey):
        self.ports = {port['id']: port for port in vertiports}
        self.network, self.survey = network, survey
        self.places, self.ids = {}, {}
        for node in reversed(network['nodes']):
            self.places[node['name']] = self.places[node['id']] = (node['latitude'], node['longitude'])
            self.ids[node['name']] = self.ids[node['id']] = node['id']
        self.catalog = aam_fleet.catalog()
        self.floors = schedule_planning.apply_phase_floors(dict.fromkeys(_PHASES, 0.), schedule_planning.defaults())
        self.shapes, self.legs = {}, {}

    def needed_pct(self, flight):
        family = self.catalog.get(flight.get('asset_id'), {}).get('flight_model')
        way = tuple(flight.get('route_path') or ()), flight['origin'], flight['destination']
        pads = flight.get('departure_fato'), flight.get('arrival_fato')
        key = way, pads, flight['seats'], family, flight.get('airborne_seconds')
        try:
            if key not in self.legs:
                self.legs[key] = self._leg(*key)
            return rotation_estimate.loaded_cost(self.legs[key], flight['seats'], flight['passengers'])[0]
        except (KeyError, IndexError, TypeError, ValueError):
            return None

    def _leg(self, way, pads, seats, family, airborne_s):
        path, origin, destination = way
        start, end = self.ports[origin], self.ports[destination]
        if any(name not in self.places for name in path[1:-1]):
            raise KeyError('an unknown place on the way')
        if way not in self.shapes:
            # A pad is named in several ways, and the middle of its deck is near enough to it.
            ends = {path[0]: (start['latitude'], start['longitude']), path[-1]: (end['latitude'], end['longitude'])}
            self.shapes[way] = rotation_estimate.geometry(list(path), {**self.places, **ends})
        timed = self._over_the_roofs(way, pads)
        planned_s = (airborne_s or 0.) - timed['takeoff_s'] - timed['landing_s']
        timed['air_s'] = max(timed['air_s'], planned_s)
        return rotation_estimate.estimate(timed, self.shapes[way], seats, family)

    def _over_the_roofs(self, way, pads):
        path, origin, destination = way
        timed = dict(self.floors)
        if self.survey and all(pads):
            ends = f'fato:{origin}:{pads[0]}', f'fato:{destination}:{pads[1]}'
            try:
                self.survey.protect(timed, self.network, (ends[0], *(self.ids[name] for name in path[1:-1]), ends[1]), origin, destination)
            except ValueError:  # a pad that nobody can use: the day itself says so
                pass
        return timed
