"""mission/vertiport_sites.py: metres in a degree, the place of a pad, and the ports around a flight."""


def cases(rng, count):
    while True:
        latitude, longitude = rng.uniform(-80, 80), rng.uniform(-180, 180)
        fatos = [dict(id=f'F{i}', role=rng.choice(['takeoff', 'landing', 'both', None]), center_m=[rng.uniform(-90, 90), rng.choice([0, rng.uniform(-90, 90)])])
                 for i in range(rng.randint(1, 4))]
        ports = [dict(id=f'V{i}', name=rng.choice(['여의도', '잠실', '이름 없는 곳']), group=rng.choice(['가', '나', None]), platform_height_m=rng.choice([30, 12.5]),
                      latitude=latitude + rng.choice([0., rng.uniform(-.2, .2)]), longitude=longitude + rng.choice([0., rng.uniform(-.2, .2)]))
                 for i in range(rng.randint(2, 6))]
        yield (rng.choice([latitude, 37, 0, 90., -90.]), dict(latitude=latitude, longitude=longitude), fatos, rng.choice(['takeoff', 'landing']), ports,
               rng.randrange(len(ports)), rng.choice([None, rng.randrange(len(ports))]))


def run(case):
    from solutions.aam.flight_simulation.mission.vertiport_sites import fato_position, metres_per_degree, nearby_ports
    latitude, frame, fatos, role, ports, start, goal = case
    north, east = metres_per_degree(frame['latitude'])
    home = ports[start]
    around = nearby_ports(ports, home, lambda y, x: ((y - home['latitude'])*north, (x - home['longitude'])*east), None if goal is None else ports[goal])
    return metres_per_degree(latitude), fato_position(dict(layout=dict(frame=frame, fatos=fatos)), role), around
