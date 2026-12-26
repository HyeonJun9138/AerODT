"""vehicle_twin/flight_record.py: the columns, samples of made-up flights, and their figures.

Whole recorded flights are in the case file of flight_worker.py.
"""
import math
import random

COMMAS = True

COMPARE_INPUTS = False
STAGES = ('depart_wait', 'climb', 'depart_hover', 'rotor_climb', 'conversion', 'route_cruise', 'recover', 'rotor_descent', 'pad_approach', 'arrival_hover', 'land')
MEASURED = ('landing_pad_error_m', 'building_clearance_m', 'pad_overshoot_m', 'required_ah', 'available_ah', 'parked_pad_error_m', 'landing_reserve_w',
            'landing_settled_s')


def cases(rng, count):
    yield 'words',
    yield 'last_stage', [[], ['climb'], ['failed'], ['climb', 'land', 'complete'], ['climb', 'failed'], ['complete', 'climb', 'failed', 'complete']]
    while True:
        if rng.random() < .3:
            yield 'readers', rng.randrange(1 << 30), rng.choice(['whole', 'whole', 'kfds', 'waiting'])
        else:
            yield ('record', rng.randrange(1 << 30), rng.choice([0, 1, 2, 5, 40, 150]), rng.choice(['whole', 'whole', 'kfds']), rng.choice([1600., 9.5, 1234.5]),
                   rng.choice([None, .08, .5, .04]), rng.choice([None, None, 'complete', 'failed']))


def a_number(rng, size):
    """Now and then one that lies between two roundings, none at all or zero with a sign."""
    kind = rng.random()
    if kind < .06:
        return round(rng.uniform(-size, size), 2) + .005
    if kind < .08:
        return rng.choice([0., -0., math.nan, 3])
    return rng.uniform(-size, size)


def a_state(rng, now, stage, near, kind):
    """What a flight reports, as far as a record reads it."""
    number = lambda size: a_number(rng, size)
    several = lambda count, size: [number(size) for _ in range(count)]
    drives = []
    for _ in range(4):
        drive = dict(target_rpm=number(3000), target_thrust_n=number(5000), duty=rng.random(), current_a=number(400), limited=rng.random() < .3, rpm=number(3000),
                     thrust_n=rng.uniform(0, 6000), blade_deg=number(20), axial_inflow_mps=number(30), hub_agl_m=number(300), ground_force_n=number(20))
        if rng.random() < .1:
            drive.update(hub_agl_m=None, axial_inflow_mps=None)
            del drive['ground_force_n']
        drives.append(drive)
    battery = dict(soc_pct=rng.uniform(5, 100), voltage_v=number(800), current_a=number(900), power_w=rng.uniform(-3e4, 9e5), cell_v=number(4.2), cell_ocv_v=number(4.2))
    if kind == 'kfds':
        for key in ('cell_v', 'cell_ocv_v'):
            battery[key] = rng.choice([None, 3.7])
    else:
        battery.update(cutoff_v=number(3), cell_temperature_c=number(60))
    if rng.random() < .3:
        battery['discharge_limit_w'] = number(9e5)
    control = {key: number(40) for key in ('roll_ref_deg', 'pitch_ref_deg', 'heading_ref_deg', 'climb_ref_mps', 'speed_ref_mps', 'tilt_ref_deg', 'residual')}
    if rng.random() < .5:
        control['sideslip_ref_deg'] = rng.choice([None, number(9)])
    if kind != 'waiting' and rng.random() < .9:
        control.update(torque_ref_nm=tuple(several(3, 9000)), force_ref_n=several(3, 30000), rotor_fraction=[rng.random() for _ in range(4)])
    height, wind = near['height'] + rng.uniform(-9, 9), several(3, 15)
    mission = dict(test_phase=stage)
    if rng.random() < .9:
        mission['height_ref_m'] = rng.choice([None, near['height'], number(300)])
    return dict(time_s=now, altitude_m=height, north_m=near['north'], east_m=near['east'], north_mps=number(60), east_mps=number(60), climb_mps=number(5),
                heading_deg=rng.uniform(0, 360), roll_deg=number(30), pitch_deg=number(20), airspeed_mps=rng.choice([number(70), number(12)]), grounded=False,
                sensors=dict(imu=dict(specific_force_mps2=several(3, 12))), mission=mission,
                vdt=dict(control=control, drives=drives, battery=battery, rates_deg_s=several(3, 20), tilt_from_vertical_deg=several(2, 90),
                         tilt_target_from_vertical_deg=tuple(several(2, 90)), tilt_rate_deg_s=several(2, 9), surface_deg=several(3, 25), surface_cmd_deg=several(3, 25),
                         wind=dict(ned_mps=wind, up_mps=-wind[2], speed_mps=number(20), from_deg=rng.uniform(0, 360)),
                         aero=dict(alpha_deg=number(20), beta_deg=number(20), qbar_pa=number(3000), lift_n=number(20000), drag_n=number(4000))))


def run(case):
    from solutions.aam.aircraft_analysis.vehicle_twin import flight_record as module
    kind, *given = case
    if kind == 'words':
        return ([tuple(column[:7]) for column in module.COLUMNS], module.column_catalog(), module.metric_catalog(), module.METRIC_GROUPS, module.GROUPS, module.STAGES,
                module.FAILURES, module.SAMPLE_S)
    if kind == 'last_stage':
        return [module.last_flight_stage([dict(id=stage) for stage in stages]) for stages in given[0]]
    rng = random.Random(given[0])
    near = dict(north=0., east=0., height=0.)
    if kind == 'readers':
        state = a_state(rng, 3.25, 'climb', near, given[1])
        number = lambda value: None if value is None or math.isnan(value) else float(value)  # a row keeps neither
        return [number(column[-1](state)) if column[-1] is not None else None for column in module.COLUMNS]
    _, count, pack, mass, interval, end = given
    record = module.FlightRecord(mass) if interval is None else module.FlightRecord(mass, interval)
    now, answers, stage = rng.choice([0., .04, 7.]), [], rng.randrange(3)
    for _ in range(count):
        if rng.random() < .12:
            stage = min(stage + 1, len(STAGES) - 1) if rng.random() < .8 else rng.randrange(len(STAGES))
        near.update(north=near['north'] + rng.uniform(-3, 3), east=near['east'] + rng.uniform(-3, 3), height=max(0., near['height'] + rng.uniform(-3, 5)))
        if rng.random() < .03:
            record.next_s = now  # the wind was changed
        record.sample(a_state(rng, now, STAGES[stage], near, pack))
        now += rng.choice([.04, .04, .04, .08, 0., .3])
        answers.append((len(record.rows), record.next_s))
    if end:
        record.sample(a_state(rng, now, end, near, pack))
    mission = dict(test_phase=end or STAGES[stage], metrics={name: rng.uniform(0, 30) for name in MEASURED if rng.random() < .6},
                   failure_reason=rng.choice([None, 'pad_miss', 'diverged', 'unheard']), failed_stage=rng.choice([None, 'climb']))
    result = record.result(dict(mission=mission), rng.choice([None, dict(index=3, wind=dict(speed_mps=3))]))
    return answers, result, record.series('altitude_m'), record.track, record.mass_kg, record.interval_s
