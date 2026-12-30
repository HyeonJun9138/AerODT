import math
import pytest
from models.passenger_boarding import onboard,door_spec
from tests.web_live.test_flight_plan import plan

def test_stair_wait_keeps_seats_occupied_until_the_same_release_as_the_deck():
    # A simple cabin waits for the crew. A per-seat stair route already includes the wait.
    b = {"release_s": [2., 4.], "walk_s": 10., "enter_s": 1., "crew": {"hold_s": 3.09}}
    assert onboard(b, 3.2, True) == 2
    assert onboard(b, 5.09, True) == 1
    assert onboard(b, 7.09, True) == 0
    assert onboard(b, 13.) == 1
    b["crew"]["hold_s"] = 0.
    assert onboard(b, 3.2, True) == 1


def test_count_follows_sill_crossing_not_whole_walk_percentage():
    b={'release_s':[2,4,6], 'walk_s':10, 'enter_s':1}
    assert onboard(b,12)==0
    assert onboard(b,13)==1
    assert onboard(b,17)==3
    assert onboard(b,4,True)==1
    assert onboard(b,0,True)==3

@pytest.mark.parametrize('asset',['projectairsim_airtaxi','kp2a','joby_s4','amvlab_evtol'])
def test_model_door_height_side_and_taxi_wait(asset):
    p=plan(visual_asset_id=asset,passengers=2)
    for phase in ('boarding','alighting'):
        b=p[phase];i=0 if phase=='alighting' else -1
        assert b['path_height_offsets_m'][i]==door_spec(asset)['height_m']
        assert b['door_side'] in (-1,1)
        assert len(b['path_height_offsets_m'])==len(b['path'])
        assert b['release_s'][0]>=2
        assert all(z>=a for a,z in zip(b['distances_m'],b['distances_m'][1:]))
    assert p['legs'][0]['ground_motion']['times_s'][0]>=p['boarding']['duration_s']


def test_timed_seat_routes_use_the_hatch_floor_and_an_exclusive_passage(monkeypatch):
    from models import passenger_boarding
    door = dict(door_spec('kp2a'), cabin_path={
        'floor_height_m': 1., 'walk_height_m': 1.45,
        'entry_waypoints_m': [[.41,.75,1.1],[.55,.44,1.]],
        'seat_approaches_m': [[1.9,-.24],[.5,.24]]})
    monkeypatch.setattr(passenger_boarding, 'door_spec', lambda _: door)
    p = plan(visual_asset_id='kp2a', passengers=2)
    for phase in ('boarding', 'alighting'):
        b = p[phase]
        routes = b['passenger_routes']
        assert sorted(r['seat_index'] for r in routes) == [0,1]
        occupied = []
        for start, r in zip(b['release_s'], routes):
            assert len(r['path']) == len(r['distances_m']) == len(r['path_height_offsets_m'])
            assert r['walk_s'] == pytest.approx(r['distances_m'][-1]/b['walk_mps'])
            sill = (0 if phase=='alighting' else -1)
            index = r['path'].index(b['path'][sill])
            assert r['distances_m'][index] == pytest.approx(r['sill_distance_m'])
            assert r['path_height_offsets_m'][index] == b['door_height_m']
            direction = -1 if phase=='alighting' else 1
            assert r['path_height_offsets_m'][index+direction] == 1.1
            assert r['path_height_offsets_m'][index+2*direction] == 1.
            assert r['path_height_offsets_m'][index+3*direction] == 1.
            # Move inboard on both hatches, reaching the centreline at the
            # forward coordinate of the last authored point.
            a=r['path'][index+2*direction]; z=r['path'][index+3*direction]
            assert math.hypot((z[0]-a[0])*111320*math.cos(math.radians(a[1])),(z[1]-a[1])*111320)==pytest.approx(.44,abs=.0001)
            assert r['path_height_offsets_m'][-1 if phase=='boarding' else 0] == 1.
            t = start + r['sill_distance_m']/b['walk_mps']
            occupied.append((t, start+r['walk_s']+b['enter_s']) if phase=='boarding' else (start,t))
        assert occupied[0][1] <= occupied[1][0]
        assert max(t+r['walk_s']+b['enter_s'] for t,r in zip(b['release_s'],routes)) < b['duration_s']
    b = p['boarding']
    t = b['release_s'][0]+b['walk_s']+b['enter_s']
    assert onboard(b,t) == 0
    assert onboard(b,b['duration_s']) == 2


def test_new_plans_respect_seat_count_and_hide_walk_through_unmodelled_hatches():
    assert plan(visual_asset_id='kp2a',passengers=4)['vehicle']['capacity'] == 4
    # the Joby S4 seats its published pilot and four passengers since 2026-12-14 (refit_uam_cabins.py), the AirTaxi two
    assert plan(visual_asset_id='joby_s4',passengers=4)['vehicle']['capacity'] == 4
    with pytest.raises(ValueError, match='passengers'):
        plan(visual_asset_id='joby_s4',passengers=5)
    with pytest.raises(ValueError, match='passengers'):
        plan(visual_asset_id='projectairsim_airtaxi',passengers=3)
    p = plan(visual_asset_id='nasa_lift_cruise',passengers=4)
    assert p['boarding']['walk_visible'] is False
    assert onboard(p['boarding'],p['boarding']['duration_s']) == 4


@pytest.mark.parametrize('asset', ['joby_s4','amvlab_evtol','x_57'])
def test_exterior_only_models_stop_outside_the_door_and_preserve_seat_timing(asset):
    flight=plan(visual_asset_id=asset, passengers=2)
    for phase in ('boarding','alighting'):
        b=flight[phase]
        assert 'passenger_routes' not in b
        outside_step=b['distances_m'][1 if phase=='alighting' else -2]
        assert b['exterior_limit_m']==outside_step
        assert outside_step>0 and outside_step<b['distances_m'][-1]

def test_aircraft_door_and_crew_post_do_not_depend_on_cache_warmup():
    a = plan(visual_asset_id='kp2a', passengers=4)['alighting']
    b = plan(visual_asset_id='kp2a', passengers=4)['alighting']
    assert a['crew']['face'] == a['path'][0]
    assert a == b


@pytest.mark.parametrize("asset", ["kp2a","kp2a_skid"])
def test_tread_and_seat_time_drive_both_passage_and_count(asset, monkeypatch):
    from models import passenger_boarding as pb
    # The skid undercarriage is a visual variant of the same flight-plan id.
    spec = door_spec(asset)
    monkeypatch.setattr(pb, "door_spec", lambda _: spec)
    p = plan(visual_asset_id="kp2a", passengers=4)
    for phase in ("boarding", "alighting"):
        b = p[phase]
        out = phase == "alighting"
        motion = b["boarding_motion"]
        assert motion["treads"] == 6
        assert motion["run_m"] == pytest.approx(1.68)
        assert b["crew"].get("hold_s",0) == 0
        ready = max(pb.STAIR_OPEN_S,b["crew"]["at_post_s"])+pb.STAIR_UNFOLD_S
        for i,(start,r) in enumerate(zip(b["release_s"],b["passenger_routes"])):
            ts, marks = r["times_s"],r["distances_m"]
            assert len(ts) == len(marks) == len(r["path"])
            assert ts[0] == 0 and ts[-1] == r["walk_s"]
            assert all(t2 > t1 for t1,t2 in zip(ts,ts[1:]))
            j = marks.index(r["sill_distance_m"])
            k = j+(1 if out else -1)
            assert abs(marks[k]-marks[j]) == pytest.approx(1.68)
            assert 2.7 <= abs(ts[j]-ts[k]) <= 4.0
            assert start + min(ts[j],ts[k]) > ready
            # 2026-12-14 true-size cabin: the two shorter sitters take the front row, under the wing (kp2a_cabin_people.py).
            assert r["seat"]["figure"] == ("aerodt_person_02","aerodt_person_05","aerodt_person_01","aerodt_person_07")[i]
            assert r["seat"]["heading_deg"] == pytest.approx((motion["heading_deg"]+(180 if i<2 else 0))%360)
            at = start if out else start+r["walk_s"]+b["enter_s"]
            assert onboard(b,at-.00001,out) == (4-i if out else i)
            assert onboard(b,at,out) == (3-i if out else i+1)
            assert start+r["walk_s"]+b["enter_s"] <= b["duration_s"]-1.99
            if out:
                assert start >= ready
                assert b["door_clear_s"] > start+ts[k]
                ready = start+ts[j]+.3
            else:
                ready = at+.15
        if out:
            assert b["door_clear_s"] < b["duration_s"]
    assert p["legs"][0]["ground_motion"]["times_s"][0] >= p["boarding"]["duration_s"]
