import math

from engine.simulation.holding_queue import HoldingQueue,positions,fato_positions,relative,nearby

ANCHOR=(37.5,127.,330.)
INBOUND=(37.51,127.,330.)


def reserve(q,owner):
    return q.reserve(owner,'VP',positions(ANCHOR,INBOUND),ANCHOR,0,120,45,lambda p:True)


def test_bays_are_fixed_off_route_and_fill_upward_before_moving_farther_away():
    q=HoldingQueue()
    rows=[reserve(q,str(i)) for i in range(12)]
    assert len({r['target'] for r in rows})==12
    assert all(abs(relative(ANCHOR,r['target'])[1])>=239 for r in rows)
    assert [r['target'][2] for r in rows]==[330]*6+[450]*6
    for i,a in enumerate(rows):
        assert all(not nearby(a['target'],b['target'],120,45) for b in rows[i+1:])


def test_repeat_request_keeps_assignment_and_release_reuses_the_same_bay():
    q=HoldingQueue();a=reserve(q,'a');b=reserve(q,'b')
    assert reserve(q,'a') is a
    a['state']='returning'
    assert reserve(q,'c')['target']!=a['target']
    q.release('a')
    assert reserve(q,'d')['target']==a['target']


def test_other_entry_cannot_reserve_the_same_physical_bay():
    q=HoldingQueue();a=reserve(q,'a')
    assert q.reserve('b','OTHER',[('different',a['target'])],ANCHOR,1,120,45,lambda p:True) is None


def test_unknown_or_rejected_airspace_is_not_allocated():
    q=HoldingQueue()
    assert q.reserve('a','VP',positions(ANCHOR,INBOUND),ANCHOR,0,120,45,lambda p:False) is None


def test_survey_order_uses_current_rank_and_keeps_live_occupancy_outside_the_geometry_cache():
    pad, entry, rejoin = (37., 127., 100.), (37.01, 127., 100.), (37.002, 127., 100.)
    # Two places around the pad are open: 10 m north of it, 110 m high, and 20 m east of it, 115 m high.
    open_places = {(10., 0.): 110., (0., 20.): 115.}
    surveyed = []

    def floor(latitude, longitude, radius, open_ground_margin_m=None):
        surveyed.append((latitude, longitude))
        if open_ground_margin_m is None:
            return 0.  # Nothing stands on the way there.
        north, east, _ = relative(pad, (latitude, longitude, 0.))
        return next((height for (x, y), height in open_places.items() if math.hypot(north - x, east - y) < 1.), math.inf)

    q = HoldingQueue()

    def options(rank):
        return list(q.surveyed_candidates("V", "F", pad, entry, rejoin, rank, 10., 20., 3., floor))

    def shown(choice):
        name, place = choice
        return name, tuple(round(value, 6) for value in relative(pad, place)[:2]), place[2]

    first = options(1)
    assert [shown(choice) for choice in first] == [("Q1-R1-000", (10., 0.), 110.), ("Q1-R2-090", (0., 20.), 115.)]
    asked = len(surveyed)
    assert options(1) == first and len(surveyed) == asked, "the ground does not move: it is surveyed once"
    assert shown(options(2)[0]) == ("Q2-R2-090", (0., 20.), 120.)
    assert shown(options(7)[0]) == ("Q7-R2-090", (0., 20.), 160.)
    assert q.reserve("A", "V", first, ANCHOR, 0., 120., 45., lambda p: True)["target"] == first[0][1]
    assert options(1) == first, "the survey does not know who waits where"
    assert q.conflicts(first[0][1], ANCHOR, 120., 45., ["A"])
    q.release("A")
    assert not q.conflicts(first[0][1], ANCHOR, 120., 45., ["A"])


def test_surveyed_bays_preserve_approach_and_separate_following_landing():
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    class Buildings:
        tower=None
        def top_agl(self,lat,lon,radius):
            import math
            if self.tower and math.hypot(*relative(self.tower,(lat,lon,0))[:2])<radius:
                return 400.
            return 0.
    building=Buildings()
    schedule=schedule_of(row('F','A','VP1','VP2','06:30:00'),
        row('G','B','VP1','VP2','06:31:00',stand='G3',arrival_stand='G4',touchdown='07:01:00'))
    def engine():
        return ScenarioEngine(schedule,vertiports=VERTIPORTS,network=NETWORK,
                              obstacles=building,elevation=lambda lon,lat:0.)
    e=engine()
    try:
        f=e.flights['F'];route=e.route(f)
        first=next(e._queue_candidates(e.aircraft['A'],flight=f,route=route))[1]
        rejoin=route.phases[route.landing_index].points[0]
        # The tower is between a previously admissible bay and the pad.
        building.tower=tuple(.7*a+.3*b for a,b in zip(first,rejoin))
    finally:e.close()
    e=engine()
    try:
        reservations=[]
        for owner,airframe in [('F','A'),('G','B')]:
            f=e.flights[owner];route=e.route(f)
            flown,claim,_=e._build_waiting_route(e.aircraft[airframe],f,route,e.time_s)
            descent=flown.phases[flown.descent_index]
            leg=descent.detail['psu_bay_leg']
            assert descent.points[leg+1]==claim['target'] and descent.points[leg+2]==claim['rejoin']
            assert descent.points[:leg+1]+descent.points[leg+2:]==route.phases[route.descent_index].points
            assert e._holding_leg_clear(descent.points[leg],claim['target'])
            assert e._holding_leg_clear(claim['rejoin'],claim['target'])
            if first[:2]==claim['target'][:2]:
                assert claim['target'][2]>=445. and claim['rejoin'][2]>=445.
            reservations.append(claim)
        lead,follow=reservations
        assert '/Q1-R1-' in lead['slot'] and '/Q2-R2-' in follow['slot']
        assert not nearby(lead['target'],follow['target'],120.,45.)
    finally:e.close()


def test_an_arrival_goes_back_over_its_lane_where_roofs_block_the_straight_way_to_the_pad():
    """Tall blocks behind the pad do not stand below the approach. A bay beside them is still good: the way back from there
    leads over the last stretch of the lane, and such a bay is given only when all others are taken."""
    import math
    from types import SimpleNamespace
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of, row, VERTIPORTS, NETWORK

    class Buildings:
        blocks = []
        def top_agl(self, lat, lon, radius):
            return max([0.] + [260. for block in self.blocks
                               if math.hypot(*relative(block, (lat, lon, 0.))[:2]) < radius])
    buildings = Buildings()

    def engine():
        built = ScenarioEngine(schedule_of(row('F', 'A', 'VP1', 'VP2', '06:30:00')), vertiports=VERTIPORTS, network=NETWORK,
                               obstacles=buildings, elevation=lambda lon, lat: 0.)
        built.pilots = SimpleNamespace(flown_way=lambda *asked: None, close=lambda: None)  # shared decks: arrivals keep a lane
        return built

    def places(built):
        flight = built.flights['F']
        route = built.route(flight)
        return route, [place for _, place in built._queue_candidates(built.aircraft['A'], flight=flight, route=route)]

    e = engine()
    route, open_field = places(e)
    descent, pad = route.phases[route.descent_index], route.phases[route.landing_index].points[0]
    lane_end = descent.points[-2]
    assert descent.points[-1] == pad and 350. < math.hypot(*relative(pad, lane_end)[:2]) < 550.
    e.close()

    # 230 m from the pad, straight behind it and to both sides: outside the strip below the approach.
    north, east, _ = relative(pad, descent.points[0])
    along = math.atan2(east, north)
    def beside(turn_deg, metres):
        angle = along + math.radians(turn_deg)
        return (pad[0] + metres * math.cos(angle) / 111320.,
                pad[1] + metres * math.sin(angle) / (111320. * math.cos(math.radians(pad[0]))), 0.)
    buildings.blocks = [beside(turn, 230.) for turn in (180., 130., -130.)]
    e = engine()
    try:
        route, among_blocks = places(e)
        assert route.phases[route.landing_index].points[0] == pad, "the approach does not pass over them"
        aircraft, flight, waiting = e.aircraft['A'], e.flights['F'], e.psu.waiting
        straight = [place for place in among_blocks if e._holding_leg_clear(pad, place)]
        assert 0 < len(straight) < len(among_blocks), "some are cut off from the pad"
        assert among_blocks[:len(straight)] == straight, "those from which it flies straight come first"
        assert all(e._holding_leg_clear(lane_end, place) for place in among_blocks[len(straight):])

        flown, claim, _ = e._build_waiting_route(aircraft, flight, route, e.time_s)
        points, leg = flown.phases[flown.descent_index].points, flown.phases[flown.descent_index].detail['psu_bay_leg']
        assert claim['target'] == straight[0] and claim['rejoin'] == pad
        assert points[leg + 1:] == [straight[0], pad]
        waiting.release('F')

        for at, place in enumerate(straight):  # others wait in all of them
            assert waiting.reserve(f'other {at}', 'VP2', [(f'S{at}', place)], pad, 0., 1., 1., lambda point: True)
        flown, claim, _ = e._build_waiting_route(aircraft, flight, route, e.time_s)
        points, leg = flown.phases[flown.descent_index].points, flown.phases[flown.descent_index].detail['psu_bay_leg']
        assert claim['rejoin'] == flown.phases[flown.descent_index].detail['psu_rejoin'] == lane_end
        assert points[leg + 1:] == [claim['target'], lane_end, pad]
        assert flown.phases[flown.descent_index].duration_s > route.phases[route.descent_index].duration_s
        again, kept, fresh = e._build_waiting_route(aircraft, flight, route, e.time_s)
        assert not fresh and kept['target'] == claim['target'] and again.phases[again.descent_index].points == points
    finally:
        e.close()


def test_incomplete_survey_keeps_aircraft_at_stand_without_a_hold_claim():
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    class Uncovered:
        def top_agl(self,lat,lon,radius):
            return None
    e=ScenarioEngine(schedule_of(row('F','A','VP1','VP2','06:30:00')),
        vertiports=VERTIPORTS,network=NETWORK,elevation=lambda lon,lat:0.,obstacles=Uncovered())
    try:
        a=e.aircraft['A'];a.flight=e.flights['F'];a.route=e.route(a.flight)
        pose=(a.latitude,a.longitude,a.altitude)
        assert not e._prepare_waiting_route(a,e.time_s)
        assert a.instruction['action']=='departure_wait' and not e.psu.waiting.reservations
        assert (a.latitude,a.longitude,a.altitude)==pose
        assert not e._holding_leg_clear(ANCHOR,INBOUND)
    finally:e.close()


def test_fato_queue_levels_follow_live_rank_in_ten_metre_steps():
    first=list(fato_positions(ANCHOR,1));third=list(fato_positions(ANCHOR,3))
    assert len(first)==len(third)==8
    assert {point[2] for _,point in first}=={ANCHOR[2]+10}
    assert {point[2] for _,point in third}=={ANCHOR[2]+30}
    q=HoldingQueue();r=q.reserve('A','VP',first,ANCHOR,0,120,45,lambda p:True)
    moved=q.retarget('A','VP',third,ANCHOR,1,120,45,lambda p:True)
    assert moved is r and moved['target'][2]==ANCHOR[2]+30
    assert moved['previous_target'][2]==ANCHOR[2]+10 and moved['state']=='moving'


def test_fato_queue_rank_reorders_from_live_remaining_eta():
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    e=ScenarioEngine(schedule_of(row('F','A','VP1','VP2','06:30:00'),
        row('G','B','VP1','VP2','06:31:00',stand='G3',arrival_stand='G4')),
        vertiports=VERTIPORTS,network=NETWORK,elevation=lambda lon,lat:0)
    try:
        remaining={'A':40.,'B':80.}
        for aircraft,flight in zip(e.aircraft.values(),e.flights.values()):
            aircraft.flight=flight;aircraft.route=e.route(flight);aircraft.phase='cruise'
            aircraft.clearance=e.psu.request_arrival(flight_id=flight['flight_id'],vertiport='VP2',
                fato='F2',stand=flight['arrival_stand'],earliest_s=e.time_s+remaining[aircraft.aircraft_id],
                now_s=e.time_s,stands=e._stands_of('VP2'),defer_stand=True)
        e._compute_remaining_native=lambda aircraft,include_queue=False:remaining[aircraft.aircraft_id]
        a,b=e.aircraft.values();anchor=e._queue_anchor(a)
        assert e._arrival_queue_rank(a)==1 and e._arrival_queue_rank(b)==2
        assert next(e._queue_candidates(a))[1][2]==anchor[2]+10
        assert next(e._queue_candidates(b))[1][2]==anchor[2]+20
        remaining.update(A=90.,B=30.)
        assert e._arrival_queue_rank(a)==2 and e._arrival_queue_rank(b)==1
    finally:e.close()


def test_transfer_cannot_cross_parked_or_moving_airborne_traffic():
    q=HoldingQueue();r=reserve(q,'a')
    middle=tuple((a+b)/2 for a,b in zip(ANCHOR,r['target']))
    assert not q.transfer_clear('a',ANCHOR,r['target'],[dict(owner='b',position=middle)],120,45,35)


def test_existing_close_pair_can_separate_laterally_but_not_cross_each_other():
    q=HoldingQueue();target=reserve(q,'a')['target']
    other=(ANCHOR[0]+10/111320,ANCHOR[1],ANCHOR[2])
    observations=[dict(owner='b',position=other)]
    assert q.transfer_clear('a',ANCHOR,target,observations,120,45,35)
    assert not q.transfer_clear('a',ANCHOR,(ANCHOR[0]+240/111320,ANCHOR[1],ANCHOR[2]),observations,120,45,35)


def test_moving_reservation_serializes_crossing_transfers():
    q=HoldingQueue();r=reserve(q,'b');r.update(state='moving',move_start=ANCHOR)
    start=(ANCHOR[0]-.003,ANCHOR[1]+.002,ANCHOR[2])
    end=(ANCHOR[0]+.003,ANCHOR[1]+.002,ANCHOR[2])
    assert not q.transfer_clear('a',start,end,[dict(owner='b',position=ANCHOR)],120,45,35)


def test_upper_bay_can_return_without_descending_through_lower_bay():
    q=HoldingQueue()
    rows=[reserve(q,str(i)) for i in range(7)]
    upper=rows[-1]
    assert q.transfer_clear('6',upper['target'],ANCHOR,
        [dict(owner='0',position=rows[0]['target'])],120,45,35)


def test_queue_forecast_cannot_toggle_the_physical_final_gate():
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    e=ScenarioEngine(schedule_of(row('F','A','VP1','VP2','06:30:00')),
        vertiports=VERTIPORTS,network=NETWORK,elevation=lambda lon,lat:0)
    try:
        a=e.aircraft['A'];a.flight=e.flights['F'];a.route=e.route(a.flight)
        a.index=a.route.landing_index-1
        a.latitude,a.longitude,a.altitude=a.route.phases[a.route.landing_index].points[0]
        a.telemetry={'segment_index':0}
        assert e._at_final_gate(a)
        direct=e._remaining_native(a)
        rejoin=(a.latitude,a.longitude,a.altitude)
        r=e.psu.waiting.reserve('F','VP2',[('L2-H1',(a.latitude+.003,a.longitude,a.altitude))],
            rejoin,e.time_s,120,45,lambda p:True)
        r['final_gate']=True
        assert e._remaining_native(a)>direct+20
        assert e._at_final_gate(a), 'forecast padding must not release a final hold'
        a.latitude+=.003
        assert e._at_final_gate(a), 'assigned final bay retains its final gate until rejoin'
        a.latitude=rejoin[0]
        e.psu.waiting.release('F')
        assert e._at_final_gate(a), 'release cannot flip the same observed final position'
    finally:e.close()


def test_arrival_bay_is_in_native_route_before_takeoff_without_mutating_source_or_pose():
    import copy
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    e=ScenarioEngine(schedule_of(row('F','A','VP1','VP2','06:30:00')),
        vertiports=VERTIPORTS,network=NETWORK,elevation=lambda lon,lat:0)
    try:
        a=e.aircraft['A'];a.flight=e.flights['F'];a.route=e.route(a.flight)
        source=a.route;points=copy.deepcopy([p.points for p in source.phases]);plan=copy.deepcopy(a.flight)
        pose=(a.latitude,a.longitude,a.altitude)
        assert e._prepare_waiting_route(a,e.time_s)
        r=e.psu.waiting.reservations['F'];d=a.route.descent_index
        assert r['state']=='enroute'
        assert a.route.phases[d-1].points==source.phases[d-1].points
        assert a.route.phases[d].points[:3]==[source.phases[d].points[0],r['target'],r['rejoin']]
        assert [p.points for p in source.phases]==points and a.flight==plan
        assert (a.latitude,a.longitude,a.altitude)==pose
    finally:e.close()


def test_mature_ground_admission_is_not_requeued_due_to_tick_rounding():
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    e=ScenarioEngine(schedule_of(row('F','A','VP1','VP2','06:30:00'),
        row('G','B','VP1','VP2','06:30:00',stand='G3',arrival_stand='G4')),
        vertiports=VERTIPORTS,network=NETWORK,elevation=lambda lon,lat:0)
    try:
        a,b=e.aircraft.values();f,g=e.flights.values();first,second=e.route(f),e.route(g)
        assert e._meter_arrival_entry(a,f,first,e.time_s)
        assert not e._meter_arrival_entry(b,g,second,e.time_s)
        booking=dict(e._entry_forecasts['G'])
        assert e._meter_arrival_entry(b,g,second,booking['departure_s']+.8)
        assert e._entry_forecasts['G']==booking
        e.reset()
        assert e._entry_forecasts=={} and not e.psu.waiting.reservations
    finally:e.close()


def test_bay_cannot_obstruct_another_reserved_return_leg():
    from engine.simulation.holding_queue import HoldingQueue
    q=HoldingQueue();anchor=(37.,127.,300.)
    q.reserve('A','P',[('A',(37.003,127.,300.))],anchor,0,120,45,lambda p:True)
    r=q.reserve('B','P',[('blocked',(37.0015,127.,300.)),
                         ('upper',(37.0015,127.,420.))],(37.0015,127.003,300.),0,120,45,lambda p:True)
    assert r and r['slot']=='upper'


def test_queue_bay_is_not_part_of_committed_terminal_authority():
    from engine.simulation.scenario_engine import ScenarioEngine
    from models import terminal_paths
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    e=ScenarioEngine(schedule_of(row('F','A','VP1','VP2','06:30:00')),
        vertiports=VERTIPORTS,network=NETWORK,elevation=lambda lon,lat:0)
    try:
        a=e.aircraft['A'];a.flight=e.flights['F'];a.route=e.route(a.flight)
        assert e._prepare_waiting_route(a,e.time_s)
        r=e.psu.waiting.reservations['F'];actual=a.route
        authority=e._arrival_authority_route(actual)
        assert authority.phases[authority.descent_index].points[0]==r['rejoin']
        assert actual.phases[actual.descent_index].points[1]==r['target']
        assert terminal_paths.clear_of(authority,'arrival',r['target'],120,45)
    finally:e.close()


# The live queue sits around the FATO landing-start point. The flight first
# reaches the authored approach entry, then visits the bay; release flies from
# there to the landing start instead of replaying the old entry.
def test_the_approach_reaches_its_authored_entry_before_the_bay_and_then_landing_start():
    from engine.simulation.scenario_engine import ScenarioEngine
    from tests.web_live.test_scenario_engine import schedule_of,row,VERTIPORTS,NETWORK
    e=ScenarioEngine(schedule_of(row('F','A','VP1','VP2','06:30:00')),
        vertiports=VERTIPORTS,network=NETWORK,elevation=lambda lon,lat:0)
    try:
        a=e.aircraft['A'];a.flight=e.flights['F'];a.route=e.route(a.flight)
        d=a.route.descent_index;entry=a.route.phases[d].points[0]
        landing_start=a.route.phases[a.route.landing_index].points[0]
        assert e._prepare_waiting_route(a,e.time_s)
        r=e.psu.waiting.reservations['F'];phase=a.route.phases[d]
        assert phase.points[:3]==[entry,r['target'],landing_start]
        assert a.route.phases[d-1].points[-1]==entry, 'the published cruise endpoint is retained'
        assert r['rejoin']==landing_start and r['direct']
        assert phase.detail['psu_rejoin']==landing_start
        assert phase.detail['psu_original_entry']==entry
        assert e._queue_anchor(a)==landing_start
        authority=e._arrival_authority_route(a.route)
        assert authority.phases[d].points[0]==landing_start and r['target'] not in authority.phases[d].points
    finally:e.close()
