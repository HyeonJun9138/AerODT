"""Scenario energy accounting. Does not grant clearance or modify native flight."""
from functools import lru_cache
import math

from digital_twin.model_library import flight_plan, ground_motion
from digital_twin.model_library.passenger_boarding import cabin_profile
from digital_twin.simulation.mission_phases import _bearing
from digital_twin.simulation.uam_energy import demand_kw
from digital_twin.simulation.route_clearance import vertical_landing_s


def record(engine, aircraft, now, kind):
    e = aircraft.energy
    flight = aircraft.flight or engine.flights.get(e.flight_id)
    if flight:
        engine._record(now, kind, flight, phase=aircraft.phase, energy=e.snapshot(),
                       vertiport=aircraft.vertiport, stand=aircraft.stand,
                       charger_id=(e.connection or {}).get('charger_id'))


@lru_cache(maxsize=256)
def _pad_vacate(points, speed, radius, early_release):
    """Seconds from touchdown to radial clearance on the planned gate-in path."""
    path, profile, _, duration = ground_motion.prepare(points, speed, ground_motion.TAXI_START_STOP_HOLD_S)
    if not early_release or not profile:
        return duration
    previous = 0.
    for i, point in enumerate(path[1:], 1):
        distance = flight_plan.haversine_m(path[0], point)
        if distance >= radius:
            marks = profile['distances_m']
            fraction = (radius - previous) / (distance - previous)
            return ground_motion.time_at_distance(profile, marks[i-1] + fraction * (marks[i] - marks[i-1]))
        previous = distance
    return duration


def _native_terminal_times(aircraft, pilot, landing, ground, height, rate, route_s):
    final = vertical_landing_s(height, rate)
    route = aircraft.route
    distance = flight_plan.haversine_m((aircraft.latitude, aircraft.longitude), landing.points[0][:2])
    close = distance <= max(.1, pilot['hover_capture_m'])
    guidance = (aircraft.telemetry.get('guidance') or {}).get('reason')
    if guidance != 'vertical_landing' and ground and len(ground.points) > 1:
        yaw = aircraft.heading or 0.
        if not close and route.descent_index is not None:
            inbound = route.phases[route.descent_index].points
            if len(inbound) > 1:
                yaw = _bearing(inbound[-2], inbound[-1])
        ground_yaw = _bearing(ground.points[0], ground.points[1])
        # RoutePilot slews the landing heading at ten degrees per second, then settles.
        final += abs(ground_motion.turn_delta(yaw, ground_yaw)) / 10. + pilot['hover_settle_s']
    if route.descent_index is None or aircraft.index < route.descent_index:
        return final, max(route_s, final)
    # Track-to-pad ETA assumes a constant approach speed. The native pilot first
    # captures a hover within its configured radius, with speed capped at gain*range.
    # This direct-to-pad estimate may overlap bay-return or intermediate legs already
    # in route_s, so use it as a lower bound, not as an additive time penalty.
    speed, gain = max(.1, pilot['approach_horizontal_speed_mps']), min(.10, pilot['approach_gain'])
    capture = max(.1, pilot['hover_capture_m'])
    slow_distance = min(distance, speed / gain)
    approach_s = (distance - slow_distance) / speed + math.log(max(1., slow_distance / capture)) / gain
    return final, max(route_s, approach_s + final)


def arrival_observation(engine, aircraft, remaining_s):
    """Forecast touchdown if cleared now, plus the cost of another second in a bay.

    The observed route ETA includes movement to/from a reserved bay but no
    stationary wait for permission. Only the PSU knows the proposed slot, so
    it adds that extra wait when comparing orders. Signed estimates retain
    differences between candidates whose predicted demand exceeds their charge.
    """
    profile = aircraft.energy.profile
    rate = 100.0 / (profile['capacity_kwh'] * 3600.0)
    load = aircraft.passengers
    hover_kw = demand_kw(profile, 'hold', 0., 0., 0., load)
    landing_kw = demand_kw(profile, 'landing', 0., 0., 0., load)
    route = aircraft.route
    landing = route.phases[route.landing_index]
    ground = next((p for p in route.phases[route.landing_index + 1:] if p.stage == 'gate_in'), None)
    vacate_s = (_pad_vacate(tuple(tuple(p[:2]) for p in ground.points), max(.1, ground.speed_mps),
                            engine.policy['psu']['pad_clear_radius_m'], engine.policy['psu']['release_pad_at_touchdown'])
                if ground else 0.)
    top = aircraft.altitude if aircraft.index == route.landing_index else landing.points[0][2]
    height = max(0., top - landing.points[-1][2])
    descent_rate = max(.1, min(engine.policy['pilot']['landing_rate_mps'], landing.speed_mps))
    final_s = height / descent_rate
    if engine.pilots and not aircraft.external:
        final_s, remaining_s = _native_terminal_times(
            aircraft, engine.policy['pilot'], landing, ground, height, descent_rate, remaining_s)
    landing_s = min(final_s, remaining_s)
    transit_s = 0.
    if (route.descent_index is not None and aircraft.index < route.descent_index
            and aircraft.phase not in ('hold', 'hold_return')):
        # The remaining time on approach is flown rotors-up. Only the time
        # still in the corridor accrues the transit power at the observed
        # speed, climb rate and tilt; a slow cruise is not treated as wingborne.
        descent = route.phases[route.descent_index]
        approach_s = sum(engine._phase_leg_etas(descent))
        transit_s = max(0., remaining_s - landing_s - approach_s)
    stage = route.phases[aircraft.index].stage
    transit_kw = demand_kw(profile, stage, aircraft.speed_mps, aircraft.climb_mps,
                           engine._tilt(aircraft), load)
    movement_kw_s = (transit_kw * transit_s + landing_kw * landing_s +
                     hover_kw * (remaining_s - landing_s - transit_s))
    return {'unimpeded_touchdown_soc_pct': aircraft.energy.soc_pct - movement_kw_s * rate,
            'hold_soc_pct_per_s': hover_kw * rate, 'final_descent_s': final_s,
            'pad_vacate_s': vacate_s, 'unimpeded_duration_s': remaining_s,
            'reserve_soc_pct': profile['low_pct'], 'critical_soc_pct': profile['critical_pct']}


def depart(engine, aircraft, flight, now):
    e = aircraft.energy
    if e.connection:
        record(engine, aircraft, now, 'charging_disconnected')
    e.connection, e.parked_at = None, None
    e.charge_state = 'disconnected'
    e.charge_power_kw = 0.0
    e.flight_id = flight['flight_id']
    e.flight_start_used, e.flight_start_deficit = e.used_kwh, e.deficit_kwh
    e.flight_start_charged, e.flight_start_grid = e.charged_kwh, e.grid_kwh
    e.warned.clear()
    e.last_sample_s, e.last_phase = now, None
    record(engine, aircraft, now, 'battery_flight_start')


def arrive(engine, aircraft, now):
    e = aircraft.energy
    # Manual ground handling owns explicit door/charging requests. A gate report
    # is not consent to start the fleet's automatic turnaround timer.
    e.parked_at, e.charge_state = (None, 'disconnected') if aircraft.external else (now, 'connecting')
    e.power_kw = e.charge_power_kw = 0.0
    record(engine, aircraft, now, 'battery_flight_end')


def usable_charger(engine, vertiport, stand, aircraft, now_s=None):
    """An authored charger at this gate, checked against the latest facility report."""
    monitor = engine.psu.resource_monitor
    owner = aircraft.aircraft_id
    flight = (aircraft.flight or {}).get('flight_id') or aircraft.energy.flight_id
    for charger in engine._layout(vertiport).get('chargers', ()):
        if charger.get('gate') != stand:
            continue
        if monitor is None:
            return charger
        state = monitor.resource(vertiport, 'charger', charger['id'], now_s)
        if (state and state.usable and state.occupant_id in (None, owner)
                and state.reservation_id in (None, owner, flight)):
            return charger
    return None


def _connection(engine, aircraft, charger=None):
    layout = engine._layout(aircraft.vertiport)
    if charger is None:
        charger = usable_charger(engine, aircraft.vertiport, aircraft.stand, aircraft, engine.time_s)
    gate = next((g for g in layout.get('gates', ()) if g['id'] == aircraft.stand), None)
    if not charger or not gate:
        return None
    # The socket is on the cabinet face toward this stand, not in its centre.
    x, y = charger['center_m']
    dx, dy = gate['center_m'][0]-x, gate['center_m'][1]-y
    side = layout.get('dimensions', {}).get('charger_size_m', 2)
    t = side/2/max(abs(dx), abs(dy), .01)
    lat, lon = flight_plan._local_to_global(layout['frame'], x+dx*t, y+dy*t)
    p = aircraft.energy.profile
    port = cabin_profile(aircraft.asset_id).get('charging_port', {})
    return {'charger_id': charger['id'], 'vertiport_id': aircraft.vertiport,
            'longitude_deg': lon, 'latitude_deg': lat,
            'altitude_m': engine._deck_height(aircraft.vertiport)+1.1,
            'port_forward_m': port.get('forward_m', 0.0), 'port_right_m': port.get('right_m', p['connector_right_m']),
            'port_height_m': port.get('height_m', p['connector_height_m'])}


def advance(engine, aircraft, now, seconds):
    e, p = aircraft.energy, aircraft.energy.profile
    prior = e.charge_state
    if aircraft.phase == 'parked' and e.parked_at is not None and not aircraft.external:
        eligible = e.parked_at+p['connect_delay_s']
        if aircraft.unloading:
            eligible = max(eligible, aircraft.unloading['from_s']+aircraft.unloading['duration_s'])
        still = aircraft.speed_mps <= .05
        # Do not call _stand_place here: it also plans a taxi route/heading.
        # A battery tick only needs the authored centre, not another A* search.
        layout = engine._layout(aircraft.vertiport)
        gate = next((g for g in layout.get('gates', ()) if g['id'] == aircraft.stand), None)
        point = flight_plan._local_to_global(layout['frame'], *gate['center_m']) if gate else None
        still = still and point is not None and flight_plan.haversine_m(point, (aircraft.latitude, aircraft.longitude)) <= 1
        still = still and abs(aircraft.altitude-engine._deck_height(aircraft.vertiport)) <= .5
        still = still and engine.psu._stands.occupant(aircraft.vertiport, aircraft.stand) == aircraft.aircraft_id
        if still and now >= eligible:
            charger = usable_charger(engine, aircraft.vertiport, aircraft.stand, aircraft, now)
            if e.connection and (not charger or charger['id'] != e.connection['charger_id']):
                record(engine, aircraft, now, 'charging_disconnected')
                e.connection = None
                e.power_kw = e.charge_power_kw = 0.
            if e.connection is None and charger:
                e.connection = _connection(engine, aircraft, charger)
                if e.connection:
                    e.charge_state = 'charging'
                    record(engine, aircraft, now, 'charging_connected')
            if e.connection:
                e.charge(min(seconds, max(0, now-eligible)))
                e.charge_state = 'complete' if e.soc_pct >= p['charge_target_pct']-1e-8 else 'charging'
                if prior != 'complete' and e.charge_state == 'complete':
                    record(engine, aircraft, now, 'charging_complete')
            else:
                e.charge_state = 'unavailable'
                if prior != 'unavailable':
                    record(engine, aircraft, now, 'charging_unavailable')
        else:
            e.connection = None
            e.charge_state = 'connecting'
            e.power_kw = e.charge_power_kw = 0.0
    else:
        e.power_kw = e.charge_power_kw = 0.0
        if aircraft.flight and not aircraft.failed:
            power = demand_kw(p, aircraft.phase, aircraft.speed_mps, aircraft.climb_mps,
                              engine._tilt(aircraft), aircraft.passengers)
            e.discharge(power, seconds)
    if aircraft.flight:
        for name, threshold in (('low', p['low_pct']), ('critical', p['critical_pct']), ('depleted', 0)):
            if e.soc_pct <= threshold and name not in e.warned:
                e.warned.add(name)
                record(engine, aircraft, now, 'battery_'+name)
    # Bounded telemetry, never per physics step; retained by OperationsHistory.
    if e.flight_id and (aircraft.phase != e.last_phase or
            (aircraft.flight or e.charge_state == 'charging') and now-e.last_sample_s >= p['sample_interval_s']):
        record(engine, aircraft, now, 'battery_sample')
        e.last_sample_s, e.last_phase = now, aircraft.phase
