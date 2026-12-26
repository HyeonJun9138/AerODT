"""Pads and stands close and open again while the day runs, and every shared pad is kept free for take-off.

With the usual half of the shared pads in reserve no landing was ever refused in the measured days; with all of them in
reserve a landing on a shared pad waits as long as a departure is due there.
"""
SCHEDULE = 'real'
PHYSICAL = True
POLICY = {'psu': {'departure_fato_reserve_ratio': 1.}}
MINUTES = 10
EVERY_S, FOR_S = 90., 240.
closed, last = {}, [2]


def act(engine, now, note):
    """Every 90 s one more resource, each time at the next port, closes for 240 s."""
    operators, turn = engine.vertiport_operators, int((now-engine.opens_s)//EVERY_S)
    for (port, kind, name), until in list(closed.items()):
        if now >= until:
            del closed[port, kind, name]
            operators.set_operational_state(port, kind, name, 'available', now_s=now)
    if turn <= last[0]:
        return
    last[0] = turn
    ports = list(engine._vertiports)
    port, kind = ports[turn % len(ports)], ('fato', 'stand')[turn % 2]
    names = operators.resource_ids(port, kind)
    name = names[turn % len(names)]
    if len(names) > 1 and (port, kind, name) not in closed:
        operators.set_operational_state(port, kind, name, 'closed', now_s=now)
        closed[port, kind, name] = now+FOR_S
        note('closed', port, kind, name)
