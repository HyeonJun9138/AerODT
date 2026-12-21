import json
import math
from pathlib import Path
from statistics import quantiles
from collections import Counter

import pytest

from communication.python.drone_runtime import DroneRuntime, load_profiles
from data.python.aerodt.data.run_logger import RunLogger
from solutions.aam.flight_simulation.mission.campus_observation import CampusObservationFlight, campus_courses, launch_site
from solutions.aam.flight_simulation.mission.catalog import read_catalog, select_flight

ROOT = Path(__file__).resolve().parents[2]
FIELDS = ROOT / "data/simulation/drone"
ASSETS = ROOT / "models/visual_assets/aircraft/civilian"


def test_six_aircraft_follow_continuous_independent_block_routes():
    from engine.simulation.campus_street_traffic import CampusAirTraffic
    _, courses = campus_courses(FIELDS)
    course = courses["campus_loop"]
    fleet = CampusAirTraffic(course.points, course.chainage)
    before = fleet.sample(0)
    assert len({p["marker_id"] for p in before}) == len({p["height_m"] for p in before}) == 6
    for step in range(1, 1001):
        after = fleet.sample(step * .25)
        assert after == fleet.sample(step * .25)
        for a, b in zip(before, after):
            assert a["id"] == b["id"] and a["kind"] == b["kind"] == "drone"
            assert 0 < math.hypot(a["east_m"]-b["east_m"], a["north_m"]-b["north_m"]) < 1.6
        before = after


def test_lakeside_convoys_and_flocks_remain_near_the_native_flight_across_laps():
    from engine.simulation.campus_street_traffic import CampusAirTraffic, CampusStreetTraffic
    site, courses = campus_courses(FIELDS)
    course = courses["campus_lakeside"]
    aircraft = CampusAirTraffic(course.points, course.chainage, lakeside=True)
    traffic = CampusStreetTraffic(site, course.launch_ne_m, aircraft, crossings=True, lakeside=True)
    roster = traffic.sample(0)
    assert Counter(a["kind"] for a in roster) == dict(bus=14, car=28, van=14, person=152, bird=48, drone=12,
                                                     bicycle=12, scooter=12, child=19)
    assert {a["species"] for a in roster if a["kind"]=="bird"} == {"gull","sparrow","pigeon","crow"}
    ids = [a["id"] for a in roster]
    assert len(ids) == len(set(ids))
    assert len({a["marker_id"] for a in roster if a["kind"] == "drone"}) == 12
    trees = [*site["trees"], *site["observation_trees"]]
    flight = open_course(course.key, (0., 0., 0.), "low")
    try:
        flight.action("takeoff")
        seen, samples = Counter(), 0
        for step in range(10000):
            state = flight.step(.04)
            route = state["urban_course"]
            assert not state["obstacle"] and not route["complete"]
            north = state["north_m"] + course.launch_ne_m[0]
            east = state["east_m"] + course.launch_ne_m[1]
            # The atlas's full crown spans less than 1.6 times model height.
            assert all(math.hypot(north-n,east-e) > .8*h+1.5 for n,e,h,*_ in trees)
            if step % 50 == 0 and route["horizontal_m"] > 8:
                actors = traffic.sample(state["time_s"])
                assert [a["id"] for a in actors] == ids
                near = Counter(a["kind"] for a in actors if math.hypot(a["north_m"]-state["north_m"],
                                                                       a["east_m"]-state["east_m"]) <= 40)
                assert near["person"] >= 4 and near["car"]+near["van"] >= 3
                seen.update(near.keys())
                samples += 1
            if route["lap"] == 2 and route["progress_m"] > 40:
                break
        assert route["lap"] == 2 and route["horizontal_m"] > route["planned_m"] + 35
        assert state["phase"] == "flying" and abs(state["altitude_m"]-7.) < .4
        assert samples >= 40 and all(seen[k] >= .9*samples for k in ("bus", "bird", "drone"))
        flight.action("pause")
        assert flight.step(.2)["urban_course"] == route
    finally:
        flight.close()


def test_lakeside_observation_level_can_fly_the_same_route_at_38_metres():
    _, courses = campus_courses(FIELDS)
    course = courses["campus_lakeside"]
    assert course.description()["high_observation_height_m"] == 38
    assert course.at_observation_level("low").cruise_height_m == 7
    assert course.at_observation_level("standard").cruise_height_m == 10
    with pytest.raises(ValueError, match="Unsupported campus observation level"):
        courses["campus_landing_route"].at_observation_level("high")

    flight = open_course(course.key, (0., 0., 0.), "high")
    try:
        flight.action("takeoff")
        for _ in range(1250):
            state = flight.step(.04)
            route = state["urban_course"]
            assert not state["obstacle"]
            if route["progress_m"] > 35:
                break
        assert route["progress_m"] > 35 and route["id"] == "campus_lakeside"
        assert abs(state["altitude_m"] - 38) < .45
    finally:
        flight.close()


def test_users_of_one_campus_lane_keep_their_spacing_and_sharp_corners_are_cut():
    # 2026-12-12: at their own speeds a car drove through the bus ahead of it on the same lane, and buses passing one
    # another at the lakeside road's 105 degree bend swept each other's lane.
    from engine.simulation.campus_street_traffic import CampusStreetTraffic, cut_corners
    site, courses = campus_courses(FIELDS)
    for crossings in (False, True):
        traffic = CampusStreetTraffic(site, courses["campus_loop"].launch_ne_m, crossings=crossings)
        lanes = {}
        for key, kind, path, speed, offset in traffic.travellers:
            if not key.startswith("junction-"):
                lanes.setdefault(id(path), set()).add(speed)
        assert all(len(speeds) == 1 for speeds in lanes.values()), "one lane, one pace"
    staged = CampusStreetTraffic(site, courses["campus_loop"].launch_ne_m, crossings=True)
    assert not [key for key, kind, *_ in staged.travellers if key.startswith(("367251080-", "367553840-")) and kind != "person"], \
        "where a crossing is staged its own users take the lane"
    corner = cut_corners([(0., 0.), (20., 0.), (20., 20.)])
    assert corner == [(0., 0.), (14., 0.), pytest.approx((20., 6.)), (20., 20.)]
    assert cut_corners([(0., 0.), (20., 0.), (40., 5.)]) == [(0., 0.), (20., 0.), (40., 5.)], "a gentle bend is kept"


def test_lakeside_lanes_open_into_their_turns_late_and_in_order_and_riders_keep_one_pace():
    # 2026-12-12: the vehicles' lane opened into its 8 m turn along the whole last stretch of the lakeside road (80 m)
    # and crossed the cycleway and the pavement, which turned inside it; bicycles rode through the scooters ahead.
    from math import dist
    from engine.simulation.campus_street_traffic import CampusStreetTraffic, StreetCircuit, mark_ends
    assert mark_ends([(0., 0.), (100., 0.)], 16.) == [(0., 0.), (16., 0.), (84., 0.), (100., 0.)]
    assert mark_ends([(0., 0.), (30., 0.)], 16.) == [(0., 0.), (30., 0.)], "too short to mark"
    lane = StreetCircuit({"points": [(0., 0.), (100., 0.)]}, (0., 0.), 1.5, turn_lane=8.)
    assert [tuple(round(v, 6) for v in p) for p in lane.points[:4]] == [(0., 8.), (16., 1.5), (84., 1.5), (100., 8.)]
    site, courses = campus_courses(FIELDS)
    traffic = CampusStreetTraffic(site, courses["campus_lakeside"].launch_ne_m, crossings=True, lakeside=True)
    paths = {key.split("-")[0]: path for key, kind, path, *_ in traffic.travellers
             if key.startswith(("shore-vehicle-", "bicycle-shore-", "crowd-shore-"))}

    def turn(path):
        # Half the span of the far end's half circle.
        return dist(path.points[path.vertices - 1], path.points[path.vertices + 7]) / 2

    road, cycleway, pavement = turn(paths["shore"]), turn(paths["bicycle"]), turn(paths["crowd"])
    assert road == pytest.approx(8.) and cycleway - road >= traffic.SWING_M + 1.5 and pavement - cycleway >= 1.5
    riders = {id(traffic.motion[key][0]) for key, *_ in traffic.travellers if key.startswith(("bicycle-shore-", "scooter-shore-"))}
    assert len(riders) == 1, "one cycleway, one pace"


def test_lakeside_column_stands_clear_of_the_launch_while_the_aircraft_lifts_off():
    # 2026-12-12: the course begins on the shore lane, and the busy column ran a car over the aircraft on the ground.
    from engine.simulation.campus_street_traffic import CampusStreetTraffic
    site, courses = campus_courses(FIELDS)
    course = courses["campus_lakeside"]
    for crossings, vehicles in ((True, 56), (False, 20)):
        traffic = CampusStreetTraffic(site, course.launch_ne_m, crossings=crossings, lakeside=True)
        column = lambda t: {a["id"]: a for a in traffic.sample(t) if a["id"].startswith("shore-vehicle")}
        start = column(0.)
        assert len(traffic.held) == len(start) == vehicles
        # It stands until the aircraft is over a bus's roof, with room around the launch point (the aircraft's own).
        for t in (1., 2.5, traffic.HOLD_S):
            assert column(t) == start
        assert all(math.hypot(a["north_m"], a["east_m"]) > traffic.HALF_LENGTH_M[a["kind"]] + 1.5 for a in start.values())
        # Then it comes up to speed as one column, and later moves as it did before it was held.
        early = column(traffic.HOLD_S + .5)
        assert all(0 < early[k]["travel_m"] - start[k]["travel_m"] < .2 for k in start)
        late, later = column(60.), column(61.)
        assert all(abs(later[k]["travel_m"] - late[k]["travel_m"]) < 4.6 for k in start)
    # A flight whose cameras connect late lifts off late: the column stands while the aircraft is low over the
    # launch point, and a state away from it or above a bus changes nothing.
    traffic = CampusStreetTraffic(site, course.launch_ne_m, crossings=True, lakeside=True)
    start = {a["id"]: a for a in traffic.sample(0.) if a["id"] in traffic.held}
    for time_s, north, height in ((6., .1, 0.), (8., .2, 3.), (9., .2, 4.5), (9.5, 6., 1.)):
        traffic.follow(dict(time_s=time_s, north_m=north, east_m=-.1, altitude_m=height))
    assert traffic.release_s == 8.
    assert {a["id"]: a for a in traffic.sample(8.) if a["id"] in traffic.held} == start
    assert any(a["travel_m"] != start[a["id"]]["travel_m"] for a in traffic.sample(8.5) if a["id"] in traffic.held)
    # Other columns do not start on their aircraft's launch point and keep their own clock.
    assert not CampusStreetTraffic(site, courses["campus_lakeside"].launch_ne_m, landing_route=True).held


def test_wide_traffic_training_can_keep_a_far_bus_without_extending_other_classes(tmp_path):
    pytest.importorskip("cv2")
    pytest.importorskip("torch")
    from PIL import Image
    from intelligence.training.drone_urban import wide_traffic_training as training

    Image.new("RGB", (448, 448)).save(tmp_path / "train_view.jpg")
    pose = {"lens": 4, "targets": [
        {"label": label, "range": 74, "box": [.3, .5, .5, .62], "uv": [.4, .56],
         "heading": 0, "pixels": 120, "projection_valid": True}
        for label in (2, 12)
    ]}
    (tmp_path / "train_view.json").write_text(json.dumps(pose), encoding="utf8")
    original = training.load(tmp_path, "train", vehicle_axes=True)
    extended = training.load(tmp_path, "train", vehicle_axes=True, range_limits_m={12: 92})
    assert len(original[0][4]) == 0
    assert extended[0][4].tolist() == [training.LABELS.index(12)]
    assert math.exp(extended[0][3][0, 6]) / .2 == pytest.approx(74)


def test_parking_shuttle_passes_the_same_bays_on_an_independent_continuous_clock():
    from engine.simulation.campus_street_traffic import CampusStreetTraffic
    from solutions.aam.flight_simulation.mission.scenarios import contains, distance_to_edge

    site, courses = campus_courses(FIELDS)
    launch = courses["campus_lakeside"].launch_ne_m
    ordinary = CampusStreetTraffic(site, launch, lakeside=True, crossings=True)
    trial = CampusStreetTraffic(site, launch, lakeside=True, crossings=True, parking_pass=True)
    assert {a["id"] for a in trial.sample(0)} - {a["id"] for a in ordinary.sample(0)} == {"parking-shuttle"}
    for t in (0, 25, 50):
        assert [a for a in trial.sample(t) if a["id"] != "parking-shuttle"] == ordinary.sample(t)

    def shuttle(t):
        return next(a for a in trial.sample(t) if a["id"] == "parking-shuttle")

    at_bays = shuttle(25)
    previous = shuttle(0)
    assert previous["kind"] == "bus" and previous["height_m"] == 0
    for step in range(1, 241):
        current = shuttle(step * .25)
        distance = math.hypot(current["north_m"] - previous["north_m"], current["east_m"] - previous["east_m"])
        assert 0 < distance <= site["parking_shuttle"]["speed_mps"] * .25 + .01
        assert abs((current["heading_deg"] - previous["heading_deg"] + 180) % 360 - 180) < 16
        assert current["travel_m"] > previous["travel_m"]
        # Even while turning, the whole 12.4 m bus must stay on the land side of the lake.
        north, east = launch[0] + current["north_m"], launch[1] + current["east_m"]
        for lake in site["water"]:
            assert not contains(lake["points"], north, east)
            assert distance_to_edge(lake["points"], north, east) > math.hypot(6.4, 1.45)
        previous = current
    assert shuttle(25) == at_bays


def test_busy_intersections_bring_opposing_lanes_and_four_person_walking_groups_together():
    from engine.simulation.campus_street_traffic import CampusStreetTraffic
    site, courses = campus_courses(FIELDS)
    launch = courses["campus_loop"].launch_ne_m
    standard = CampusStreetTraffic(site, launch)
    busy = CampusStreetTraffic(site, launch, crossings=True)
    assert sum(a["kind"] == "person" for a in standard.sample(0)) == 28
    for way, time in [(367251080, 35.), (367553840, 73.)]:
        samples = busy.sample(time)
        people = {a["id"]: a for a in samples if a["kind"] == "person"}
        leaders = [a for a in people.values() if not a["id"].startswith("crowd-")]
        assert len(people) == 4 * len(leaders) == 136
        assert sum(f"junction-{way}-" in key for key in people) == 12
        assert not any(a["id"].startswith("junction-") for a in standard.sample(time))
        group = [a for a in samples if a["id"].startswith(f"junction-{way}-")]
        assert len({a["id"] for a in group}) == 7
        bus, car, van, bike, *walkers = group
        assert (bus["kind"], car["kind"], van["kind"], bike["kind"]) == ("bus", "car", "van", "bicycle")
        assert all(p["kind"] == "person" for p in walkers)
        assert abs((bus["heading_deg"]-car["heading_deg"]+180) % 360-180) > 115
        def point(a):
            return a["north_m"], a["east_m"]
        assert max(math.dist(point(bus), point(p)) for p in walkers) < 12
        assert all(math.dist(point(a),point(b)) > .7 for i,a in enumerate(walkers) for b in walkers[:i])
        next_group = {a["id"]:a for a in busy.sample(time+.1)}
        for a in group:
            assert 0 < math.dist(point(a),point(next_group[a["id"]])) < .49
        for lead in leaders:
            for i, gap in enumerate((1.45, 3.15, 4.65), 1):
                member = people[f"crowd-{lead['id']}-{i}"]
                assert lead["travel_m"] - member["travel_m"] == pytest.approx(gap)
                assert math.dist(point(lead), point(member)) > .65
                assert next_group[lead["id"]]["travel_m"] - next_group[member["id"]]["travel_m"] == pytest.approx(gap)


@pytest.mark.parametrize("kind", ["person","car","bus"])
def test_street_dynamics_brake_dwell_and_restart_on_a_closed_lane(kind):
    from engine.simulation.campus_street_traffic import StreetCircuit
    from engine.simulation.street_actor_motion import LIMITS, StreetMotion

    path=StreetCircuit({"points":[(0,0),(55,0),(55,42)]},(0,0),2.4)
    model=StreetMotion(path,kind,1.45 if kind=="person" else 6.,24.)
    accel,brake,_,_,dwell=LIMITS[kind]
    index=model.stop
    stop_time=model.times[index]
    stop_s=index*model.ds
    assert model.distance_at(stop_time-.2)<stop_s
    assert model.distance_at(stop_time+.5*dwell)==pytest.approx(stop_s)
    assert model.distance_at(stop_time+dwell+.2)>stop_s
    for v,w in zip(model.speed,model.speed[1:]):
        assert -brake-1e-8 <= (w*w-v*v)/(2*model.ds) <= accel+1e-8
    for s in (-.1,0.,2.3,stop_s,stop_s+.02,55.2,model.length+.17):
        assert model.distance_at(model.time_at(s))==pytest.approx(s,abs=1e-7)
    before,after=model.pose(path.chainage[1]-.001),model.pose(path.chainage[1]+.001)
    assert math.dist(before[:2],after[:2])<=.0021
    assert abs((after[2]-before[2]+180)%360-180)<1.
    assert model.pose(model.length+.11)==pytest.approx(model.pose(.11),abs=1e-7)


def test_neighbouring_building_training_routes_reserve_entire_target_footprints():
    pytest.importorskip("playwright")
    pytest.importorskip("shapely")
    from intelligence.training.drone_urban.campus_capture import geographic_anchors
    from user_application.apps.drone_urban_training.capture_building_pairs import building_passes

    site, courses = campus_courses(FIELDS)
    course = courses["campus_loop"]
    anchors = geographic_anchors(site, 92147)
    targets = {}
    for split, seed in (("train", 850229), ("val", 950229), ("test", 310747)):
        rows = building_passes(site, course, anchors, seed, split)
        targets[split] = {building for row in rows for building in row["buildings"]}
        reserved = [a["ne"] for a in anchors if a["split"] != split]
        for row in rows:
            pose = row["pose"]
            pos = (pose["north_m"] + course.launch_ne_m[0], pose["east_m"] + course.launch_ne_m[1])
            assert row["split"] == split and min(math.dist(pos, other) for other in reserved) >= 65
    assert targets["train"].isdisjoint(targets["val"] | targets["test"])
    fronts=building_passes(site,course,anchors,441739,"val",traverse=True,block_id="val_02",weather="overcast",frontage=True)
    assert len(fronts)>=41 and all(r["block"]=="val_02" and len(r["buildings"])==1 for r in fronts)


def test_photographed_building_score_separates_shared_id_duplicates_and_gap():
    np=pytest.importorskip("numpy")
    pytest.importorskip("shapely")
    from user_application.apps.drone_urban_training.evaluate_object_tracks import photographed_buildings

    tags=np.repeat([[1,2]],16,axis=1)
    truth=(np.full_like(tags,2000),np.full_like(tags,5))
    features=tags,{"1":"office","2":"hall"}
    def face(track,key,x,actual):
        return dict(track=track,feature=key,centre=[x,1,0],actual=[actual,1,0])
    a,b=face(4,"office",2,2),face(6,"hall",6.2,6)
    stats,found,gaps=photographed_buildings([a,b],[4,6],features,truth,{})
    assert stats["found"]==2 and stats["separated_frames"]==1
    assert stats["exact_roster_frames"]==1
    assert gaps==pytest.approx([.2])
    stats,_,_=photographed_buildings([a,{**b,"track":4},face(7,"hall",7,7),b],[4,6,7],features,truth,found)
    assert stats["mixed"]==1 and stats["found"]==1 and stats["duplicates"]==1
    assert stats["separated_frames"]==0
    stats,_,_=photographed_buildings([a,b,face(7,"hall",7,7)],[4,6,7],features,truth,{})
    assert stats["separated_frames"]==1 and stats["exact_roster_frames"]==0


def test_building_affinity_is_independent_of_track_numbers_world_origin_and_face_order():
    np=pytest.importorskip("numpy")
    pytest.importorskip("sklearn")
    from user_application.apps.drone_urban_training.building_association import face_pair

    a=dict(start=[-2,0,1],end=[4,0,2],height=6,source="wall_ground",track=15)
    b=dict(start=[4,1,2],end=[4,1,6],height=4,source="wall_parallax",track=31)
    def transform(face,track):
        def point(p):
            x,y,z=p
            return [100-z,5+y,30+x]
        return {**face,"start":point(face["end"]),"end":point(face["start"]),"track":track}
    np.testing.assert_allclose(face_pair(a,b),face_pair(transform(b,2),transform(a,1)),atol=1e-8)


def test_learned_building_join_requires_all_faces_and_counts_unmatched_predictions():
    pytest.importorskip("sklearn")
    from user_application.apps.drone_urban_training.building_association import join_tracks, score_frames

    def face(track,z,feature):
        return dict(start=[0,0,z],end=[4,0,z],height=4,source="wall_ground",track=track,feature=feature)
    faces=[face(1,1,"hall"),face(2,5,"hall"),face(3,9,"tower")]
    def predict(features):
        return [float(row[1]<6) for row in features]
    assert join_tracks([1,2,3],faces,predict,.5)=={1:1,2:1,3:3}
    frame=dict(sequence="day",photographed_buildings={"visible":2},visible_features={"hall","tower"},facade_depth=faces,
               observed_objects=[dict(id=i,label=5) for i in [1,2,3,4]])
    a=score_frames([frame],predict,.5)
    assert (a["found"],a["duplicates"],a["mixed"],a["predicted"],a["exact"])==(2,0,0,3,0)
    frame["observed_objects"].pop()
    assert score_frames([frame],predict,.5)["exact"]==1


def test_building_display_identity_survives_group_changes_and_a_split_has_unique_ids():
    pytest.importorskip("sklearn")
    from user_application.apps.drone_urban_training.building_association import continue_ids

    joined=continue_ids({3:2,2:2},{3:3})
    assert joined=={2:3,3:3}
    assert continue_ids({2:2},joined)=={2:3}
    assert continue_ids({2:2,3:3},joined)=={2:2,3:3}


def test_facade_appearance_reads_only_the_selected_lens_from_the_rgb_atlas():
    np=pytest.importorskip("numpy")
    pytest.importorskip("sklearn")
    from user_application.apps.drone_urban_training.building_association import facade_appearance,face_pair

    rig={"hfov_deg":196,"mounts":[dict(direction_frd=direction,image_up_frd=[0,0,-1],offset_frd_m=[0,0,0])
                                  for direction in ([1,0,0],[0,1,0],[-1,0,0],[0,-1,0])]}
    pose=dict(pitch_deg=0,roll_deg=0)
    atlas=np.zeros((128,128,3),dtype=np.uint8)
    atlas[:64,:64]=[220,35,30]
    atlas[:64,64:]=[30,40,210]
    a=dict(track=1,start=[-3,-2,-8],end=[3,-2,-8],height=4,source="wall_parallax")
    b=dict(track=2,start=[8,-2,-3],end=[8,-2,3],height=4,source="wall_ground")
    for face in [a,b]:
        face["appearance"]=facade_appearance(face,pose,rig,atlas)
    assert a["appearance"][3]>.7 and b["appearance"][5]>.7
    assert face_pair(a,b)[-1]>.5 and face_pair(a,a)[-1]==0


@pytest.mark.parametrize("training", [False, True])
def test_near_traffic_observations_keep_both_camera_and_subject_in_the_assigned_blocks(training):
    pytest.importorskip("playwright")
    from intelligence.training.drone_urban.campus_capture import geographic_anchors
    from engine.simulation.campus_street_traffic import CampusStreetTraffic
    from user_application.apps.drone_urban_training.capture_street_objects import street_views

    site, courses = campus_courses(FIELDS)
    course = courses["campus_loop"]
    anchors = geographic_anchors(site, 79131)
    frames = street_views(site, course, anchors, 79131, 1, subjects={"person","bicycle"}, training=training)
    traffic = CampusStreetTraffic(site,course.launch_ne_m)
    assert {row["split"] for row in frames} == ({"train"} if training else {"val","test"})
    assert {row["subject"] for row in frames} == {"person","bicycle"}
    for row in frames:
        pose = row["pose"]
        subject = next(actor for actor in traffic.sample(pose["time_s"]) if actor["id"]==row["instance"])
        assert subject["kind"] == row["subject"]
        other = [a["ne"] for a in anchors if a["split"] != row["split"]]
        for point in [pose,subject]:
            ne = [course.launch_ne_m[0]+point["north_m"],course.launch_ne_m[1]+point["east_m"]]
            assert min(math.dist(ne,p) for p in other) >= 62


def test_traffic_thresholds_reject_false_silhouettes_and_protect_ordinary_flight():
    pytest.importorskip("torchvision")
    import numpy as np
    from intelligence.training.drone_urban.traffic_appearance import CAMPUS_IDS, choose_thresholds

    bins = np.zeros((len(CAMPUS_IDS),101,13,13))
    bins[0,99,0,0] = 250
    bins[1,95,1,0] = 40
    bins[2,74,0,0] = 35
    bins[2,74,2,0] = 12
    cuts, before, after, retained = choose_thresholds(bins)
    assert cuts[1] <= .95 and cuts[2] > 1 and after[1] > before[1] and retained
    route = bins.copy()
    route[1,95,1,0] = 0
    route[0,95,1,0] = 40
    incumbent = route.sum(axis=(0,1))
    incumbent[1,1],incumbent[1,0] = 40,0
    assert not choose_thresholds(bins,route,incumbent)[3]


def test_ground_contact_optical_distance_requires_foreground_and_independent_calibration_exposures():
    pytest.importorskip("torch")
    from intelligence.training.drone_urban.ground_contact import calibrate, retains_validation, select, train_class

    model = dict(center=[0],scale=[1],hidden=[[0]],hidden_bias=[0],
                 output=[[0],[0]],output_bias=[4,0])
    rows = [dict(scene=str(i),n=20,hits=19,features=[1.],nominal=4.,
                 samples=[[1.2,4.9,7.1]]*12) for i in range(10)]
    selection = select(rows,model)
    assert selection["validation"]["mae_m"] == pytest.approx(.1)
    assert calibrate(rows,model,selection)["exposures"] == 10
    assert calibrate([{**r,"scene":"overlap"} for r in rows],model,selection) is None
    assert select(rows+[{**r,"hits":1} for r in rows],model) is None
    assert train_class([],51) is None
    old=selection["validation"]
    assert retains_validation(old,selection)
    assert not retains_validation(old,None)
    assert not retains_validation(old,{"validation":{**old,"exposures":2}})
    assert not retains_validation(old,{"validation":{**old,"mae_m":.5}})


def test_real_perspective_photo_preserves_axes_and_excludes_unseen_fisheye_pixels():
    pytest.importorskip("cv2")
    import numpy as np
    from user_application.apps.drone_urban_training.check_campus_photos import photographic_input

    y, x = np.indices((5, 5), dtype=np.uint8)
    labels = 5 * y + x
    photo = np.repeat(labels[:, :, None], 3, axis=2)
    lens, truth = photographic_input(photo, labels, 9, math.radians(98), 3)
    assert truth[4, 4] == lens[4, 4, 0] == labels[2, 2]
    assert truth[4, 3] == labels[2, 1]
    assert truth[3, 4] == labels[1, 2]
    assert truth[5, 4] == labels[3, 2]
    assert truth[4, 5] == labels[2, 3]
    assert np.all(truth[[0, -1], :] == 255)
    assert np.all(lens[truth == 255] == 0)


def test_camera_augmentation_keeps_the_central_ray_and_masks_all_unobserved_rgb_and_labels():
    torch = pytest.importorskip("torch")
    pytest.importorskip("playwright")
    from intelligence.training.drone_urban.campus_training import camera_augmentation, perspective_slopes

    torch.manual_seed(73)
    image = torch.full((48, 3, 33, 33), .45)
    slopes = perspective_slopes(33, 196, image.device)
    altered, keep = camera_augmentation(image, slopes)
    full = keep.flatten(1).all(1)
    assert full.any() and (~full).any() and keep[:, 16, 16].all()
    assert not keep[~full, 0, :].any()
    assert altered.permute(0, 2, 3, 1)[~keep].abs().sum() == 0
    assert torch.all(altered[:, :, 16, 16] > 0) and altered.max() <= 1
    assert altered[:, 0, 16, 16].std() > .01


def open_course(key, wind, level="standard", *, logger=None):
    site, courses = campus_courses(FIELDS)
    course = courses[key].at_observation_level(level)
    local = launch_site(site, course)
    cfg = read_catalog(FIELDS / "konkuk_campus.json", load_profiles(), ASSETS)
    model, scenario, mode = select_flight(cfg, {"model": "camera", "scenario": "free", "mode": "normal"})
    origin = local["origin"]
    native = DroneRuntime("camera", heading_deg=course.heading_deg, wind_ned_mps=wind,
                          home=(origin["latitude"], origin["longitude"], origin["orthometric_height_m"]))
    if course.landing:
        from engine.simulation.campus_street_traffic import CampusLandingRouteTraffic, CampusLandingTraffic
        from solutions.aam.flight_simulation.mission.campus_landing import CampusLandingFlight

        area = course.landing["area"]
        traffic = (CampusLandingRouteTraffic(area, site, course.launch_ne_m)
                   if key == "campus_landing_route" else CampusLandingTraffic(area))
        return CampusLandingFlight(native, local, model, scenario, mode=mode, course=course, logger=logger,
                                   traffic=traffic, wind_ned_mps=wind)
    return CampusObservationFlight(native, local, model, scenario, mode=mode, course=course, logger=logger,
                                   wind_ned_mps=wind)


def test_direct_control_begins_in_a_hover_and_follows_the_pilots_keys():
    flight = open_course("campus_lakeside", (0., 0., 0.), "low")
    flight.start_airborne()
    start = flight.snapshot()
    # In the air over the launch point at the course height, the pilot's from the first state.
    assert start["phase"] == "flying" and not start["grounded"] and start["urban_course"]["manual"]
    assert abs(start["altitude_m"] - flight.course.cruise_height_m) < .2
    assert math.hypot(start["north_m"], start["east_m"]) < .5

    def fly(seconds, **axes):
        for _ in range(round(seconds / .04)):
            flight.set_input(axes)
            state = flight.step(.04)
        return state

    def along_body(a, b):
        heading = math.radians(a["heading_deg"])
        north, east = b["north_m"] - a["north_m"], b["east_m"] - a["east_m"]
        return north * math.cos(heading) + east * math.sin(heading), east * math.cos(heading) - north * math.sin(heading)

    # Left alone it holds its place: the course is not flown for it.
    held = fly(3.)
    assert math.hypot(held["north_m"] - start["north_m"], held["east_m"] - start["east_m"]) < .3
    assert held["urban_course"]["manual"] and held["urban_course"]["segment"] == 0

    ahead = fly(4., forward=1)
    forward, right = along_body(held, ahead)
    assert forward > 12 and abs(right) < 1
    # By hand it goes no faster than the course is flown.
    assert 5.3 < math.hypot(ahead["north_mps"], ahead["east_mps"]) < 6.3
    stopped = fly(3.)
    aside = fly(3., right=1)
    forward, right = along_body(stopped, aside)
    assert right > 8 and abs(forward) < 1
    before = fly(3.)
    turned = fly(2., yaw=1)
    assert 60 < (turned["heading_deg"] - before["heading_deg"]) % 360 < 170
    level = fly(2.)
    climbed = fly(2., climb=1)
    assert climbed["altitude_m"] - level["altitude_m"] > 3

    # Set down by hand it stays the pilot's, and lifts off again on the climb key.
    down = climbed
    for _ in range(100):
        if down["grounded"]:
            break
        down = fly(.2, climb=-1)
    assert down["grounded"] and down["phase"] == "ready"
    rest = fly(1.)
    assert rest["phase"] == "ready" and rest["urban_course"]["manual"]
    up = fly(4., climb=1)
    assert up["phase"] == "flying" and up["altitude_m"] > 3 and up["urban_course"]["manual"]
    assert up["urban_course"]["horizontal_m"] > 25


def test_visual_landing_surface_fits_the_surveyed_forecourt():
    from solutions.aam.flight_simulation.mission.scenarios import contains, distance_to_edge

    site, courses = campus_courses(FIELDS)
    course = courses["campus_landing"]
    landing = course.description()["landing"]
    area = landing["area"]
    north = course.launch_ne_m[0] + area["north_m"]
    east = course.launch_ne_m[1] + area["east_m"]
    plaza = next(p["points"] for p in site["paved"] if p["kind"] == "plaza")
    assert contains(plaza, north, east)
    assert distance_to_edge(plaza, north, east) > area["radius_m"]
    assert {pad["symbol"] for pad in landing["pads"]} == {"H", "V"}
    assert len(landing["pads"]) == 2
    for pad in landing["pads"]:
        assert math.hypot(pad["north_m"] - area["north_m"], pad["east_m"] - area["east_m"]) + (
            pad["side_m"] / math.sqrt(2)) < area["radius_m"]


def ready_to_land(flight):
    visual_report(flight, flight.snapshot(), armed=False)
    flight.action("takeoff")
    for index in range(500):
        state = flight.step(.04)
        if state["visual_landing"]["phase"] == "ready":
            break
        if index % 3 == 0:
            visual_report(flight, state, armed=False)
    assert state["visual_landing"]["phase"] == "ready"
    assert not state["grounded"] and not state["obstacle"]
    assert state["altitude_m"] == pytest.approx(4.8, abs=.35)
    return state


def visual_report(flight, state, target=None, *, armed=True, hold=False, target_time_s=None):
    observed = dict(time_s=state["time_s"], armed=armed, hold=hold, target=target)
    if target is not None:
        observed["target_time_s"] = state["time_s"] if target_time_s is None else target_time_s
    flight.action("visual_landing", observed)


@pytest.mark.parametrize("source,offset,wind", [
    ("H", (-3., 0.), (0., 0., 0.)),
    ("V", (3., 0.), (2.6, -.9, 0.)),
    ("point", (.2, 2.1), (-.8, 2.1, 0.)),
])
def test_extended_route_visits_the_lakeside_and_lands_from_camera_guidance(source, offset, wind):
    from solutions.aam.flight_simulation.mission.scenarios import contains, distance_to_edge

    site, courses = campus_courses(FIELDS)
    assert "campus_landing_route" in courses
    course = courses["campus_landing_route"]
    area = course.landing["area"]
    aim = dict(source=source, north_m=area["north_m"] + offset[0], east_m=area["east_m"] + offset[1])
    trees = [*site["trees"], *site["observation_trees"]]
    flight = open_course(course.key, wind)
    try:
        state = flight.snapshot()
        visual_report(flight, state, armed=False)
        flight.action("takeoff")
        state = flight.step(.04)
        seen, entered, segments = {}, {}, set()
        clear_plaza = saw_traffic_hold = interrupted = False
        report_target = False
        for index in range(3300):
            visual = state["visual_landing"]
            phase = visual["phase"]
            entered.setdefault(phase, state)
            segments.add(state["urban_course"]["segment"])
            n, e = state["north_m"], state["east_m"]
            h = state["altitude_m"]
            assert state["phase"] != "collision" and not state["obstacle"]
            assert math.hypot(n - area["north_m"], e - area["east_m"]) > 4 or "approach_high" in entered
            for tn, te, th, *_ in trees:
                distance = math.hypot(n + course.launch_ne_m[0] - tn, e + course.launch_ne_m[1] - te)
                assert h > th + 1. or distance > .8 * th + .5
            if phase == "cruise":
                for actor in state["urban_actors"]:
                    position = actor["north_m"], actor["east_m"], actor["height_m"]
                    if math.dist((n, e, h), position) < 48:
                        poses = seen.setdefault(actor["kind"], set())
                        poses.add(tuple(round(value) for value in position))
            near_pad = math.hypot(n - area["north_m"], e - area["east_m"]) < 15
            if phase == "approach_high" and near_pad:
                clear_plaza |= all(math.hypot(a["north_m"] - area["north_m"], a["east_m"] - area["east_m"]) > 15
                                   for a in state["urban_actors"])
            if phase == "ready":
                if source == "H" and not interrupted:
                    flight.action("visual_landing", dict(time_s=None, armed=True, hold=True, target=None))
                    state = flight.step(.04)
                    assert not state["grounded"] and state["visual_landing"]["phase"] == "holding"
                    assert state["visual_landing"]["target"] is None
                    saw_traffic_hold = state["visual_landing"]["traffic_hold"]
                    interrupted = True
                    continue
                report_target = True
            if phase == "holding" and interrupted:
                report_target = True
            if index % 3 == 0:
                visual_report(flight, state, aim if report_target and h > .65 else None, armed=report_target)
            state = flight.step(.04)
            if state["urban_course"]["complete"]:
                break
        assert 300 < course.chainage[-1] < 380
        assert segments == set(range(len(course.points) - 1))
        assert entered["cruise"]["altitude_m"] > 37
        assert entered["approach_high"]["altitude_m"] > 36
        assert 8.2 < entered["ready"]["altitude_m"] < 8.8
        assert len(entered) >= 6
        assert all(len(seen[kind]) >= 3 for kind in ("person", "bicycle", "car", "bus", "bird", "drone"))
        assert clear_plaza
        assert saw_traffic_hold or source != "H"
        assert state["grounded"] and state["urban_course"]["complete"]
        assert state["visual_landing"]["phase"] == "landed"
        assert math.hypot(state["north_m"], state["east_m"]) > 185
        assert math.hypot(state["north_m"] - aim["north_m"], state["east_m"] - aim["east_m"]) < .40
        position = (state["north_m"] + course.launch_ne_m[0], state["east_m"] + course.launch_ne_m[1])
        assert any(contains(p["points"], *position) and distance_to_edge(p["points"], *position) > 2.
                   for p in site["paved"])
    finally:
        flight.close()


def test_departure_scan_stages_one_walker_through_the_launch_area_then_clears():
    flight = open_course("campus_landing", (0., 0., 0.))
    try:
        for _ in range(200):
            state = flight.step(.04)
        scan_time = state["time_s"]
        assert state["grounded"] and not state["urban_actors"]
        flight.action("departure_scan")
        tracks = []
        for index in range(170):
            state = flight.step(.04)
            assert state["grounded"] and state["visual_landing"]["departure_scan_s"] == scan_time
            if index == 25:
                flight.action("departure_scan")
            if state["urban_actors"]:
                actor, = state["urban_actors"]
                assert actor["kind"] == "person" and actor["height_m"] == 0
                tracks.append((actor["north_m"], actor["east_m"]))
        assert tracks[0][0] < -2 and tracks[-1][0] > 4
        assert min(math.hypot(*point) for point in tracks) < 1.2
        assert all(a[0] < b[0] for a, b in zip(tracks, tracks[1:]))
        assert not state["urban_actors"]
    finally:
        flight.close()


def test_visual_departure_waits_for_a_fresh_unarmed_camera_clear():
    flight = open_course("campus_landing", (0., 0., 0.))
    try:
        with pytest.raises(ValueError):
            flight.action("takeoff")
        visual_report(flight, flight.snapshot(), armed=False)
        for _ in range(20):
            state = flight.step(.04)
        assert state["grounded"] and not any(state["rotors_rpm"])
        with pytest.raises(ValueError):
            flight.action("takeoff")
        visual_report(flight, state, armed=False)
        flight.action("takeoff")
        for index in range(60):
            state = flight.step(.04)
            if index % 3 == 0:
                visual_report(flight, state, armed=False)
        assert not state["grounded"] and not state["visual_landing"]["armed"]
    finally:
        flight.close()


@pytest.mark.parametrize("phase,interruption", [("departure", "explicit_hold"), ("approach", "stale")])
def test_visual_transit_hovers_until_an_updated_clear(phase, interruption):
    flight = open_course("campus_landing", (0., 0., 0.))
    try:
        start = flight.snapshot()
        visual_report(flight, start, armed=False)
        flight.action("takeoff")
        for index in range(280):
            state = flight.step(.04)
            if index % 3 == 0:
                visual_report(flight, state, armed=False)
            in_motion = state["altitude_m"] > 1.2 if phase == "departure" else state["east_m"] > 1.1
            if state["visual_landing"]["phase"] == phase and in_motion:
                break
        assert state["visual_landing"]["phase"] == phase and in_motion
        if interruption == "explicit_hold":
            flight.action("visual_landing", dict(time_s=None, armed=False, hold=True, target=None))
            with pytest.raises(ValueError):
                visual_report(flight, start, armed=False)
        for _ in range(80):
            state = flight.step(.04)
        assert state["visual_landing"]["phase"] == "holding" and not state["grounded"]
        assert abs(state["climb_mps"]) < .4 and abs(state["east_mps"]) < .4
        assert state["east_m"] < 7
        for index in range(500):
            if index % 3 == 0:
                visual_report(flight, state, armed=False)
            state = flight.step(.04)
            if state["visual_landing"]["phase"] == "ready":
                break
        assert state["visual_landing"]["phase"] == "ready"
    finally:
        flight.close()


def test_unarmed_visual_approach_stays_airborne_while_pedestrians_and_birds_pass():
    flight = open_course("campus_landing", (0., 0., 0.))
    try:
        state = ready_to_land(flight)
        target = dict(north_m=-3, east_m=15.5, source="H")
        roster = {}
        for index in range(650):
            if index % 3 == 0:
                visual_report(flight, state, target, armed=False)
            state = flight.step(.04)
            for actor in state["urban_actors"]:
                roster[actor["id"]] = actor
            assert state["phase"] == "flying" and not state["grounded"]
            assert not state["urban_course"]["complete"] and state["altitude_m"] > 4
        people = [actor for actor in roster.values() if actor["kind"] == "person"]
        birds = [actor for actor in roster.values() if actor["kind"] == "bird"]
        assert len(people) >= 2 and len(birds) >= 3
        assert len({round(actor["heading_deg"] / 30) for actor in birds}) >= 3
        assert max(actor["height_m"] for actor in birds) - min(actor["height_m"] for actor in birds) > 2
        assert not state["urban_actors"]
    finally:
        flight.close()


@pytest.mark.parametrize("source,north,east,wind", [
    ("H", -2.75, 15.6, (0., 0., 0.)),
    ("V", 3., 15.5, (2.6, -.9, 0.)),
    ("point", .2, 17.6, (0., 15., 0.)),
])
def test_fresh_visual_target_guides_native_alignment_and_touchdown(source, north, east, wind):
    flight = open_course("campus_landing", wind)
    try:
        state = ready_to_land(flight)
        while state["urban_actors"]:
            state = flight.step(.04)
        target = dict(north_m=north, east_m=east, source=source)
        phases = set()
        for index in range(675):
            if index % 3 == 0:
                # The centre falls outside the useful near-field image, but exposure still clears hazards.
                visual_report(flight, state, target if state["altitude_m"] > .65 else None)
            state = flight.step(.04)
            phases.add(state["visual_landing"]["phase"])
            if state["urban_course"]["complete"]:
                break
        assert {"aligning", "descending", "landed"} <= phases
        assert state["grounded"] and state["urban_course"]["complete"]
        assert state["altitude_m"] == pytest.approx(0.)
        assert math.hypot(state["north_m"] - north, state["east_m"] - east) < .4
    finally:
        flight.close()


@pytest.mark.parametrize("interruption", ["timeout", "final_timeout", "hold", "outside_area", "invalid_target", "lost_target"])
def test_lost_or_unsafe_visual_authority_interrupts_native_descent(interruption):
    flight = open_course("campus_landing", (0., 0., 0.))
    try:
        state = ready_to_land(flight)
        target = dict(north_m=-3., east_m=15.5, source="H")
        cutoff = .8 if interruption == "final_timeout" else 2.
        for index in range(450):
            if index % 3 == 0:
                visual_report(flight, state, target)
            state = flight.step(.04)
            if state["visual_landing"]["phase"] == "descending" and state["altitude_m"] < cutoff:
                break
        assert state["visual_landing"]["phase"] == "descending"
        if interruption == "final_timeout":
            for _ in range(3):
                visual_report(flight, state)
                state = flight.step(.04)
            assert state["visual_landing"]["phase"] == "descending"
        elif interruption == "hold":
            visual_report(flight, state, hold=True)
        elif interruption == "outside_area":
            with pytest.raises(ValueError):
                visual_report(flight, state, dict(north_m=0., east_m=30., source="point"))
        elif interruption == "invalid_target":
            with pytest.raises(ValueError):
                visual_report(flight, state, dict(north_m=False, east_m=15.5, source="point"))
        elif interruption == "lost_target":
            visual_report(flight, state)
        for _ in range(95):
            state = flight.step(.04)
        assert state["visual_landing"]["phase"] == "holding"
        assert state["altitude_m"] > 1 and not state["grounded"]
        assert not state["urban_course"]["complete"]
    finally:
        flight.close()


def test_visual_landing_cannot_start_a_second_descent_from_an_older_exposure():
    flight = open_course("campus_landing", (0., 0., 0.))
    try:
        state = ready_to_land(flight)
        target = dict(north_m=-3., east_m=15.5, source="H")
        visual_report(flight, state, target)
        stopped = flight.step(.04)
        visual_report(flight, stopped, hold=True)
        with pytest.raises(ValueError):
            visual_report(flight, state, target)
        assert flight.step(.04)["visual_landing"]["phase"] == "holding"
        with pytest.raises(ValueError):
            flight.action("land")
        with pytest.raises(ValueError):
            flight.set_input({"climb": -1})
    finally:
        flight.close()


def test_clear_traffic_cannot_renew_stale_or_unstamped_landing_geometry():
    flight = open_course("campus_landing", (0., 0., 0.))
    try:
        state = ready_to_land(flight)
        target = dict(north_m=-3., east_m=15.5, source="H")
        with pytest.raises(ValueError):
            flight.action("visual_landing", dict(time_s=state["time_s"], target=target, armed=True, hold=False))
        state = flight.step(.04)
        optical_time = state["time_s"] - .43
        visual_report(flight, state, target, target_time_s=optical_time)
        assert flight.step(.04)["visual_landing"]["phase"] == "aligning"
        for _ in range(4):
            state = flight.step(.04)
        assert state["visual_landing"]["phase"] == "holding"
        with pytest.raises(ValueError):
            visual_report(flight, state, target, target_time_s=optical_time)
        assert flight.step(.04)["visual_landing"]["phase"] == "holding"
    finally:
        flight.close()


def test_contact_after_a_last_moment_hold_aborts_and_closes_the_trial(tmp_path):
    logger = RunLogger(tmp_path, "campus_landing", {})
    flight = open_course("campus_landing", (0., 0., 0.), logger=logger)
    try:
        state = ready_to_land(flight)
        target = dict(north_m=-3., east_m=15.5, source="H")
        last_observation = -math.inf
        for _ in range(750):
            if state["time_s"] - last_observation >= .12:
                visual_report(flight, state, target if state["altitude_m"] > .8 else None)
                last_observation = state["time_s"]
            state = flight.step(.004 if state["altitude_m"] < .045 else .04)
            if state["altitude_m"] < .001:
                break
        assert 0 < state["altitude_m"] < .001 and state["visual_landing"]["phase"] == "descending"
        visual_report(flight, state, hold=True)
        for _ in range(20):
            state = flight.step(.04)
            if state["grounded"]:
                break
        assert state["grounded"] and not state["urban_course"]["complete"]
        assert state["visual_landing"]["phase"] == "aborted" and not state["visual_landing"]["armed"]
        assert flight.step(.04)["visual_landing"]["phase"] == "aborted"
    finally:
        flight.close()
    assert json.loads(logger.manifest_path.read_text(encoding="utf8"))["status"] == "aborted"
    events = [json.loads(line) for line in logger.events_path.read_text(encoding="utf8").splitlines()]
    assert sum(event["event"] == "visual_landing_aborted" for event in events) == 1


def test_low_block_cruises_at_selected_height_and_lands_on_the_same_route():
    _, courses = campus_courses(FIELDS)
    standard = courses["campus_loop"]
    assert standard.cruise_height_m == 12
    assert standard.at_observation_level("low").points == standard.points
    with pytest.raises(ValueError):
        courses["campus_library"].at_observation_level("low")
    flight = open_course("campus_loop", (0., 0., 0.), "low")
    heights = []
    try:
        flight.action("takeoff")
        for _ in range(6500):
            state = flight.step(.04)
            route = state["urban_course"]
            if 20 < route["progress_m"] < 790:
                heights.append(state["altitude_m"])
            if route["complete"]:
                break
        assert state["grounded"] and route["complete"]
        assert route["planned_m"] == pytest.approx(815.7281, abs=.01)
        assert len(heights) > 2500
        assert max(abs(h - 5.5) for h in heights) < .4
    finally:
        flight.close()


@pytest.mark.parametrize("key,planned,reference", [
    ("campus_loop", 815.7281, 814.2835), ("campus_round_trip", 2849.3242, 2849.3242),
    ("campus_library", 201.9843, 201.9843),
    ("campus_library_corner", 350.1507, 350.1507),
    ("campus_arts", 279.3793, 279.3793),
    ("campus_street_users", 117.5789, 117.5789),
])
@pytest.mark.parametrize("wind", [(0., 0., 0.), (1., 0., 0.), (0., -1., 0.)])
def test_flight_follows_mapped_roads_and_returns(key, planned, reference, wind):
    flight = open_course(key, wind)
    errors = []
    flown = 0.
    previous = (0., 0.)
    try:
        flight.action("takeoff")
        for _ in range(int((planned / 2 + 90) / .04)):
            state = flight.step(.04)
            position = state["north_m"], state["east_m"]
            flown += math.dist(position, previous)
            previous = position
            route = state["urban_course"]
            assert not state["obstacle"], (state["obstacle"], position, route)
            if state["phase"] == "flying":
                errors.append(route["cross_track_m"])
            if route["complete"]:
                break
        assert state["grounded"] and route["complete"], route
        p95 = quantiles(errors, n=100)[94]
        landing = math.hypot(*previous)
        print(f"{key} wind={wind} time={state['time_s']:.2f}s actual={flown:.2f}m "
              f"3d={route['spatial_m']:.2f}m cross_p95={p95:.3f}m landing={landing:.3f}m")
        assert route["planned_m"] == pytest.approx(planned, abs=.01)
        assert route["road_reference_m"] == pytest.approx(reference, abs=.01)
        assert route["horizontal_m"] == pytest.approx(flown, abs=.001)
        assert flown == pytest.approx(planned, rel=.05)
        assert route["spatial_m"] > flown and p95 <= 2 and landing <= 1.5
    finally:
        flight.close()


def test_metric_range_training_uses_equal_intervals_and_observed_pixels_only():
    torch = pytest.importorskip("torch")
    from intelligence.training.drone_urban.campus_training import LOG_RANGE, metric_range_loss

    measured = torch.tensor([6., 6., 6., 32., 52., 12.]).log1p() / LOG_RANGE
    predicted = (torch.tensor([7., 7., 7., 36., 62., 24.]).log1p() / LOG_RANGE).requires_grad_()
    observed = torch.tensor([True, True, True, True, True, False])
    loss = metric_range_loss(predicted, measured, observed)
    assert float(loss.detach()) == pytest.approx((0.75 + 3.75) / 2, abs=1e-5)
    loss.backward()
    assert predicted.grad[3] > predicted.grad[0] > 0
    assert predicted.grad[4:].tolist() == [0, 0]
    assert metric_range_loss(predicted, measured, ~torch.ones_like(observed)) == 0


def test_weight_selection_keeps_class_quality_and_exports_one_interpolated_model(monkeypatch):
    torch = pytest.importorskip("torch")
    from intelligence.training.drone_urban import campus_validation
    from intelligence.training.drone_urban.campus_training import improves_incumbent, validation_weights

    model = torch.nn.Linear(1, 1, bias=False)
    initial = {"weight": torch.zeros(1, 1)}
    fitted = {"weight": torch.ones(1, 1)}
    semantic = {0: .40, .25: .42, .5: .418, .75: .398, 1: .39}
    seen = []

    def score(network, loader, device):
        f = network.weight.detach().item()
        seen.append(loader)
        return {"range": {"2–20": {"mae_m": 2-f}, "20–40": {"mae_m": 4-f}},
                "mean_iou": semantic[f], "iou": {"person": .1, "bird": None}}

    monkeypatch.setattr(campus_validation, "evaluate", score)
    selected, validation = validation_weights(model, initial, fitted, "val", "cpu")
    assert seen == ["val"] * 5
    assert selected == model.weight.item() == .5
    assert improves_incumbent(validation[selected], validation[0])
    assert not improves_incumbent(validation[1], validation[0])


def test_car_edges_are_supervised_on_both_observed_sides_and_vehicle_regression_blocks_publication():
    torch = pytest.importorskip("torch")
    from intelligence.training.drone_urban.campus_training import improves_incumbent, vehicle_boundary_loss

    label=torch.zeros(1,11,13,dtype=torch.long)
    label[:,3:8,4:9]=2
    valid=torch.ones_like(label,dtype=torch.bool)
    valid[:,:,0:3]=False
    p=torch.full(label.shape,.4,requires_grad=True)
    loss=vehicle_boundary_loss(p,label,valid)
    loss.backward()
    assert p.grad[0,3,4]<0 and p.grad[0,3,3]>0
    assert p.grad[0,5,6]==0 and p.grad[~valid].abs().sum()==0
    assert vehicle_boundary_loss(p,label,~torch.ones_like(valid))==0
    baseline={"iou":{"car":.38,"road":.29,"person":.03,"bird":0},
              "mean_iou":.4,"range":{"2–20":{"mae_m":2},"20–40":{"mae_m":3}}}
    candidate={**baseline,"range":{"2–20":{"mae_m":1},"20–40":{"mae_m":2}},
               "iou":{**baseline["iou"],"car":.31,"person":.09}}
    assert not improves_incumbent(candidate,baseline)
    candidate["iou"]["car"]=.38
    assert improves_incumbent(candidate,baseline)


def test_manual_takeover_and_pause_preserve_distance():
    flight = open_course("campus_loop", (0., 0., 0.))
    try:
        flight.action("takeoff")
        for _ in range(240):
            state = flight.step(.04)
        flight.set_input({"right": .4})
        state = flight.step(.04)
        assert state["urban_course"]["manual"]
        flight.action("pause")
        assert flight.step(.04)["urban_course"] == state["urban_course"]
    finally:
        flight.close()


def test_four_camera_imu_contains_each_physics_tick_without_attitude_truth():
    flight = open_course("campus_loop", (0., 0., 0.))
    try:
        frames = [flight.step(.04) for _ in range(3)]
        samples = [row for frame in frames for row in frame["camera_imu"]]
        assert len(samples) == 40 and all(len(row) == 8 for row in samples)
        assert [r[0] for r in samples] == list(range(1,41))
        assert [r[1] for r in samples] == pytest.approx([i*.003 for i in range(1,41)])
        assert all(frame["camera_imu"][-1][1] <= frame["time_s"] for frame in frames)
    finally:
        flight.close()


def test_small_subject_training_rewards_visible_pixels_and_suppresses_false_alarms():
    torch = pytest.importorskip("torch")
    pytest.importorskip("playwright")
    from intelligence.training.drone_urban.campus_capture import CLASSES
    from intelligence.training.drone_urban.campus_training import small_subject_loss

    logits = torch.zeros((1, len(CLASSES), 16, 16), requires_grad=True)
    person, bird = CLASSES.index("person"), CLASSES.index("bird")
    labels = torch.zeros((1, 16, 16), dtype=torch.long)
    labels[0, 2, 2], labels[0, 4, 6] = person, bird
    valid = torch.ones_like(labels, dtype=torch.bool)
    valid[0, 0, 0] = False
    with torch.no_grad():
        logits[0, person, 9, 11] = 5
    probabilities = logits.softmax(1)
    assert small_subject_loss(probabilities, labels, torch.zeros_like(valid)).item() == 0
    small_subject_loss(probabilities, labels, valid).backward()
    assert logits.grad[0, person, 2, 2] < 0 and logits.grad[0, bird, 4, 6] < 0
    assert logits.grad[0, person, 9, 11] > 0
    assert logits.grad[0, :, 0, 0].abs().sum() == 0


def test_retention_uses_only_correct_incumbent_pixels_and_rewards_correcting_its_mistakes():
    torch = pytest.importorskip("torch")
    pytest.importorskip("playwright")
    from intelligence.training.drone_urban.campus_training import CLASSES, retain_subjects

    person, bird = CLASSES.index("person"), CLASSES.index("bird")
    labels = torch.zeros((1, 8, 8), dtype=torch.long)
    labels[0, 1, 1] = person
    labels[0, 2, 2] = bird
    valid = torch.ones_like(labels, dtype=torch.bool)
    valid[0, 4, 5] = False
    teacher = torch.zeros((1, len(CLASSES), 8, 8))
    teacher[:, 0] = 4
    teacher[0, person, 1, 1] = 7
    student = teacher.clone()
    student[0, person, 1, 1] -= 3
    student[0, bird, 2, 2] += 8
    student[0, bird, 4, 4:6] += 8
    student.requires_grad_()
    assert retain_subjects(teacher.softmax(1), teacher, labels, valid) == 0
    retain_subjects(student.softmax(1), teacher, labels, valid).backward()
    assert student.grad[0, person, 1, 1] < 0 and student.grad[0, bird, 4, 4] > 0
    assert student.grad[0, :, 2, 2].abs().sum() == student.grad[0, :, 4, 5].abs().sum() == 0

def test_walking_companions_are_separate_ground_actors_on_the_busy_block():
    from engine.simulation.campus_street_traffic import CampusStreetTraffic

    site, courses = campus_courses(FIELDS)
    launch = courses["campus_loop"].launch_ne_m
    busy = CampusStreetTraffic(site, launch, crossings=True)
    assert all(a["kind"] != "dog" for a in CampusStreetTraffic(site, launch).sample(30))
    earlier = {a["id"]: a for a in busy.sample(30)}
    current = {a["id"]: a for a in busy.sample(31)}
    dogs = [a for a in current.values() if a["kind"] == "dog"]
    assert len(dogs) == 6
    for dog in dogs:
        walker = current[dog["id"][4:]]
        assert walker["kind"] == "person" and dog["height_m"] == 0
        assert 1.2 < math.hypot(dog["north_m"]-walker["north_m"], dog["east_m"]-walker["east_m"]) < 2
    assert any(a["travel_m"] > earlier[a["id"]]["travel_m"] for a in dogs)
