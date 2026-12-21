"""Full decks, shared airspace and the selected alternative in the FM schedule."""
import pytest

from digital_twin.model_library import flight_schedule, network_slots, rotation_dispatch, rotation_estimate, schedule_planning
from user_application.uam_mission.turnaround_planning import GroundVisits
from digital_twin.model_library.vertiport_layout import generate_layout, validate_definition


def test_model_capacity_is_not_a_substitute_for_fitting_the_actual_deck():
    from digital_twin.model_library import aam_fleet, flight_plan
    specs = aam_fleet.catalog()
    assert set(specs) == {v["id"] for v in flight_plan.VISUAL_MODELS}
    assert "volocity" not in specs  # no native multi-flight binding
    rows = [dict(aircraft_id=f"{seats}-{n}", vertiport="A", stand=f"G{n}", seats=seats)
            for seats in (2, 4, 6) for n in range(16)]

    def assigned(origin, dest):
        layouts = {key: {"dimensions": {"vehicle_d_m": size}} for key, size in (("A", origin), ("B", dest))}
        return set(aam_fleet.assign(rows, layouts, [("A", "B")]).values())

    assert assigned(24, 24) == set(specs)
    assert assigned(16, 16) == set(specs) - {"nasa_quadrotor_rpm"}
    assert assigned(16, 12) == assigned(12, 16) == {k for k, v in specs.items() if v["extent_m"] <= 12}
    assert not assigned(9, 16)
    assert not aam_fleet.fits({"fatos": [dict(id="F1", tlof_radius_m=4)]}, "joby_s4", fato="F1")


def test_idle_fleet_identifies_only_range_limits_even_on_a_full_charge():
    # A cannot reach B. B has a short route but little initial charge and
    # no demand. C has no outgoing route. Only A is beyond battery range.
    def route(a, b, duration):
        leg = schedule_planning.apply_phase_floors(dict(cruise_s=duration))
        return [dict(leg, from_fato='F1', to_fato='F1',
                     route_path=[f'fato:{a}:F1', 'U', 'V', f'fato:{b}:F1'])]

    ports = {k: {} for k in 'ABC'}
    timings = {('A', 'B'): route('A', 'B', 5000), ('B', 'A'): route('B', 'A', 100)}
    network = network_slots.Network(ports, {}, timings, schedule_planning.defaults())
    aircraft = [dict(aircraft_id=k, vertiport=k, seats=4, asset_id='kp2a',
                     stand='G1', soc_pct=5. if k == 'B' else 100.) for k in ports]
    result = rotation_dispatch.optimize(network, fleet=aircraft, stands={k: ['G1'] for k in ports},
                                        demand=[], start_minutes=360, end_minutes=540, seed=42)
    assert result['summary']['range_limited_aircraft'] == {'A': 1}
    assert result['summary']['aircraft'] == 3 and not result['flights']


def test_six_seats_do_not_replace_the_native_controller_or_erase_the_hover_margin():
    leg = schedule_planning.apply_phase_floors(dict(cruise_s=70.))
    shape = (1., 1., 4., 5., 1.)
    def estimate(seats, model):
        return rotation_estimate.estimate(leg, shape, {}, {}, seats, model)
    quad = estimate(6, 'quad_tilt1600')
    regular = estimate(6, 'amvlab_tilt8')
    assert quad["air_s"] == estimate(2, 'quad_tilt1600')["air_s"]
    assert quad["air_s"] != regular["air_s"]
    assert quad["energy_kwh"] > regular["energy_kwh"]
    assert quad["contingency_pct"] > 5
    for load in range(1, 7):
        threshold, used = rotation_estimate.loaded_cost(quad, 6, load)
        assert threshold - 100 * used / 200 >= 25
    assert rotation_estimate.loaded_cost(quad, 6, 6)[0] == pytest.approx(quad["required_pct"])
    expensive = dict(quad, energy_kwh=154.)
    assert rotation_estimate.loaded_cost(expensive, 6, 6)[0] > 100


def test_a_carrier_is_held_through_return_and_released_on_rollback():
    book = network_slots.ResourceBook()
    out = (('carrier_pool', 'A', ('K1', 'K2')), 0, 240)
    arrival = (('carrier_pool', 'A', ('K1',)), 90, 230)
    first, slots = book.find(0, (out,), 0)
    book.reserve(first, slots)
    second, other = book.find(10, (out,), 10)
    book.reserve(second, other)
    assert slots != other
    assert book.find(10, (arrival,), 149) is None
    assert book.find(10, (arrival,), 150)[0] == 150
    book.undo(first, slots)
    assert book.find(10, (arrival,), 10)[0] == 10
    assert book.audit()['carrier'] == 1


def test_shift_for_a_carrier_rechecks_the_whole_path_before_commit():
    book = network_slots.ResourceBook()
    book.reserve(100, [(('carrier', 'A', 'K1'), 0, 220)])
    book.reserve(325, [(('taxi', 'A', 'G1', 'J1'), 0, 30)])
    specs = [(('taxi', 'A', 'G1', 'J1'), 0, 20), (('carrier_pool', 'A', ('K1',)), 0, 250)]
    assert book.find(100, specs, 354) is None
    assert book.find(100, specs, 355)[0] == 355
    assert book.find(100, [(('carrier_pool', 'B', ('K1',)), 0, 100)], 100)[0] == 100
    assert book.audit() == {'carrier': 1, 'taxi': 1}


def fixture(pairs, *, duration=70, charge=100., passengers=4, limits=None, spread=False, native=False, shared=True):
    ports = sorted(set(''.join(pairs)))
    definition = validate_definition(dict(name='여의도', latitude=37.51, longitude=126.9,
                                         heading_deg=0, gates=3, platform_height_m=20,
                                         fatos=[dict(role='both')]))
    layouts = {p: generate_layout(definition) for p in ports}
    fleet = [dict(aircraft_id=p+'1', vertiport=p, seats=4, stand='G1', soc_pct=charge) for p in ports]
    legs = schedule_planning.apply_phase_floors(dict(cruise_s=100., turnaround_s=350.))
    timings = {(a, b): [dict(legs, from_fato='F1', to_fato='F1',
                              route_path=[f'fato:{a}:F1', 'U', 'V', f'fato:{b}:F1'])] for a,b in pairs}
    network = dict(nodes=[dict(id='U', latitude=37.55, longitude=126.9),
                          dict(id='V', latitude=37.57, longitude=126.92)])
    if not shared:
        for a, b in pairs:
            for n in network['nodes'][:2]:
                network['nodes'].append(dict(n, id=a + n['id']))
            timings[a, b][0]['route_path'][1:3] = [a+'U', a+'V']
    model = network_slots.Network(layouts, network, timings, schedule_planning.defaults(),
                                  visits=GroundVisits(layouts) if native else None)
    return rotation_dispatch.optimize(model, fleet=fleet, stands={p:['G1'] for p in ports},
        demand=[{'from':a,'to':b,'hour':23,'passengers':passengers} for a,b in pairs],
        start_minutes=23*60, end_minutes=(23*60+duration)%1440, seed=42,
        passenger_limits=limits, demand_release='spread' if spread else 'hour_start')


def test_native_full_decks_only_commit_exchanges_the_psu_can_admit_together():
    # Two idle aircraft cannot wait for each other's gate release if a
    # single shared corridor requires hundreds of seconds between them.
    blocked = fixture(['AB', 'BA'], native=True)
    assert not blocked['flights']
    assert not any(blocked['summary']['optimization']['reservations'].values())
    exchange = fixture(['AB', 'BA'], native=True, shared=False)
    first, second = exchange['flights']
    assert first['off_block_s'] == second['off_block_s']
    assert exchange['summary']['coordinated_departure_groups'] == 1


def test_avoid_an_exchange_when_the_reverse_flight_can_open_a_gate():
    paths = {'A': ['B'], 'B': ['A']}
    free = {'A': {'G3': 0}, 'B': {}}
    assert list(rotation_dispatch._cycles('A', paths, free, 6)) == []
    assert list(rotation_dispatch._cycles('B', paths, free, 6)) == [(('B',), 'A')]


def test_calibration_respects_authored_time_and_prices_the_flown_airframe():
    leg = schedule_planning.apply_phase_floors(dict(cruise_s=700.))
    shape = (1., 1., 4., 2., 0.)
    estimate = rotation_estimate.estimate(leg, shape, {}, {}, 6)
    assert sum(estimate[k] for k in ('takeoff_s', 'air_s', 'landing_s')) >= sum(
        leg[k] for k in ('takeoff_s', 'air_s', 'landing_s'))
    required = [rotation_estimate.loaded_cost(estimate, 6, n)[0] for n in range(7)]
    assert all(a < b for a, b in zip(required, required[1:]))
    assert required[-1] == pytest.approx(estimate['required_pct'])
    assert rotation_estimate.loaded_cost(estimate, 30, 30)[0] > required[-1]
    assert rotation_estimate.geometry(('bad', 'route'), {}) is None


@pytest.mark.parametrize("seats, capacity, buffer", [(2, 110, 3), (4, 150, 6), (6, 200, 5)])
def test_charge_for_prediction_error_only_to_the_target_without_spending_the_buffer(seats, capacity, buffer):
    # A full cabin uses the stated energy. Add uncertainty to the dispatch
    # threshold, not to consumption, and never clip the mandatory reserve.
    for nominal, expected in [(80, 80 + buffer), (94, 95), (98, 98), (102, 102)]:
        cost = capacity * (nominal - 20) / 100
        needed, used = rotation_estimate.loaded_cost(dict(energy_kwh=cost, fixed_kwh=1), seats, seats)
        assert needed == pytest.approx(expected)
        assert used == pytest.approx(cost)


def test_transaction_rolls_back_and_can_insert_before_a_future_use():
    book = network_slots.ResourceBook()
    path = [(('taxi', 'A', 'J1', 'J2'), 10, 32), (('air', 'U', 'V'), 90, 110)]
    book.reserve(30, path)
    assert book.earliest(0, path, 300) == 0
    assert book.earliest(25, path, 300) == 52
    assert book.earliest(25, path, 51) is None
    book.undo(30, path)
    assert book.earliest(25, path, 300) == 25


def test_crossing_without_a_shared_waypoint_is_detected_in_both_directions():
    points = dict(A=(0., 0.), B=(2., 2.), C=(0., 1.), D=(2., 0.))
    result = network_slots.crossings([('A','B'),('C','D'),('B','A')], points)
    assert result['A','B'][0][0] == result['C','D'][0][0]
    assert result['A','B'][0][1] == pytest.approx(1/3)
    assert result['B','A'][0][1] == pytest.approx(2/3)


@pytest.mark.parametrize('pairs', [['AB','BA'], ['AB','BC','CA'], ['AB','BC','CD','DA']])
def test_full_decks_reserve_a_whole_cycle_and_stagger_shared_links(pairs):
    answer = fixture(pairs)
    flights, summary = answer['flights'], answer['summary']
    assert len(flights) == summary['ready_flights'] == len(pairs)
    assert all(f['arrival_stand_id']=='G1' and f['turnaround_complete_s'] <= summary['end_seconds']
               and f['passenger_count'] == 4 for f in flights)
    assert sorted(f['off_block_s'] for f in flights) == [f['off_block_s'] for f in flights]
    assert all(y['off_block_s']-x['off_block_s'] >= 400 for x,y in zip(flights,flights[1:]))
    counts = summary['optimization']['reservations']
    assert counts['taxi'] and counts['junction'] and counts['air'] and counts['waypoint']
    assert summary['ready_flights'] == max(s['flights'] for s in summary['optimization']['trials'])
    assert summary['fato_slot_reservations'] == len(pairs)*2
    assert summary['unresolved_flights'] == 0
    assert flight_schedule.READY_STATUS == flights[0]['flight_status']
    assert answer == fixture(pairs)


def test_rejects_unclosed_rotations_energy_quota_and_curfew():
    assert not fixture(['AB','BC'])['flights']
    for options in (dict(charge=5), dict(limits={23:1}), dict(duration=10)):
        answer = fixture(['AB','BA'], **options)
        assert answer['flights'] == []
        assert not any(answer['summary']['optimization']['reservations'].values())
        assert sum(r['unserved_passengers'] for r in answer['demand_review']) == 8


def test_empty_battery_at_an_unpowered_stand_is_a_rejection_not_a_charge_delay():
    answer = fixture(['AB','BA'], charge=5.)
    assert answer['summary']['energy_rejected_options'] > 0
    assert answer['summary']['energy_wait_seconds_total'] == 0
    assert all('필요 출발 잔량 미확보' in r['reasons'] for r in answer['demand_review'])


def test_opposing_taxi_paths_and_crossing_times_share_the_same_calendar():
    book = network_slots.ResourceBook()
    path = [(('taxi', 'A', 'J1', 'J2'), 11, 19), (('junction', 'A', 'J2'), 15, 27)]
    book.reserve(40, path)
    assert book.earliest(30, [(path[0][0], 15, 23)], 50) == 44
    assert book.earliest(30, [(path[1][0], 25, 37)], 60) == 42
    # A different terminal owns its own J2.
    assert book.earliest(30, [(('junction', 'B', 'J2'), 25, 37)], 60) == 30


def test_quota_and_release_are_respected_even_across_midnight():
    answer = fixture(['AB','BA'], limits={23:5})
    assert sum(f['passenger_count'] for f in answer['flights']) == 5
    spread = fixture(['AB','BA'], spread=True, passengers=90)
    assert spread['flights']
    assert all(f['demand_ready_s'] <= f['off_block_s'] < 86400 for f in spread['flights'])
    assert spread['summary']['carried_passengers'] + spread['summary']['unserved_passengers'] == 180
