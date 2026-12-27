"""The charge a flight has to leave with, for a flight plan that does not state it.

The app's own schedules state it for every flight, and the day keeps an aircraft on its stand until its battery holds that
much. A plan from outside gets the same estimate here. A flight beyond the range of its battery then stays on the ground,
with its reason, instead of running flat in the air.
"""
from models import aam_fleet, rotation_estimate, schedule_planning

_PHASES = 'gate_out_s', 'takeoff_s', 'air_s', 'landing_s', 'gate_in_s', 'climb_s', 'cruise_s', 'descent_s', 'turnaround_s'


def state_needed_charge(schedule, vertiports, network):
    """Fill `required_departure_soc_pct` where it is missing. A flight whose way or type cannot be measured stays as it is."""
    missing = [flight for flight in schedule['flights'] if flight.get('required_departure_soc_pct') is None]
    if missing:
        estimate = _Estimate(vertiports, network)
        for flight in missing:
            need = estimate.needed_pct(flight)
            if need is not None:
                flight['required_departure_soc_pct'] = round(need, 6)
    return schedule


class _Estimate:
    """The scheduler's price of a leg: the longer of the time the plan gives the flight and the time the aircraft takes."""

    def __init__(self, vertiports, network):
        self.ports = {port['id']: port for port in vertiports}
        self.places = {}
        for node in reversed(network['nodes']):
            self.places[node['name']] = self.places[node['id']] = (node['latitude'], node['longitude'])
        self.catalog = aam_fleet.catalog()
        # `surveyed`: with the wait over the deck that the scheduler reserves as well.
        self.floors = {**schedule_planning.apply_phase_floors(dict.fromkeys(_PHASES, 0.), schedule_planning.defaults()), 'surveyed': True}
        self.shapes, self.legs = {}, {}

    def needed_pct(self, flight):
        family = self.catalog.get(flight.get('asset_id'), {}).get('flight_model')
        key = tuple(flight.get('route_path') or ()), flight['origin'], flight['destination'], flight['seats'], family, flight.get('airborne_seconds')
        try:
            if key not in self.legs:
                self.legs[key] = self._leg(*key)
            return rotation_estimate.loaded_cost(self.legs[key], flight['seats'], flight['passengers'])[0]
        except (KeyError, IndexError, TypeError, ValueError):
            return None

    def _leg(self, path, origin, destination, seats, family, airborne_s):
        start, end = self.ports[origin], self.ports[destination]
        way = path, origin, destination
        if any(name not in self.places for name in path[1:-1]):
            raise KeyError('an unknown place on the way')
        if way not in self.shapes:
            # A pad is named in several ways, and the middle of its deck is near enough to it.
            ends = {path[0]: (start['latitude'], start['longitude']), path[-1]: (end['latitude'], end['longitude'])}
            self.shapes[way] = rotation_estimate.geometry(list(path), {**self.places, **ends})
        planned_s = (airborne_s or 0.) - self.floors['takeoff_s'] - self.floors['landing_s']
        timed = {**self.floors, 'air_s': max(self.floors['air_s'], planned_s)}
        return rotation_estimate.estimate(timed, self.shapes[way], start['layout'], end['layout'], seats, family)
