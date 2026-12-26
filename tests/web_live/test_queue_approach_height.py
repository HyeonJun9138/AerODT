"""The authored landing entry must not be rejected by air-to-air separation."""
from engine.simulation.scenario_engine import Aircraft, Phase, Route, ScenarioEngine


def fixture(ground=0., target_height=40.):
    target=(37.5392392,127.0422975,target_height)
    a=Aircraft(dict(aircraft_id='A',seats=4,type_id='t',home='V',stand='G1',flights=['lead']))
    a.latitude,a.longitude,a.altitude=37.5391046,127.0423883,58.36
    a.flight={'flight_id':'lead'}
    a.route=Route('r',[Phase('landing','down',[target,(target[0],target[1],10.)],30.,1.)],{},{})
    e=ScenarioEngine.bare(policy={'pilot':{'traffic_horizontal_m':120.,'traffic_vertical_m':45.,'traffic_lookahead_s':35.}},
        _elevation=None)
    e.psu.waiting.reservations['lead']={'owner':'lead','rejoin':target,'target':(37.54038,127.04374,60.),'state':'returning'}
    e._ground_height=lambda lat,lon,fallback:ground
    e._queue_observations=lambda:[]
    return e,a,target


def test_authorized_40m_entry_is_reachable_from_58m_with_45m_traffic_separation():
    e,a,target=fixture()
    assert e._queue_transfer_clear(a,target)


def test_entry_30m_above_local_terrain_is_reachable():
    e,a,target=fixture(ground=10.)
    assert e._queue_transfer_clear(a,target)


def test_arbitrary_low_detour_does_not_receive_landing_entry_exception():
    e,a,target=fixture()
    assert not e._queue_transfer_clear(a,(target[0]+.001,target[1],40.))


def test_near_ground_landing_entry_is_not_a_touchdown_authorization():
    e,a,target=fixture(ground=38.)
    assert not e._queue_transfer_clear(a,target)


def test_terrain_ridge_still_blocks_entry():
    e,a,target=fixture()
    e._ground_height=lambda lat,lon,fallback: 45. if abs(lat-(a.latitude+target[0])/2)<.00001 else 0.
    assert not e._queue_transfer_clear(a,target)


def test_observed_aircraft_still_blocks_entry():
    e,a,target=fixture()
    e._queue_observations=lambda:[{'owner':'other','position':target,'velocity':(0.,0.,0.)}]
    assert not e._queue_transfer_clear(a,target)


def test_unknown_terrain_does_not_receive_exception():
    e,a,target=fixture();e._elevation=lambda longitude,latitude:None;e._ground_height=lambda lat,lon,fallback:fallback
    assert not e._queue_transfer_clear(a,target)
