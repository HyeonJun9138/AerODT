"""Stand-in for the operating software other teams supply: mission composition, observation
analysis, storage placement and transmission control for one satellite.

`decide(view)` is given one satellite's view of the situation and answers with the commands
it wants carried out. It uses nothing but the view and the standard library, so the same
file runs inside the twin, on a verification PC and on an engineering model (it is handed
out with the link kit as sdc_operating_functions.py). The rules are simple on purpose and
are written out below; the real software replaces them.
"""
KEEP_BELOW_CLOUD = 0.6      # observation analysis: a scene cloudier than this is not worth sending
COPIES = 2                  # storage placement: how many satellites hold a selected scene
BACKLOG_TO_SHARE = 2        # mission composition: with this many scenes waiting, hand one to an idle neighbour
SOONER_BY_S = 120.0         # transmission control: forward only to a neighbour that reaches the ground this much sooner


def _command(function, name, data_id, **more):
    return {'function': function, 'command': name, 'data_id': data_id, **more}


def decide(view):
    me = view['satellite']['id']
    links = {link['to']: link for link in view['links'] if link['available']}
    ground = sorted((link for link in links.values() if link['kind'] == 'ground'), key=lambda link: link['loss'])
    neighbours = {item['id']: item for item in view['neighbours'] if item['alive'] and item['id'] in links}
    commands, free = [], {name: item['storage_free_mb'] for name, item in neighbours.items()}
    held = view['data']
    # Storage placement: release what has already reached the ground or was not selected.
    for item in held:
        if (item['delivered'] or item['state'] == 'rejected') and not item['moving']:
            commands.append(_command('storage_placement', 'drop', item['id']))
    live = [item for item in held if not item['delivered'] and item['state'] != 'rejected' and not item['moving']]
    raw = [item for item in live if item['state'] == 'raw']
    # Observation analysis: one scene at a time, oldest first.
    if raw and not view['resources']['compute_busy']:
        scene = raw.pop(0)
        cloud = scene['scene']['cloud_fraction']
        commands.append(_command('observation_analysis', 'analyse', scene['id'], keep=cloud < KEEP_BELOW_CLOUD,
                                 cloud_fraction=cloud, objects=scene['scene']['objects']))
    # Mission composition: with work piling up, hand the newest waiting scene to an idle neighbour.
    if len(raw) >= BACKLOG_TO_SHARE:
        idle = [name for name, item in neighbours.items() if not item['compute_busy'] and item['backlog'] == 0
                and free[name] >= raw[-1]['size_mb']]
        if idle:
            taker = min(idle)
            commands.append(_command('mission_composition', 'send', raw[-1]['id'], to=taker))
            free[taker] -= raw[-1]['size_mb']
    for item in (item for item in live if item['state'] == 'kept'):
        holders = sorted([me, *item['replicas']])
        if ground:
            # Transmission control: a station is in view, send it down the cleanest link.
            commands.append(_command('transmission_control', 'send', item['id'], to=ground[0]['to']))
            continue
        # Storage placement: keep a second copy on the neighbour with the most room. A copy
        # that was on a failed satellite is no longer listed, so it is made again.
        if len(holders) < COPIES and not item['copying']:
            room = [name for name in neighbours if free[name] >= item['size_mb'] and name not in item['replicas']]
            if room:
                keeper = max(room, key=lambda name: (free[name], name))
                commands.append(_command('storage_placement', 'replicate', item['id'], to=keeper))
                free[keeper] -= item['size_mb']
                continue
        # Transmission control: no station in view. One holder forwards towards whoever
        # reaches the ground clearly sooner; the others keep their copy where it is.
        if holders[0] != me or item['copying']:
            continue
        mine = view['next_ground_contact_s']
        sooner = [name for name, other in neighbours.items() if other['next_ground_contact_s'] is not None
                  and free[name] >= item['size_mb'] and name not in item['replicas']
                  and (mine is None or other['next_ground_contact_s'] + SOONER_BY_S < mine)]
        if sooner:
            carrier = min(sooner, key=lambda name: (neighbours[name]['next_ground_contact_s'], name))
            commands.append(_command('transmission_control', 'send', item['id'], to=carrier))
            free[carrier] -= item['size_mb']
    return commands


class StandInOperatingFunctions:
    """The seat of digital_twin/contracts/sdc.py OperatingFunctions, filled by the rules above."""

    def decide(self, view):
        return decide(view)
