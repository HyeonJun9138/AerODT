"""The writer of models/flight_scheduler.py: a timetable that was searched for, as the file of a day."""

STRICT_NUMBERS = True  # the text of the file is the answer
COMPARE_INPUTS = False

PORTS = ("VP001", "VP002", "VP003", "VP010", "여의도", "V-é")
NAMES = ("", " ", "서울", " 강남 역 ", "a,b", 'say "hi"', "line\nbreak", "cr\r\nlf", "\ufeffx", "\x00", "tab\tname", "é", "\U0001f681", " x ")
STATUS = ("ready", "", " ", " ready ", "cancelled", "arrival_unresolved", "READY", "보류")


PLAIN = dict(flight_plan_id='F', aircraft_id='A', aircraft_type_id='a4', seat_capacity=4, passenger_count=3, origin_vertiport_id='V',
             origin_vertiport_name='', destination_vertiport_id='W', destination_vertiport_name='', demand_hour=7, departure_stand_id='G1',
             departure_fato_id='F1', arrival_stand_id='G2', arrival_fato_id='F2', off_block_s=25200, lift_off_s=25380.4,
             departure_handoff_s=25400., touchdown_s=26000.25, in_block_s=26100, turnaround_complete_s=26700,
             departure_resource_wait_s=0., arrival_resource_wait_s=0., flight_status='ready')


def cases(rng, count):
    yield {}
    yield dict(flights=[])
    yield dict(flights=None, scenario_id=7, scenario_date=0)
    # halves in the last digit that is written, and numbers that only look like one
    for passengers, seats in ((1, 32), (5, 32), (3, 160), (7, 160), (3, 96), (2, 64), (1, 3), (2, 3), (9, 4)):
        yield dict(flights=[dict(PLAIN, passenger_count=passengers, seat_capacity=seats)])
    for wait in (.015, .045, .105, .125, .375, 1.115, 2.675, 1.005, .175, 1e-9, -.004, -0., 1e15 + .125, 12345.675, 5, 5.):
        yield dict(flights=[dict(PLAIN, departure_resource_wait_s=wait, arrival_resource_wait_s=-wait, off_block_s=wait, touchdown_s=wait + .11)])
    for wait in ('x', '', None, True, '1e2'):
        yield dict(flights=[dict(PLAIN, departure_resource_wait_s=wait)])
        yield dict(flights=[dict(PLAIN, arrival_resource_wait_s=wait)])
    while True:
        yield answer(rng)


def run(answer):
    from models import flight_scheduler
    if not answer:
        return flight_scheduler.COLUMNS, flight_scheduler.to_csv(answer)
    return flight_scheduler.to_csv(answer), answer


def answer(rng):
    """What the timetable search hands to the writer."""
    flights = []
    for index in range(rng.choice((0, 1, 3, 9))):
        off = rng.randrange(20000, 90000)
        seats = rng.choice((2, 4, 6, '4', 0, 4.7))
        flight = dict(flight_plan_id=f'F{index}', aircraft_id=rng.choice(('A1', 'A,2', 'A"3')), aircraft_type_id=rng.choice(('a4', '')),
                      seat_capacity=seats, passenger_count=rng.randrange(0, 5), origin_vertiport_id=rng.choice(PORTS), origin_vertiport_name=rng.choice((*NAMES, None)),
                      destination_vertiport_id=rng.choice(PORTS), destination_vertiport_name=rng.choice(NAMES), demand_hour=off // 3600,
                      departure_stand_id='G1', departure_fato_id=rng.choice(('F1', '', None)), arrival_stand_id=rng.choice(('G2', None)), arrival_fato_id='F2',
                      off_block_s=off + rng.choice((0, 0., .5, .25)), lift_off_s=off + rng.uniform(100, 300), departure_handoff_s=rng.choice((off + 240.5, None)),
                      touchdown_s=rng.choice((off + rng.uniform(500, 900), None)), in_block_s=rng.choice((off + 1000, None)),
                      turnaround_complete_s=rng.choice((off + 1700.25, None)), departure_resource_wait_s=rng.choice((0, 0., 12.345, 1e-3, ' 12.345 ')),
                      arrival_resource_wait_s=rng.uniform(0, 100), flight_status=rng.choice(STATUS),
                      route_path=rng.choice((None, [], ['a', 'b'], ['fato:여의도:F1', '지점 "2"', 'x,\ny\\'], ['\x01\u2028\U0001f681', 'z'])))
        if rng.random() < .3:
            flight['aircraft_asset_id'] = rng.choice(('kp2a', '', None))
        if rng.random() < .3:
            flight['required_departure_soc_pct'] = rng.choice((41.25, 96., 33.333333))
        if rng.random() < .05:
            del flight[rng.choice(tuple(flight))]
        flights.append(flight)
    given = dict(flights=flights, scenario_id=rng.choice(('', None, 'S1', 'S,"1"')), scenario_date=rng.choice(('', None, '2026-12-24')))
    for name in ('scenario_id', 'scenario_date', 'flights'):
        if rng.random() < .05:
            del given[name]
    if rng.random() < .05:
        given['flights'] = None
    return given
