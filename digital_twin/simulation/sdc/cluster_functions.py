"""Operating rules of the ISDC close cluster, for its representative missions (missions.py).

Four satellites with the roles the 운용 시나리오 viewer gives them: A images and keeps each
original, B keeps copy 1 and relays, C keeps copy 2, D is the one that talks to the ground.
Like the stand-in rules (standin_functions.py) they see nothing but one satellite's view, here
with the routes the run works out over the links that are up (SdcRun(routes=True)), and they
need no library. The rules are simple on purpose and are written out below.

    observation analysis  a scene is analysed as it comes in, one at a time. A scene of a
                          watched place shows its event and raises an alert (the stand-in scene
                          is a description, so the watch list stands in for what the image
                          selection AI would see); the alert is urgent unless told otherwise
    transmission control  what is kept and not yet on the ground goes to D: from A by way of B,
                          and round the links that are down when that way is cut. A sends a copy
                          of an original and keeps it, a relay hands on what it carries, D sends
                          it down while a station is in view. The run sends urgent data first
    storage placement     what has reached the ground stays in orbit on three satellites, the
                          original and two copies. A copy lost with a failed satellite is made
                          again on the next one in reach, by the holder nearest to it
"""
KEEP_BELOW_CLOUD = 0.6      # observation analysis: as the stand-in rules
HOLDERS = 3                 # storage placement: the original and two copies

IMAGING, RELAY, DOWNLINK = 'SAT-A', 'SAT-B', 'SAT-D'
KEEPERS = ('SAT-B', 'SAT-C', 'SAT-D', 'SAT-A')   # where copies go, in this order


def _command(function, name, data_id, **more):
    return {'function': function, 'command': name, 'data_id': data_id, **more}


def _next_hop(me, links, routes, reroute):
    """Where data for the ground go next: from A to B, from the others straight to D; when that
    link is down, the first hop of the route the run gives, unless told to wait for it."""
    preferred = RELAY if me == IMAGING else DOWNLINK
    if preferred in links:
        return preferred
    if reroute and DOWNLINK in routes:
        return routes[DOWNLINK][1]
    return None


def decide(view, watch=(), urgent=True, reroute=True, rereplicate=True):
    me = view['satellite']['id']
    links = {link['to']: link for link in view['links'] if link['available']}
    ground = sorted((link for link in links.values() if link['kind'] == 'ground'), key=lambda link: (link['loss'], link['to']))
    routes = view.get('routes') or {}
    commands, held = [], view['data']
    # Storage placement: release what was not selected.
    for item in held:
        if item['state'] == 'rejected' and not item['moving'] and not item['copying']:
            commands.append(_command('storage_placement', 'drop', item['id']))
    # Observation analysis: one scene at a time, oldest first.
    raw = [item for item in held if item['state'] == 'raw']
    if raw and not view['resources']['compute_busy']:
        scene = raw[0]
        cloud, event = scene['scene']['cloud_fraction'], scene['target_id'] in watch
        verdict = {'keep': event or cloud < KEEP_BELOW_CLOUD, 'cloud_fraction': cloud, 'objects': scene['scene']['objects']}
        if event:
            verdict['alert'] = 'urgent' if urgent else 'normal'
        commands.append(_command('observation_analysis', 'analyse', scene['id'], **verdict))
    for item in held:
        if item['state'] != 'kept' or item['moving'] or item['copying']:
            continue
        if not item['delivered']:
            # Transmission control.
            if me == DOWNLINK:
                if ground:
                    commands.append(_command('transmission_control', 'send', item['id'], to=ground[0]['to']))
                continue
            hop = _next_hop(me, links, routes, reroute)
            if hop is None:
                continue  # stored and carried until a way opens
            if me != IMAGING or item['priority'] == 'urgent':
                commands.append(_command('transmission_control', 'send', item['id'], to=hop))
            elif not item['replicas']:
                # The original stays here; once a copy is on its way the relays take it on, and if
                # the one carrying it fails it is no longer listed, so it is sent again.
                commands.append(_command('transmission_control', 'replicate', item['id'], to=hop))
            continue
        if not rereplicate:
            continue
        # Storage placement: keep what reached the ground on three living satellites.
        living = {me, *item['replicas']}
        keeper = next((name for name in KEEPERS if name not in living and name in routes), None)
        if len(living) >= HOLDERS or keeper is None:
            continue
        path = routes[keeper]
        # A holder on my way to it is nearer and makes the copy. Two holders both next to it
        # would both copy; the run keeps the first to arrive.
        if not any(hop in living for hop in path[1:-1]):
            commands.append(_command('storage_placement', 'replicate', item['id'], to=path[1]))
    return commands


class ClusterFunctions:
    """The seat of digital_twin/contracts/sdc.py OperatingFunctions, filled by the rules above.
    `watch`: target ids whose scenes show an event. `urgent`, `reroute` and `rereplicate` turn
    one rule off, to see what it was there for."""

    def __init__(self, watch=(), urgent=True, reroute=True, rereplicate=True):
        self.watch, self.urgent, self.reroute, self.rereplicate = frozenset(watch), urgent, reroute, rereplicate

    def decide(self, view):
        return decide(view, self.watch, self.urgent, self.reroute, self.rereplicate)
