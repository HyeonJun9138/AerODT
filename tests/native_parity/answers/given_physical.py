"""Help for the stories of the second computer (not an area): the program with the sensors, on the clock of the story, without a socket."""
import json

SAVED = {'schema_version': 1, 'flight': {'flight_id': 'FPL1', 'aircraft_id': 'UAM1', 'origin': 'VP001', 'destination': 'VP002', 'date': '2026-10-10', 'lift_off_s': 36000}, 'pilot_policy': {}, 'departure': {}, 'arrival': {},
         'heading_deg': 0., 'phases': [{'stage': 'takeoff', 'label': 'takeoff', 'points': [[37.52, 126.92, 20], [37.52, 126.92, 60]], 'duration_s': 20, 'speed_mps': 2},
                                       {'stage': 'cruise', 'label': 'cruise', 'points': [[37.52, 126.92, 60], [37.53, 126.92, 60]], 'duration_s': 40, 'speed_mps': 20},
                                       {'stage': 'landing', 'label': 'landing', 'points': [[37.53, 126.92, 60], [37.53, 126.92, 20]], 'duration_s': 30, 'speed_mps': 2}]}


def physical_app(workspace, **options):
    """`create_app` of the console; the link to the user's second computer is replaced by a name that leads nowhere."""
    from server.physical_uam import __main__ as program
    real = program.PhysicalConnection
    program.PhysicalConnection = lambda files, defaults, *rest: real(files, {**defaults, 'host': '192.0.2.1', 'username': 'tester', 'identity_file': 'none', 'auto_connect': False}, *rest)
    workspace.mkdir(parents=True, exist_ok=True)
    path = workspace / 'flight.json'
    path.write_text(json.dumps(SAVED), encoding='utf-8')
    return program.create_app(path, workspace=workspace, console_workspace=workspace, physics_workers=1, **options)
