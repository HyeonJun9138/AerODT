import math
from types import SimpleNamespace as NS
from user_application.uam_mission.scenario_observation import ScenarioObservation, marshaller_post, _segment_distance


def layout():
    return {'frame':{'latitude':37,'longitude':127},'platform':{'corners_m':[[-40,-40],[40,-40],[40,40],[-40,40]]},
            'dimensions':{'vehicle_d_m':14},'gates':[{'id':'G1','center_m':[0,0],'radius_m':7}],
            'fatos':[{'id':'F1','center_m':[0,30],'radius_m':9}],
            'edges':[{'width_m':8,'points_m':[[0,0],[0,30]]}]}


def test_post_is_fixed_off_the_entire_taxi_corridor():
    l=layout();p=marshaller_post(l,l['gates'][0],7)
    assert p is not None
    assert _segment_distance(p,[0,0],[0,30])>=9
    assert math.dist(p,[0,0])>=9
    assert math.dist(p,[0,30])>=11
    assert p==marshaller_post(l,l['gates'][0],7)
    large=marshaller_post(l,l['gates'][0],12)
    assert large is not None and math.dist(large,[0,0])>=14


def test_no_safe_deck_space_has_no_unsafe_fallback():
    l=layout();l['platform']['corners_m']=[[-4,-4],[4,-4],[4,4],[-4,4]]
    assert marshaller_post(l,l['gates'][0],7) is None


def test_post_moves_outside_the_whole_lounge_footprint():
    l=layout()
    gate=l['gates'][0]
    first=marshaller_post(l,gate,7)
    x,y=first
    l['boarding_points']=[{'center_m':[x+7,y], 'size_m':[18,6]}]
    moved=marshaller_post(l,gate,7)
    assert moved is not None and moved!=first
    assert abs(moved[0]-(x+7))>=9.35 or abs(moved[1]-y)>=3.35


def test_actual_aircraft_footprint_suppresses_fixed_post():
    """An aircraft standing on the marshaller's post (manual taxi can stray off the graph) keeps the marshaller in the
    lounge: nobody walks out to stand in traffic (ground_crew.py)."""
    from digital_twin.model_library import flight_plan
    from digital_twin.model_library.vertiport_layout import generate_layout, validate_definition
    l = generate_layout(validate_definition({'name': 'V', 'latitude': 37.0, 'longitude': 127.0, 'heading_deg': 0, 'gates': 2,
                                             'platform_height_m': 20, 'fatos': [{'role': 'takeoff'}, {'role': 'landing'}]}))
    gate = l['gates'][0]
    lat, lon = flight_plan._local_to_global(l['frame'], *gate['center_m'])
    idle = NS(parked_at=None, charge_state='disconnected')

    def aircraft(name, phase, lat, lon, speed):
        return NS(phase=phase, flight={'origin': 'V', 'destination': 'W', 'flight_id': 'F' + name}, stand=gate['id'],
                  latitude=lat, longitude=lon, airborne=False, speed_mps=speed, instruction={}, aircraft_id=name, elapsed=0.0,
                  route=None, passengers=0, clearance=None, vertiport='V', heading=0.0, asset_id='kp2a', energy=idle,
                  unloading=None)
    a = aircraft('A', 'gate_out', lat, lon, 1.0)
    e = NS(aircraft={'A': a}, _vertiports={'V': {'layout': l}}, _layout=lambda _: l, _ground_radius=lambda _: 7,
           _deck_height=lambda _: 10)
    observation = ScenarioObservation(); observation.engine = e
    marshal = lambda: next((r for r in observation._ground_crew(0) if r['owner'] == f"marshaller:V:{gate['id']}"), None)
    out = marshal()['segments']
    assert [s['action'] for s in out][:1] == ['out'] and out[-1]['t1'] is None, 'out to the post, there until the taxi is over'
    post = out[-1]['path'][0]
    assert post == out[0]['path'][-1]
    e.aircraft['B'] = aircraft('B', 'parked', post[1], post[0], 0.0)
    observation = ScenarioObservation(); observation.engine = e
    assert marshal() is None, 'an aircraft on the post: the marshaller stays in their place in the lounge'
