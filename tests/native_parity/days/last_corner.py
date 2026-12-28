"""One climbs out while another one, braked already, comes round the last corner before that climb.

They passed each other 21 m apart before 2026-12-28: a corner of more than 10 degrees was not taken for the last one, and who still
climbs on its wing was not taken for one that comes. The two flights come from a day of the traffic report; their vertiports, their
routes and the heights below them are in the file beside this one."""
import json
import math
from pathlib import Path

PHYSICAL = True
MINUTES = 13
CLIMBS_FROM = 'VP008'
TIMES = ('off_block_s', 'lift_off_s', 'handoff_s', 'touchdown_s', 'in_block_s', 'turnaround_s')


def given(arguments):
    from models import route_network
    from models.vertiport_layout import generate_layout, validate_definition
    from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
    scene, ports = json.loads(Path(__file__).with_suffix('.json').read_text(encoding='utf-8')), []
    for record in scene['vertiports']:
        definition = validate_definition({name: value for name, value in record.items() if name != 'id'})
        ports.append({**definition, 'id': record['id'], 'layout': generate_layout(definition)})
    ground = scene['ground']  # the terrain package is not in the repository: heights along both routes stand in for it
    arguments.update(schedule=scene['schedule'], vertiports=ports, network=route_network.network(scene['nodes'], scene['links'], ports),
                     vertiport_operators=VertiportOperators(ports),
                     elevation=lambda longitude, latitude: (float(min(
                         ground, key=lambda one: math.hypot(one[0]-latitude, (one[1]-longitude)*.79))[2]), 1.))
    return arguments
