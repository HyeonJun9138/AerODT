"""Mistakes for server_answers_planted.py: what a port or a merge could get wrong, spread over all areas. Each has to be noticed.

A plant names its area, the module and the function (or Class.method) it sits in, and what goes wrong there. When a function moves or is
renamed the plant says so ("nothing to plant in"): give it the new place.
"""
import dataclasses
import functools
import inspect
import json
import re


class Plant:
    def __init__(self, area, module, function, wrong):
        self.area, self.module, self.function, self.wrong = area, module, function, wrong

    def work(self):
        return {self.module: self.put}

    def put(self, module):
        *owners, name = self.function.split('.')
        owner = module
        for part in owners:
            owner = getattr(owner, part)
        kept = inspect.getattr_static(owner, name, None)
        real = getattr(owner, name, None)
        if real is None:
            raise AttributeError(f'nothing to plant in: {self.module}.{self.function}')
        wrong = self.wrong
        if inspect.iscoroutinefunction(real):
            async def planted(*arguments, **named):
                return wrong(None) if wrong in (nothing, fails) else wrong(await real(*arguments, **named))
        else:
            def planted(*arguments, **named):
                return wrong(None) if wrong in (nothing, fails) else wrong(real(*arguments, **named))
        setattr(owner, name, functools.wraps(real)(staticmethod(planted).__func__ if not isinstance(kept, staticmethod) else staticmethod(planted)))


# ---- what goes wrong -------------------------------------------------------------------------------------------

def nothing(_):
    """The button does nothing."""


def fails(_):
    raise KeyError('planted')


def walk(value, change):
    """`change` gets every dict and list, the deepest last ones first; the first True ends it."""
    items = list(value.items()) if isinstance(value, dict) else list(enumerate(value)) if isinstance(value, list) else []
    for _, item in reversed(items):
        if isinstance(item, (dict, list)) and walk(item, change):
            return True
    return bool(items) and change(value)


def plain_copy(value):
    if isinstance(value, dict) or hasattr(value, 'items'):
        return {key: plain_copy(item) for key, item in value.items()}
    return [plain_copy(item) for item in value] if isinstance(value, (list, tuple)) else value


def last_number(value):
    """One number, the last one, one part in a million larger."""
    if type(value) is float:
        return value * (1 + 1e-6)

    def change(place):
        for key in reversed(list(place) if isinstance(place, dict) else range(len(place))):
            if type(place[key]) is float and place[key]:
                place[key] *= 1 + 1e-6
                return True
    copy = plain_copy(value)
    if not walk(copy, change):
        raise AssertionError('planted: no number here')
    return copy if not isinstance(value, tuple) else tuple(copy)


def two_rows(value):
    """The last two rows that are not the same change places."""
    def change(place):
        if isinstance(place, list):
            for index in range(len(place) - 1, 0, -1):
                if place[index] != place[index - 1]:
                    place[index], place[index - 1] = place[index - 1], place[index]
                    return True
    copy = plain_copy(value)
    if not walk(copy, change):
        raise AssertionError('planted: no rows here')
    return copy if not isinstance(value, tuple) else tuple(copy)


def without(name):
    """One field is left out, wherever it stands."""
    def cut(value, found):
        if isinstance(value, dict) or hasattr(value, 'items'):
            found += [name] if name in value else []
            return {key: cut(item, found) for key, item in value.items() if key != name}
        return type(value)(cut(item, found) for item in value) if type(value) in (list, tuple) else value

    def whole(value):
        copy = cut(value, found := [])
        if value and not found:
            print(f'planted: no {name} here')
        return copy
    return whole


def unset(name):
    """One field of an object is empty."""
    return lambda value: dataclasses.replace(value, **{name: None})


def lines_swapped(text):
    """Two lines of a file."""
    mark = b'\n' if isinstance(text, bytes) else '\n'
    lines = text.split(mark)
    lines[1], lines[2] = lines[2], lines[1]
    return mark.join(lines)


def last_digit(text):
    """The last long number of a message, its last digit."""
    found = list(re.finditer(r'\d\.\d{4,}', text))
    if not found:
        return text
    at = found[-1].end() - 1
    return text[:at] + ('1' if text[at] != '1' else '2') + text[at + 1:]


class Panel(Plant):
    """A mistake in one panel of the running day, known by a field of its own. The day writes its panels itself, as text."""

    def __init__(self, area, routes, field, wrong):
        self.field = field
        super().__init__(area, f'{ROUTES}.{routes}', 'Response', wrong)

    def put(self, module):
        real, field, change = module.Response, self.field, self.wrong

        def written(value):
            return json.dumps(value, ensure_ascii=False, separators=(',', ':'))

        @functools.wraps(real)
        def planted(content=None, *rest, **named):
            value = json.loads(content) if isinstance(content, str) and f'"{field}":' in content else None
            if isinstance(value, dict) and field in value:
                if written(value) != content:
                    raise AssertionError('planted: the text of the panel is not written like this')
                content = written(change(value))
            return real(content, *rest, **named)
        module.Response = planted


def one_byte(data):
    return data[:-9] + bytes([data[-9] ^ 1]) + data[-8:]


MISSION = 'solutions.aam.integrated_operations.mission'
TWIN = 'solutions.aam.aircraft_analysis.vehicle_twin'
ROUTES = 'communication.web.domains.uam'
SERVER = 'server.web_dashboard'

PLANTS = {
    # numbers of calculations
    'traffic analysis, one number': Plant('route_studio', f'{MISSION}.route_studio', 'RouteStudio.analyze', last_number),
    'deck analysis, one number': Plant('vertiport_studio', f'{MISSION}.vertiport_studio', 'VertiportStudio.analyze', last_number),
    'terminal analysis, one number': Plant('vertiport_studio', f'{MISSION}.vertiport_studio', 'VertiportStudio.terminal_analyze', last_number),
    'rules of the traffic manager, one number': Plant('psu_lab', f'{MISSION}.psu_lab', 'PsuLab.analyze', last_number),
    'radio coverage, one number': Plant('comm_studio', f'{MISSION}.comm_studio', 'CommStudio.analyze', last_number),
    'orbit design, one number': Plant('satellites', 'solutions.satellite.orbit_design.analysis', 'analyse', last_number),
    'planned flight, one number': Plant('single_flight', f'{MISSION}.flight_planning', 'FlightPlanning.build', last_number),
    'plan of a timetable, one number': Plant('schedules', f'{MISSION}.plan_generation', 'PlanGenerator.review', last_number),
    'flown day, report, one number': Plant('example_day', f'{SERVER}.operating_context', 'OperatingReports.summary', last_number),
    'an aircraft of the running day, one number': Panel('example_day', 'scenario_routes', 'turnaround_ready_s', last_number),
    'the instruments of a hand flown aircraft, one number': Plant('manual_flight', f'{ROUTES}.manual_routes', 'message_text', last_digit),
    # rows and fields
    'traffic analysis, two rows': Plant('route_studio', f'{MISSION}.route_studio', 'RouteStudio.analyze', two_rows),
    'timetable of a deck, two rows': Panel('example_day', 'operating_context_routes', 'movements', two_rows),
    'file of a timetable, two lines': Plant('schedules', f'{MISSION}.plan_generation', 'PlanGenerator.csv', lines_swapped),
    'recorded states, two rows': Plant('single_flight', 'data.simulation.flight_runs', 'FlightRuns.states', two_rows),
    'satellite missions, two rows': Plant('satellites', 'solutions.satellite.mission_simulation.missions', 'run_missions', two_rows),
    'gate of an aircraft left out': Plant('rehearsal', f'{SERVER}.domains.uam.operations.operations_rehearsal', 'OperationsRehearsal.snapshot', without('role')),
    'height of a preset deck left out': Plant('vertiport_studio', f'{MISSION}.vertiport_studio', 'VertiportStudio.preset', without('deck_height_m')),
    'a card of a learned model left out': Plant('landing_assist', 'solutions.aam.flight_simulation.landing_assist.lab', 'LandingAssistLab.catalog', without('name')),
    'a heading left out': Plant('live_uam', 'engine.runtime.twinning_test', 'TwinningTestRuntime.snapshot', unset('attitude')),
    'weather of the live map, one number': Plant('live_sources', 'engine.live_twin.weather_conditions', 'read_conditions', last_number),
    'the class of a road user left out': Plant('drone_courses', 'solutions.aam.flight_simulation.mission.campus_observation', 'CampusObservationFlight.step', without('kind')),
    # errors
    'files of the library fail': Plant('reports', f'{SERVER}.exports', 'Exports.build', fails),
    'the options of a page fail': Plant('comm_studio', f'{MISSION}.comm_studio', 'CommStudio.describe', fails),
    'the ground service fails': Plant('gate_flight', 'solutions.aam.flight_simulation.mission.manual_gate', 'cabin_profile', fails),
    # buttons
    'a stored network is not deleted': Plant('route_studio', f'{MISSION}.route_studio', 'RouteStudio.delete', nothing),
    'a visitor who does not leave': Plant('rehearsal', f'{SERVER}.domains.uam.operations.operations_rehearsal', 'OperationsRehearsal.leave', nothing),
    'the day does not pause': Plant('day', f'{MISSION}.scenario_session', 'ScenarioSession.pause', nothing),
    'an aircraft that is not given back': Plant('day_by_hand', f'{MISSION}.scenario_session', 'ScenarioSession.release_manual', nothing),
    'a link of the map that stays': Plant('network', 'data.simulation.route_records', 'RouteRecords.delete_link', nothing),
    'a work space that is not given back': Plant('account', f'{SERVER}.simulation_workspaces', 'SimulationWorkspaces.release', nothing),
    'a chosen phone that is not chosen': Plant('live_uam', f'{SERVER}.twinning_test', 'TwinningTestSession.select', nothing),
    'charging that does not charge': Plant('gate_flight', 'solutions.aam.flight_simulation.mission.manual_gate', 'energy_profile', lambda pack: dict(pack, charger_kw=pack['charger_kw'] * (1 - 1e-6))),
    # what lies in files
    'a table of the design report, two lines': Plant('reports', f'{SERVER}.domains.uam.design_reports', 'csv_bytes', lines_swapped),
    'one bit of a page of heights': Plant('maps', 'visualization.local_terrain', 'LocalTerrainTiles.tile', one_byte),
}
