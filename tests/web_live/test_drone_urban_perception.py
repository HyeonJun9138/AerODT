import io
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from communication.web.domains.drone.urban_routes import add_urban_routes
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception


def test_wide_camera_process_starts_on_rgb_and_recovers_after_a_worker_exit(tmp_path):
    from user_application.apps.web_dashboard.domains.wide_camera_process import WideCameraProcess

    worker = WideCameraProcess(tmp_path / 'missing_model', tmp_path / 'missing_parking.onnx')
    assert worker.process is None
    try:
        with pytest.raises(FileNotFoundError):
            worker.detect(b'image', rgba=False, rgb_tiles=False)
        first = worker.process
        slot = worker.buffers[0].name
        assert first.is_alive()
        first.terminate()
        first.join(5)
        with pytest.raises(FileNotFoundError):
            worker.detect(b'image', rgba=False, rgb_tiles=False)
        second = worker.process
        assert second.pid != first.pid and second.is_alive()
        assert [p.name for p in worker.buffers] == [slot]
    finally:
        worker.close()
    assert not second.is_alive() and worker.process is None and not worker.buffers


@pytest.mark.parametrize("backend", ["numpy", "openvino"])
def test_wide_camera_retained_input_survives_slot_reuse_and_preserves_inference_error(monkeypatch, backend):
    from multiprocessing import Pipe
    from multiprocessing.shared_memory import SharedMemory
    from unittest.mock import MagicMock
    from user_application.apps.web_dashboard.domains import camera_instances, wide_camera_process

    retained = []
    request = None
    if backend == "openvino":
        ov = pytest.importorskip("openvino")
        ops = ov.opset13
        tiles = ops.parameter([5], np.uint8, name="tiles")
        model = ov.Model([ops.add(tiles, ops.constant(np.ones(5, np.uint8)))], [tiles])
        request = ov.Core().compile_model(model, "CPU", {"INFERENCE_NUM_THREADS": 1}).create_infer_request()

    def detect(data, *, rgba, rgb_tiles):
        assert rgb_tiles and not rgba
        view = np.frombuffer(data, dtype=np.uint8)
        assert not view.flags.writeable
        if request is None:
            retained.append(view)
        else:
            output = request.infer({"tiles": view}, share_inputs=True)
            assert output[0].tolist() == [data[0] + 1] * 5
        if data[0] == 2:
            raise RuntimeError("detector rejected frame")
        return {"pixel": int(data[0])}

    monkeypatch.setattr(wide_camera_process, "_load_optical_runtime", lambda: None)
    monkeypatch.setattr(camera_instances, "WideTrafficDetector", lambda *args, **kwargs: SimpleNamespace(detect=detect))
    slot = SharedMemory(create=True, size=8)
    try:
        for pixel in (1, 2, 3):
            slot.buf[:] = bytes([pixel]) * slot.size
            response, reply = Pipe(duplex=False)
            messages = MagicMock()
            messages.recv.side_effect = [(reply, slot.name, 5, False, True), None]
            with response:
                wide_camera_process._serve(messages, None, None)
                assert response.recv() == (("error", "detector rejected frame") if pixel == 2 else
                                           ("ok", {"pixel": pixel}))
        if request is None:
            assert [view.tolist() for view in retained] == [[1] * 5, [2] * 5, [3] * 5]
    finally:
        retained.clear()
        slot.close()
        slot.unlink()


@pytest.mark.parametrize("high_available", [True, False])
def test_wide_camera_process_keeps_altitude_checkpoint_with_its_exposure(monkeypatch, high_available):
    from multiprocessing import Pipe
    from multiprocessing.shared_memory import SharedMemory
    from unittest.mock import MagicMock
    from user_application.apps.web_dashboard.domains import camera_instances, wide_camera_process

    constructed = []

    def detector(_model, *, parking_observer_path, high_vehicles=False):
        constructed.append(high_vehicles)
        if high_vehicles and not high_available:
            raise ValueError("Wide traffic model checksum mismatch")
        return SimpleNamespace(detect=lambda pixels, **_: {"pixel": pixels[0], "high": high_vehicles})

    monkeypatch.setattr(wide_camera_process, "_load_optical_runtime", lambda: None)
    monkeypatch.setattr(camera_instances, "WideTrafficDetector", detector)
    messages = MagicMock()
    slot = SharedMemory(create=True, size=3)
    slot.buf[0] = 42
    requests = []
    try:
        for high in (False, True, False, True):
            response, reply = Pipe(duplex=False)
            requests.append((response, reply, high))
        messages.recv.side_effect = [
            (reply, slot.name, 3, False, True, high) for _, reply, high in requests
        ] + [None]
        wide_camera_process._serve(messages, None, None)
        for response, _, high in requests:
            assert response.poll(2)
            assert response.recv() == ("ok", {"pixel": 42, "high": high and high_available})
        assert sorted(constructed) == [False, True]
    finally:
        for response, reply, _ in requests:
            response.close()
            reply.close()
        slot.close()
        slot.unlink()


def test_wide_traffic_detector_verifies_and_identifies_each_checkpoint(tmp_path, monkeypatch):
    from user_application.apps.web_dashboard.domains import camera_instances

    stock, raised = b"stock weights", b"roof weights"
    stock_hash = hashlib.sha256(stock).hexdigest()
    raised_hash = hashlib.sha256(raised).hexdigest()
    (tmp_path / "wide_traffic.json").write_text(json.dumps({
        "sha256": stock_hash, "side": 448, "stride": 4,
        "high_altitude_vehicles": {"minimum_height_m": 27, "sha256": raised_hash},
    }), encoding="utf-8")
    (tmp_path / "wide_traffic.onnx").write_bytes(stock)
    high_model = tmp_path / "wide_traffic_high.onnx"
    high_model.write_bytes(raised)
    monkeypatch.setattr(camera_instances, "_wide_traffic_session", lambda weights: weights)
    monkeypatch.setattr(camera_instances.WideTrafficDetector, "detect_tiles", lambda *args: [])
    exposure = bytes(6 * 448**2 * 3)

    default = camera_instances.WideTrafficDetector(tmp_path)
    assert default.engine == stock
    assert default.detect(exposure, rgb_tiles=True) == {"sha256": stock_hash, "rows": []}
    high = camera_instances.WideTrafficDetector(tmp_path, high_vehicles=True)
    assert high.engine == raised
    assert high.detect(exposure, rgb_tiles=True) == {"sha256": raised_hash, "rows": []}
    high_model.write_bytes(b"changed weights")
    with pytest.raises(ValueError, match="checksum mismatch"):
        camera_instances.WideTrafficDetector(tmp_path, high_vehicles=True)


def test_model_that_answers_parked_cars_itself_leaves_the_second_car_detector_out(tmp_path, monkeypatch):
    from user_application.apps.web_dashboard.domains import camera_instances

    weights = b"weights"
    monkeypatch.setattr(camera_instances, "_wide_traffic_session", lambda raw: raw)
    registry = {"sha256": hashlib.sha256(weights).hexdigest(), "side": 448, "stride": 4}
    (tmp_path / "wide_traffic.onnx").write_bytes(weights)
    (tmp_path / "wide_traffic.json").write_text(json.dumps(registry), encoding="utf-8")
    observer = tmp_path / "observer.onnx"
    assert camera_instances.WideTrafficDetector(tmp_path, parking_observer_path=observer).parking_observer_path == observer
    (tmp_path / "wide_traffic.json").write_text(json.dumps({**registry, "auxiliary_car_observer": False}), encoding="utf-8")
    alone = camera_instances.WideTrafficDetector(tmp_path, parking_observer_path=observer)
    assert alone.parking_observer_path is None and alone.reserve_parking() is None


def test_high_altitude_checkpoint_on_an_earlier_base_keeps_its_own_registry(tmp_path, monkeypatch):
    from user_application.apps.web_dashboard.domains import camera_instances

    stock, raised = b"retrained base", b"roof weights on the earlier base"
    stock_hash, raised_hash = (hashlib.sha256(raw).hexdigest() for raw in (stock, raised))

    def register(folder):
        (tmp_path / "wide_traffic.json").write_text(json.dumps({
            "sha256": stock_hash, "side": 448, "stride": 4, "thresholds": [.5],
            "high_altitude_vehicles": {"minimum_height_m": 27, "sha256": raised_hash, "folder": folder},
        }), encoding="utf-8")

    register("high_altitude")
    (tmp_path / "wide_traffic.onnx").write_bytes(stock)
    earlier = tmp_path / "high_altitude"
    earlier.mkdir()
    earlier_registry = {"sha256": "earlier base", "side": 448, "stride": 4, "thresholds": [.3],
                        "high_altitude_vehicles": {"minimum_height_m": 27, "sha256": raised_hash}}
    (earlier / "wide_traffic.json").write_text(json.dumps(earlier_registry), encoding="utf-8")
    (earlier / "wide_traffic_high.onnx").write_bytes(raised)
    monkeypatch.setattr(camera_instances, "_wide_traffic_session", lambda weights: weights)
    monkeypatch.setattr(camera_instances.WideTrafficDetector, "detect_tiles", lambda *args: [])

    default = camera_instances.WideTrafficDetector(tmp_path)
    assert default.engine == stock and default.report["thresholds"] == [.5]
    high = camera_instances.WideTrafficDetector(tmp_path, high_vehicles=True)
    assert high.engine == raised
    assert high.report["thresholds"] == [.3] and high.report["sha256"] == raised_hash
    assert high.detect(bytes(6 * 448**2 * 3), rgb_tiles=True) == {"sha256": raised_hash, "rows": []}

    earlier_registry["high_altitude_vehicles"]["sha256"] = "another graph"
    (earlier / "wide_traffic.json").write_text(json.dumps(earlier_registry), encoding="utf-8")
    with pytest.raises(ValueError, match="does not match its registration"):
        camera_instances.WideTrafficDetector(tmp_path, high_vehicles=True)
    for name in ("", "..", "../elsewhere", "nested/folder", "nested\\folder", 3):
        register(name)
        with pytest.raises(ValueError, match="plain name"):
            camera_instances.WideTrafficDetector(tmp_path, high_vehicles=True)


def test_wide_perception_selects_the_optional_detector_only_at_calibrated_height(lab, monkeypatch):
    choices = []

    def detect(data, *, rgba, rgb_tiles, high_vehicles=False):
        assert data == b"camera"
        assert rgb_tiles and not rgba
        choices.append(high_vehicles)
        return {"sha256": "roof" if high_vehicles else "stock", "rows": []}

    monkeypatch.setattr(lab.wide_detector, "detect", detect)
    lab.high_altitude_vehicles = {"minimum_height_m": 27, "sha256": "roof"}
    for height, sha in [(None, "stock"), (26.99, "stock"), (27, "roof"), (38, "roof")]:
        assert lab.wide_traffic(b"camera", rgb_tiles=True, height_m=height)["sha256"] == sha
    lab.high_altitude_vehicles = None
    assert lab.wide_traffic(b"camera", rgb_tiles=True, height_m=38)["sha256"] == "stock"
    assert choices == [False, False, True, True, False]


def test_facing_model_uses_the_matching_lens_and_emits_only_supported_directions():
    from intelligence.training.drone_urban.vehicle_facing_output import vehicle_facings

    rig=dict(hfov_deg=196,mounts=[dict(direction_frd=[0,1,0],image_up_frd=[0,0,-1])]*4)
    atlas=np.zeros((128,128,3),np.uint8)
    atlas[:64,64:]=[74,64,142]
    rows=[[0,2,220,240,240,400,400],[1,11,220,240,240,400,400],[0,11,205,240,240,400,400]]
    def infer(rgb,features):
        np.testing.assert_allclose(rgb[0].mean((1,2)),np.array([74,64,142])/255,atol=.001)
        assert not rgb[1].any()
        np.testing.assert_allclose(features,[[0,0,1,0],[0,0,1,0]],atol=1e-6)
        return [[0,1],[.1,.1]]
    # Looking east, a vehicle facing to the camera's right points south.
    assert vehicle_facings(atlas,rows,rig,(12,0,0),{'11':.4},infer)==[[1,180.,1.]]


def test_objectness_filter_keeps_grid_indices_and_competing_categories():
    from user_application.apps.web_dashboard.domains.camera_instances import CameraInstances

    detector=CameraInstances.__new__(CameraInstances)
    detector.grid=np.column_stack((np.arange(8),np.ones(8))).astype(np.float32)
    detector.stride=np.full((8,1),16,np.float32)
    output=np.zeros((8,85),dtype=np.float32)
    assert detector.decode(output,1)==[]
    output[2,[4,5]]=[.9,.8]
    output[5,[4,5,24]]=[.9,.8,.95]
    output[7,[4,7]]=[1.,.85]
    rows=detector.decode(output,1)
    assert [r[:2] for r in rows]==[[1,2],[1,1]]
    assert rows[0][3:]==detector.corners(output,7) and rows[1][3:]==detector.corners(output,2)
    output[1,:5]=[-9,.4,12,-20,.012]
    cached=detector.proposal_corners(output)
    for index in [1,2,5,7]:
        assert cached(output,index)==detector.corners(output,index)
    assert detector.decode(output,1,corners=cached)==rows


def test_unavailable_or_stale_facing_registration_preserves_the_optical_rows(lab):
    run='20261204T000000Z-acde0123'
    source={'sha256':'lens'}
    street={'run_id':'street'}
    pointer=dict(run_id=run,street_run='old',source_sha256='lens',thresholds={'11':.4},sha256='wrong')
    lab.registry.mkdir(parents=True)
    registry=lab.registry/'campus_vehicle_facing.json'
    registry.write_text(json.dumps(pointer),'utf8')
    rows=[[1,11,220,240,240,400,400]]
    assert lab.detection_facings(b'unknown',rows,[],source,street,(12,0,0))=={}
    folder=lab.directory(run)
    folder.mkdir(parents=True)
    (folder/'heading.onnx').write_bytes(b'changed')
    registry.write_text(json.dumps(dict(pointer,street_run='street')),'utf8')
    assert lab.detection_facings(b'unknown',rows,[],source,street,(12,0,0))=={}
    assert rows==[[1,11,220,240,240,400,400]]


def test_general_detector_facing_uses_its_own_hash_thresholds_and_row_indices(lab,monkeypatch):
    from user_application.apps.web_dashboard.domains import drone_urban

    run='20261204T000000Z-acde0123'
    weights=b'calibrated heading'
    lab.registry.mkdir(parents=True)
    folder=lab.directory(run);folder.mkdir(parents=True)
    (folder/'heading.onnx').write_bytes(weights)
    pointer=dict(run_id=run,sha256=hashlib.sha256(weights).hexdigest(),street_run='street',source_sha256='lens',
                 thresholds={'11':.45},legacy_thresholds={'12':.8},legacy_sha256=drone_urban.MODEL_SHA256)
    registered=lab.registry/'campus_vehicle_facing.json'
    registered.write_text(json.dumps(pointer),'utf8')
    # A low-support van and high-support bus share row zero in their own detector.
    def inference(_,batch):
        return [np.array([[.75,0] if f[2] else [0,.9] for f in batch['features']])]
    monkeypatch.setattr(drone_urban,'optical_session',lambda *a,**kw:SimpleNamespace(run=inference))
    rig=dict(hfov_deg=196,mounts=[dict(direction_frd=[1,0,0],image_up_frd=[0,0,-1])]*4)
    campus=dict(calibration=rig,sha256='lens')
    stream=io.BytesIO();Image.new('RGB',(128,128)).save(stream,'JPEG')
    def facing(street_rows):
        return lab.detection_facings(stream.getvalue(),street_rows,[[1,12,221,240,240,400,400]],campus,{'run_id':'street'},(5,0,0))
    street_rows=[[0,11,225,240,240,400,400]]
    assert facing(street_rows)=={'facings':[[0,0,.75]],'legacy_facings':[[0,90,.9]]}
    assert facing([])=={'legacy_facings':[[0,90,.9]]}
    registered.write_text(json.dumps(dict(pointer,legacy_sha256='other')),'utf8')
    assert facing(street_rows)=={'facings':[[0,0,.75]]}


def test_vehicle_heading_training_boxes_require_a_unique_same_kind_and_camera():
    pytest.importorskip('torch')
    from user_application.apps.drone_urban_training.vehicle_heading import matched_detector_crops

    box=np.array([.25,.25,.75,.75])
    ref=[(17,12,box),(18,2,box)]
    rows=[[3,12,210,160,160,480,480]]
    got=list(matched_detector_crops(rows,3,ref))
    assert [(key,kind) for key,kind,_ in got]==[(17,12)]
    assert not list(matched_detector_crops(rows,1,ref))
    assert not list(matched_detector_crops(rows,3,[*ref,(19,12,box+.01)]))


def test_bus_calibration_scores_lateral_centre_in_the_receiver_axes():
    pytest.importorskip("sklearn")
    from user_application.apps.drone_urban_training.road_user_observation import geometry_errors

    rows = [dict(x=[0], base=10, height=2.5, ray=ray, origin=[.1, 0, .2],
                 target=[10, 1.5, 3, 5, *point])
            for ray, point in (([0, 0, -1], [-1.15, -1, -9.8]), ([1, 0, 0], [10.1, -1, -1.05]))]
    model = SimpleNamespace(predict=lambda x: np.tile([0, 1.5, 3, 5, 1.25], (len(x), 1)))
    distance, error, _ = geometry_errors(rows, model)
    np.testing.assert_allclose(distance, [10, 10])
    np.testing.assert_allclose(error, 0, atol=1e-9)


def test_bus_occlusion_requires_three_distinct_heights_and_the_named_nearer_bus(monkeypatch):
    from user_application.apps.drone_urban_training import evaluate_pedestrian_encounters as evaluator

    person=dict(north_m=10,east_m=0)
    pose=dict(north_m=0,east_m=0,heading_deg=0,roll_deg=0,pitch_deg=0)
    rig=dict(hfov_deg=196,mounts=[dict(offset_frd_m=[0,0,0])]*4)
    code=np.full((32,32),int(4094*np.log(5)/np.log(129)),dtype=np.uint16)
    ids=np.full(code.shape,17)
    def run():
        return evaluator.blocking_rays(code,ids,person,17,pose,rig,2)
    monkeypatch.setattr(evaluator,"lens_pixel",lambda vector,*_:np.array([.5,.5]) if vector[2]>1.5 else np.array([2.,2.]))
    assert run()==(4,4,1)
    monkeypatch.setattr(evaluator,"lens_pixel",lambda *_:np.array([.5,.5]))
    assert run()==(12,12,3)
    ids[:]=19
    assert run()==(12,0,0)
    ids[:]=17
    code[:]=int(4094*np.log(31)/np.log(129))
    assert run()==(12,0,0)


def test_encounter_scoring_distinguishes_missing_returns_from_preserved_ids():
    from user_application.apps.drone_urban_training.evaluate_pedestrian_encounters import encounter_events

    def frame(t,visible,track):
        return dict(time_s=t,fully_blocked=not visible,people=[dict(id="p",visible=visible,track=track)])
    frames=[frame(0,True,7),frame(.2,True,None),frame(.4,False,None),frame(.6,False,None),
            frame(.8,True,None),frame(1,True,7)]
    episode=encounter_events(frames,"bus")["episodes"][0]
    assert episode["bracketed"] and episode["same_id_at_return"] is None
    assert episode["same_id_within_600ms"] and episode["identified_after_s"]==.2
    assert not encounter_events(frames[2:],"bus")["episodes"][0]["bracketed"]
    missing=frame(.5,False,None)
    missing["fully_blocked"]=False
    bridged=encounter_events(frames[:3]+[missing]+frames[3:],"bus")
    assert bridged["bracketed_events"]==1 and bridged["fully_blocked_frames"]==2
    assert bridged["episodes"][0]["unconfirmed_gap_frames"]==1


def test_encounter_pairs_count_transfers_even_when_replacement_is_not_a_direct_swap():
    from user_application.apps.drone_urban_training.evaluate_pedestrian_encounters import encounter_events

    frames=[dict(separation_m=2,people=[dict(id=p,visible=True,track=t) for p,t in zip(("a","b"),ids)])
            for ids in [(2,3),(None,3),(4,2)]]
    result=encounter_events(frames,"pair")
    assert result["both_visible"]==3 and result["near_located"]==2
    assert result["track_owner_changes"]==1 and result["exchanged_ids"]==0


def test_detector_support_keeps_class_camera_and_instance_identity():
    from user_application.apps.drone_urban_training.evaluate_object_tracks import detector_support

    bounds = [10, 20, 40, 80]
    truth = [dict(id=42, label=12, lens_boxes={1: bounds, 2: bounds}),
             dict(id=43, label=12, lens_boxes={1: [14, 20, 44, 80]}),
             dict(id=1, label=1, lens_boxes={3: bounds})]
    detections = dict(legacy=[[1, 12, 225, *bounds], [3, 12, 225, *bounds]],
                      street=dict(rows=[[2, 12, 220, *bounds, 20, 40, 400, 80, 70, 60, 150]]))
    support = detector_support(truth, detections)
    assert support[42, 12] == [dict(camera=1, detector="legacy", iou=1.0),
                               dict(camera=2, detector="street", iou=1.0)]
    assert not support[43, 12] and not support[1, 1]
    assert detector_support(truth, []) == {}


def test_bus_proposals_use_weak_regions_and_respect_existing_vehicle_boxes():
    from intelligence.training.drone_urban.bus_proposals import bus_regions, recover_buses
    from user_application.apps.web_dashboard.domains.camera_instances import attach_bus_proposals

    image=Image.new("RGB",(160,160),(22,145,128))
    output=np.zeros((3,85),np.float32)
    output[:,4]=.4
    output[:,12]=[.7,.65,.6]  # the frozen detector calls these trucks
    rectangles=[[30,35,140,125],[31,35,140,125],[300,300,450,420]]
    corners=lambda _,i:rectangles[i]
    accepted=[[1,2,190,*rectangles[2]]]
    regions=list(bus_regions(image,1,output,corners,accepted))
    assert len(regions)==1 and regions[0][2]==7
    assert np.isfinite(regions[0][1]).all()
    proposal=recover_buses(image,1,output,corners,accepted,{"trees":[[[-1,.9]]],"threshold":.8})
    assert len(proposal)==1 and proposal[0][3:]==rectangles[0]
    assert not attach_bus_proposals({"rows":[[1,11,220,*rectangles[0]]]},proposal,"trained")["bus_proposals"]
    assert attach_bus_proposals({"rows":[[2,11,220,*rectangles[0]]]},proposal,"trained")["bus_proposals"]==proposal


def test_weak_pedestrian_regions_deduplicate_people_without_hiding_a_person_near_a_bicycle():
    from intelligence.training.drone_urban.bus_proposals import person_regions, score_regions

    output=np.zeros((4,85),np.float32)
    output[:,4]=.5
    output[:,5]=[.30,.27,.22,.01]
    boxes=[[80,120,101,160],[81,121,101,160],[104,115,123,159],[160,120,180,150]]
    accepted=[[1,1,207,*boxes[0]],[1,9,203,*boxes[2]]]
    proposals=person_regions(Image.new("RGB",(384,384)),1,output,lambda _,i:boxes[i],accepted)
    found=score_regions(proposals,1,1,{"trees":[[[-1,.9]]],"threshold":.8})
    assert len(found)==1 and found[0][:2]==[1,1] and found[0][3:]==boxes[2]


def test_pedestrian_quarter_turns_restore_each_original_pixel_rectangle():
    from intelligence.training.drone_urban.bus_proposals import original_box,same_proposal

    image=Image.new("L",(640,640))
    original=[39,77,71,188]
    image.paste(255,tuple(original))
    for turns in range(4):
        assert original_box(image.getbbox(),turns)==original
        image=image.transpose(Image.Transpose.ROTATE_90)
    torso=[49,94,66,133]
    assert same_proposal(original,torso,0,1)
    assert not same_proposal(original,torso,0,0)
    assert not same_proposal(original,[67,90,99,201],0,1)


def test_horizontal_actor_centre_is_scored_independently_of_the_visible_face():
    from user_application.apps.drone_urban_training.evaluate_object_tracks import actor_centre_matches

    actors = {"bus": dict(east_m=4., north_m=7.)}
    visible = [dict(id=51, p=[1, 0, -7]), dict(id=17, p=[9, 0, -2])]
    tracks = [dict(id=2, world=[1, 0, -7]), dict(id=3, world=[4, 1, -7])]
    assert actor_centre_matches(visible, tracks, actors, {51: "bus"}) == (1, [(51, 3, 0.)])
    assert actor_centre_matches(visible, tracks[:1], actors, {51: "bus"}) == (1, [])
    fitted = dict(tracks[0], bodyWorld=[4.25, 1., -7.])
    assert actor_centre_matches(visible, [fitted], actors, {51: "bus"}) == (1, [(51, 2, .25)])


def test_lamp_supplement_preserves_lens_bounds_and_uses_its_calibrated_range(monkeypatch):
    pytest.importorskip("torch")
    from user_application.apps.drone_urban_training import lamp_pixels

    side = 8
    camera = object.__new__(lamp_pixels.LampPixelCandidate)
    camera.side, camera.threshold, camera.interval = side, 210, .1
    camera.network, camera.device = None, None
    confidence = np.zeros((4, side, side))
    confidence[2, 1, 2:5] = [1, .9, .8]
    distance = np.full_like(confidence, .5)
    monkeypatch.setattr(lamp_pixels, "predict_lamps", lambda *args: (confidence, distance))
    original = np.zeros((4*side, 2*side, 4), np.uint8)
    original[side+1, 3, :3] = [8, 31, 88]
    observed = np.frombuffer(camera.apply(jpeg((2*side, 2*side)), original.tobytes()), np.uint8).reshape(original.shape)
    expected = original.copy()
    expected[side+1, 2, :3] = [8, 128, 255]
    expected[3*side+1, 2, :2] = [102, 153]
    np.testing.assert_array_equal(observed, expected)


def test_full_lens_bird_peaks_count_instances_once_and_empty_patches_train():
    torch = pytest.importorskip("torch")
    pytest.importorskip("torchvision")
    pytest.importorskip("cv2")
    from intelligence.training.drone_urban.bird_heatmap import bird_components, bird_loss
    from user_application.apps.drone_urban_training.campus_bird_heatmap import count_matches

    scores = np.zeros((32,32),np.float32)
    scores[5,7:9] = [.85,.9]
    scores[11,12] = .8
    peaks = bird_components(scores,np.full_like(scores,np.log(6)),.65)
    assert len(peaks)==2
    truth = [(np.array([[u,v]]),6.) for u,v,_,_ in peaks]
    matched,false,missed,errors = count_matches([*peaks,peaks[0]],truth)
    assert (matched,false,missed)==(2,1,0)
    assert max(errors)<.001
    logits = torch.zeros((1,2,32,32),requires_grad=True)
    loss = bird_loss(logits,torch.zeros((1,32,32)))
    loss.backward()
    assert torch.isfinite(loss) and logits.grad[:,0].min()>0


def test_native_bird_label_coverage_and_two_stage_optical_inputs():
    pytest.importorskip("torch")
    pytest.importorskip("torchvision")
    pytest.importorskip("cv2")
    from user_application.apps.drone_urban_training.campus_bird_heatmap import range_grid
    from user_application.apps.drone_urban_training.bird_patch_classifier import candidate_peaks,refine_rows,patch_at
    points=np.array([[.375,.375],[.625,.375]])
    grid=range_grid([(points,7.)],side=32,truth_side=4)
    np.testing.assert_equal(grid[2:4,2:6],np.full((2,4),7.))
    assert np.count_nonzero(grid)==8
    bgr=np.zeros((100,100,3),np.uint8);bgr[:]=[11,22,33]
    assert patch_at(bgr,0,0)[0,0].tolist()==[33,22,11]
    prob=np.zeros((32,32),np.float32);prob[10,11:14]=[.92,.30,.88];prob[20,20]=.36
    peaks=candidate_peaks(prob,np.full_like(prob,np.log(5)),.82)
    assert len(peaks)==3
    out=refine_rows(peaks,np.array([[-8,0],[-8,0],[8,np.log(1.5)]]),.82,.95)
    assert len(out)==3 and out[0][3]==pytest.approx(7.5)


def test_native_visible_bird_size_and_identity_use_the_original_pixel_grid(tmp_path):
    pytest.importorskip("torch")
    from intelligence.training.drone_urban.campus_capture import frame_files,native_bird_instances
    from user_application.apps.drone_urban_training.evaluate_bird_pixels import lens_score
    from user_application.apps.drone_urban_training.evaluate_object_tracks import score_native_birds
    from user_application.apps.drone_urban_training.campus_bird_heatmap import bird_truth
    stem=tmp_path/"frame";row={"native":True,"native_bird_labels":True}
    depth=int(np.log1p(6)*4094/np.log(129))
    pixels=[n for i in range(12) for n in (1024*2048+1021+i,7,depth)]
    path=frame_files(stem,row)[-1]
    path.write_text(json.dumps(dict(side=2048,lenses=[pixels,pixels,[],[]])))
    observed,side=bird_truth(stem,row)
    assert side==2048 and len(native_bird_instances(path)[0][7][0])==12
    peaks=[dict(u=.5,v=.5,range=6.,q=.94),dict(u=.5,v=.5,range=6.,q=.89)]
    birds,false=lens_score(peaks,observed[0],side)
    assert birds[0]["width_px"]==12 and birds[0]["band"]=="8-32" and len(false)==1
    mount=dict(offset_frd_m=[0,0,0],direction_frd=[1,0,0],image_up_frd=[0,0,-1])
    metrics=score_native_birds(path,dict(mounts=[mount]*4,hfov_deg=196),dict(pitch_deg=0,roll_deg=0),
                              [dict(label=3,id=21,p=[0,0,-6])])
    assert len(metrics["visible"])==1 and metrics["visible"][0]["pixels"]==24
    assert metrics["matches"][0][:2]==[7,21]


def jpeg(size=(16, 16)):
    output = io.BytesIO()
    frame = Image.new("RGB", size, "black")
    frame.paste((255, 255, 255), (0, 0, size[0] // 2, size[1] // 2))
    frame.save(output, format="JPEG", quality=100)
    return output.getvalue()


def test_centre_heatmaps_keep_neighbouring_vans_and_clip_to_one_lens():
    from intelligence.training.drone_urban.street_centre_output import area_rgb, centre_candidates, distinct_ranges

    rgb=np.arange(6*6*3,dtype=np.uint8).reshape(6,6,3)
    np.testing.assert_array_equal(area_rgb(rgb,3),np.rint(rgb.reshape(3,2,3,2,3).mean(axis=(1,3))))
    uniform=np.full((6,6,3),127,np.uint8)
    np.testing.assert_array_equal(area_rgb(uniform,5),np.full((5,5,3),127,np.uint8))
    weights=np.zeros((5,6),dtype=int)
    for i in range(5):
        weights[i,i:i+2]=[5-i,i+1]
    expected=np.rint(np.einsum("ij,jkc,lk->ilc",weights,rgb,weights)/36).astype(np.uint8)
    np.testing.assert_array_equal(area_rgb(rgb,5),expected)
    peak=np.zeros((2,16,16),np.float32)
    peak[1,8,4]=.85
    peak[1,8,7]=.88
    peak[0,8,4]=.65
    geometry=np.zeros((10,16,16),np.float32)
    geometry[2:4]=np.log(3.2)
    geometry[6]=np.log(.8)
    geometry[9]=4
    boxes=centre_candidates(peak,geometry,[2,.6])
    assert len(boxes)==2 and all(o["channel"]==1 for o in boxes)
    assert all(abs(o["range"]-8)<.001 and o["support"]>.95 for o in boxes)
    van=[0,11,230,205,215,315,296,263,258,810,175,370,90,245]
    nested=[0,11,192,222,224,296,284,261,259,827,168,302,94,221]
    neighbour=[0,11,220,286,219,360,292,323,255,812,172,315,91,240]
    assert distinct_ranges([nested,van,neighbour])==[van,neighbour]


def test_street_observations_require_the_current_completed_lens_and_range_model(lab,monkeypatch):
    from user_application.apps.web_dashboard.domains import drone_urban
    run="20261204T101010Z-1234abcd"
    folder=lab.directory(run);folder.mkdir(parents=True);lab.registry.mkdir(parents=True)
    raw=b"test weights";sha=hashlib.sha256(raw).hexdigest()
    (folder/"street_centres.onnx").write_bytes(raw)
    rig={"hfov_deg":196}
    active={"sha256":"lens","calibration":rig}
    (lab.registry/"campus_active.json").write_text(json.dumps(active),"utf8")
    report=dict(version=1,side=320,labels=[11],classes={"11":{}},source_sha256="lens",calibration=rig,sha256=sha)
    (folder/"evaluation.json").write_text(json.dumps(report),"utf8")
    pointer=dict(run_id=run,sha256=sha,source_sha256="lens",labels=[11])
    (lab.registry/"campus_street_instances.json").write_text(json.dumps(pointer),"utf8")
    (folder/"manifest.json").write_text('{"status":"running"}',"utf8")
    assert lab.street_observations(b"photo") is None
    (folder/"manifest.json").write_text('{"status":"completed"}',"utf8")
    monkeypatch.setattr(drone_urban,"StreetInstances",lambda path,meta,labels:
                        SimpleNamespace(calibration={"11":{}},detect=lambda data,attitude,packed:[[11]]))
    assert lab.street_observations(b"photo")["calibrated_labels"]==[11]
    (lab.registry/"campus_active.json").write_text(json.dumps(dict(active,sha256="different")),"utf8")
    assert lab.street_observations(b"photo") is None


@pytest.fixture
def lab(tmp_path):
    return UrbanPerception(tmp_path)


def test_wide_openvino_preserves_output_order_and_reuses_onnx_after_a_failed_dispatch(monkeypatch):
    import sys
    import onnxruntime as ort
    from user_application.apps.web_dashboard.domains import camera_instances

    weights=b"verified lens model"
    feeds={"tiles":np.zeros((6,1,1,3),np.uint8)}
    values={"geometry":object(),"indices":object(),"scores":object()}
    events=[]

    def infer(inputs,share_inputs):
        assert inputs is feeds and share_inputs
        events.append("infer")
        if events.count("infer")>1:
            raise RuntimeError("CPU device busy")
        return values

    class Core:
        def read_model(self,model,weights):
            assert model==b"verified lens model" and weights==b""
            return model

        def compile_model(self,model,device,properties):
            assert model==weights and device=="CPU"
            assert properties["INFERENCE_PRECISION_HINT"]=="f32"
            return SimpleNamespace(output=lambda name:name,
                                   create_infer_request=lambda:SimpleNamespace(infer=infer))

    result=[values[key] for key in ("scores","indices","geometry")]
    def make_fallback(model,*,gpu):
        assert model==weights and not gpu
        events.append("fallback")
        return SimpleNamespace(run=lambda outputs,inputs:result)

    monkeypatch.setitem(sys.modules,"openvino",SimpleNamespace(Core=Core))
    monkeypatch.setattr(ort,"get_available_providers",lambda:["CPUExecutionProvider"])
    monkeypatch.setattr(camera_instances,"optical_session",make_fallback)
    engine=camera_instances._wide_traffic_session(weights)
    for _ in range(3):
        assert engine.run(None,feeds)==result
    assert events==["infer","infer","fallback"]


def test_wide_openvino_compile_failure_uses_the_same_verified_weights(monkeypatch):
    import onnxruntime as ort
    from user_application.apps.web_dashboard.domains import camera_instances

    def unavailable(_):
        raise RuntimeError("CPU plugin disabled")

    weights=b"verified lens model"
    baseline=object()
    def use_onnx(model,*,gpu):
        assert model==weights and not gpu
        return baseline

    monkeypatch.setattr(camera_instances,"_OpenVinoWideTraffic",unavailable)
    monkeypatch.setattr(ort,"get_available_providers",lambda:["CPUExecutionProvider"])
    monkeypatch.setattr(camera_instances,"optical_session",use_onnx)
    assert camera_instances._wide_traffic_session(weights) is baseline


def test_wide_directml_uses_verified_weights_and_recovers_to_cpu_once(monkeypatch):
    import onnxruntime as ort
    from user_application.apps.web_dashboard.domains import camera_instances

    weights=b"verified six-lens model"
    feed={"tiles":np.zeros((6,1,1,3),np.uint8)}
    result=[object(),object(),object()]
    events=[]
    def run_gpu(outputs,inputs):
        assert outputs is None and inputs is feed
        events.append("gpu")
        if events.count("gpu")>1:
            raise RuntimeError("device removed")
        return result

    def open_gpu(model):
        assert model==weights
        events.append("load GPU")
        return SimpleNamespace(get_providers=lambda:["DmlExecutionProvider","CPUExecutionProvider"],run=run_gpu)

    def open_cpu(model):
        assert model==weights
        events.append("load CPU")
        return SimpleNamespace(run=lambda _,inputs:result if inputs is feed else None)

    monkeypatch.setattr(ort,"get_available_providers",lambda:["DmlExecutionProvider","CPUExecutionProvider"])
    monkeypatch.setattr(camera_instances,"optical_session",open_gpu)
    monkeypatch.setattr(camera_instances,"_wide_traffic_cpu_session",open_cpu)
    engine=camera_instances._wide_traffic_session(weights)
    assert [engine.run(None,feed) for _ in range(3)]==[result,result,result]
    assert events==["load GPU","gpu","gpu","load CPU"]
    assert engine.device_failed


def test_wide_directml_compares_cpu_when_the_adapter_consumes_the_capture_period(monkeypatch):
    from user_application.apps.web_dashboard.domains import camera_instances

    ticks=iter([0,.10,1,1.10,2,2.10,3,3.10,4,4.02])
    monkeypatch.setattr(camera_instances,"perf_counter",lambda:next(ticks))
    weights=b"same verified model"
    feeds={"tiles":np.zeros((6,1,1,3),np.uint8)}
    cpu=SimpleNamespace(run=lambda *_:["CPU"])
    gpu=SimpleNamespace(run=lambda *_:["GPU"])
    def open_cpu(model):
        assert model==weights
        return cpu
    monkeypatch.setattr(camera_instances,"_wide_traffic_cpu_session",open_cpu)
    session=camera_instances._DirectMLWideTraffic(gpu,weights,(RuntimeError,))
    assert [session.run(None,feeds) for _ in range(4)]==[["GPU"]]*4
    assert session.run(None,feeds)==["CPU"]
    assert not session.device_failed


def test_wide_directml_does_not_treat_gpu_queue_time_as_adapter_latency(monkeypatch):
    from user_application.apps.web_dashboard.domains import camera_instances

    now=0.0

    class BusyGpu:
        def __enter__(self):
            nonlocal now
            now+=.080

        def __exit__(self,*_):
            pass

    def run_gpu(_outputs,_inputs):
        nonlocal now
        now+=.012
        return ["GPU"]

    monkeypatch.setattr(camera_instances,"_dml_dispatch",BusyGpu())
    monkeypatch.setattr(camera_instances,"perf_counter",lambda:now)
    gpu=SimpleNamespace(run=run_gpu,get_providers=lambda:["DmlExecutionProvider"])
    engine=camera_instances._DirectMLWideTraffic(gpu,b"verified",(RuntimeError,))
    assert [engine.run(None,{}) for _ in range(6)]==[["GPU"]]*6
    assert engine.slow_dispatches==0 and not engine.compared_cpu


def test_wide_traffic_preserves_lens_order_and_distinct_delivery_vans(monkeypatch):
    import threading
    from user_application.apps.web_dashboard.domains import camera_instances

    detector=camera_instances.WideTrafficDetector.__new__(camera_instances.WideTrafficDetector)
    detector.report=dict(side=32,stride=4,thresholds=[.3]*6,labels=[1,2,3,11,12,13],sha256="weights")
    detector.lock=threading.Lock()
    detector.engine=object()
    def infer(_,feeds):
        tiles=feeds["tiles"]
        assert tiles.shape==(6,32,32,3)
        np.testing.assert_allclose(tiles[:,12,12,0],np.arange(6)*40,atol=2)
        scores=np.zeros((6,4),np.float32)
        indices=np.zeros((6,4),np.int64)
        geometry=np.zeros((6,4,10),np.float32)
        scores[4]=[.94,.87,.83,.72]
        indices[4]=[3*64+19,4*64+19,3*64+23,2*64+49]
        geometry[4,:,2:4]=np.log(5)
        return scores,indices,geometry
    monkeypatch.setattr(camera_instances,"optical_run",infer)
    image=Image.new("RGB",(64,96))
    for lens in range(6):
        x,y=lens%2*32,lens//2*32
        image.paste((lens*40,)*3,(x,y,x+32,y+32))
    data=io.BytesIO()
    image.save(data,format="JPEG")
    assert [r[:2] for r in detector.detect(data.getvalue())["rows"]]==[[4,11],[4,11],[4,3]]
    with pytest.raises(ValueError):
        detector.detect(jpeg((64,64)))


def test_high_bus_calibration_requires_a_bus_sized_roof_from_the_altitude_head():
    from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector

    detector = WideTrafficDetector.__new__(WideTrafficDetector)
    detector.report = dict(labels=[2, 12], thresholds=[.32, .295], tracking_thresholds=[.227, .212])
    grid = 112
    scores = np.zeros((6, 4), dtype=np.float32)
    indices = np.zeros((6, 4), dtype=np.int64)
    geometry = np.zeros((6, 4, 12), dtype=np.float32)
    scores[1] = [.24, .20, .20, .44]
    locations = np.array([12, 44, 74, 101]) + 50*grid
    indices[1] = locations + np.array([grid**2, grid**2, grid**2, 0])
    dimensions = np.array([[.13, .04], [.12, .04], [.045, .04], [.042, .025]])
    geometry[1, :, 2:4] = np.log(dimensions * 32)
    geometry[1, :, 6] = np.log(38 * dimensions.max(axis=1))
    stock = detector.decode(scores, indices, geometry, grid)
    assert [row[:3] for row in stock] == [[1, 2, .44], [1, 12, .24]]

    detector.high_bus_calibration = dict(first_proposal=1, raw_birth_threshold=.175, minimum_long_side_m=6.6,
                                         lens_hfov_deg=[108, 108, 100, 100, 100, 100])
    high = detector.decode(scores, indices, geometry, grid)
    assert len(high) == 3
    assert high[0] == stock[0] and high[2] == stock[1]
    assert high[1][1] == 12 and high[1][2] >= .295
    assert high[1][9] == 38 and np.isclose(scores[1, 1], .20)


def test_high_bus_appearance_confirms_weak_rgb_boxes_without_promoting_rejected_ones(monkeypatch):
    import threading
    from types import SimpleNamespace
    from user_application.apps.web_dashboard.domains import camera_instances

    detector = camera_instances.WideTrafficDetector.__new__(camera_instances.WideTrafficDetector)
    detector.report = dict(side=448, labels=[1, 2, 3, 11, 12], thresholds=[.30] * 5,
                           tracking_thresholds=[.20] * 5)
    detector.lock = threading.Lock()
    detector.engine = object()
    tiles = np.zeros((6, 448, 448, 3), dtype=np.uint8)
    tiles[4, :, :, 0] = 125
    scores = np.zeros((6, 3), dtype=np.float32)
    scores[4] = [.35, .1, .1]
    anchors = np.zeros((6, 3), dtype=np.int64)
    grid = 112
    anchors[4] = [3 * grid**2 + 80 * grid + 30, 4 * grid**2 + 80 * grid + 30,
                  4 * grid**2 + 80 * grid + 75]
    proposal = np.zeros((6, 3, 12), dtype=np.float32)
    proposal[4, :, 2:4] = np.log([.12 * 32, .041 * 32])
    proposal[4, :, 6] = np.log(46 * .12)
    monkeypatch.setattr(camera_instances, "optical_run", lambda *_args: (scores, anchors, proposal))
    stock = detector.detect_tiles(tiles, grid)
    assert [r[1] for r in stock] == [11]

    def verify(_outputs, feeds):
        assert feeds["rgb"].shape == (2, 24, 24, 3)
        assert feeds["features"].shape == (2, 13)
        assert np.all(feeds["rgb"][..., 0] == 125)
        return [np.where(feeds["features"][:, 5] < 0, np.float32(5), np.float32(-5))]

    detector.bus_appearance_engine = SimpleNamespace(run=verify)
    detector.bus_appearance = dict(minimum_probability=.68, proposals_per_lens=10,
                                    lens_hfov_deg=[108, 108, 100, 100, 100, 100])
    rows = detector.detect_tiles(tiles, grid)
    assert len(rows) == 1 and rows[0][:2] == [4, 12]
    assert rows[0][3:10] == stock[0][3:10]
    assert np.allclose(scores[4], [.35, .1, .1])


def test_wide_rgb_v3_reports_axis_and_an_edge_fragment_at_its_calibrated_range(monkeypatch):
    import threading
    from user_application.apps.web_dashboard.domains import camera_instances

    detector=camera_instances.WideTrafficDetector.__new__(camera_instances.WideTrafficDetector)
    detector.report=dict(side=32,stride=4,thresholds=[.4,.46],tracking_thresholds=[.2,.30],
                         labels=[4,12],version=3,sha256="weights")
    detector.lock=threading.Lock()
    detector.engine=object()
    def infer(_,feeds):
        scores=np.zeros((6,3),np.float32)
        indices=np.zeros((6,3),np.int64)
        geometry=np.zeros((6,3,12),np.float32)
        scores[4]=[.91,.35,.19]
        indices[4]=[24,64+35,28]
        geometry[4,0,2:4]=np.log(4)
        geometry[4,0,4]=-.65
        geometry[4,0,6]=np.log(88/8)
        geometry[4,1,2:4]=np.log(3)
        geometry[4,1,6]=np.log(20*3/32)
        geometry[4,1,10:12]=[.22,.85]
        return scores,indices,geometry
    monkeypatch.setattr(camera_instances,"optical_run",infer)
    rows=detector.detect(jpeg((64,96)))["rows"]
    assert [r[1] for r in rows]==[4,12]
    assert -.20<rows[0][7]<0 and rows[0][9]==pytest.approx(88)
    assert rows[1][12:]==[.22,.85] and rows[1][2]<detector.report["thresholds"][1]


def test_rider_appearance_confirms_a_child_without_creating_or_moving_a_box():
    from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector

    class Appearance:
        def run(self, outputs, values):
            assert values["rgb"].shape==(1,48,48,3)
            return [np.array([[0.,0.,0.,5.]],dtype=np.float32)]

    detector=WideTrafficDetector.__new__(WideTrafficDetector)
    detector.report={"side":448,"rider_appearance":{"thresholds":[.81,.79,.85,.79]}}
    detector.rider_engine=Appearance()
    person=[4,1,.48,.4,.4,.46,.51,.43,.455,18,0.,0.]
    car=[4,2,.81,.55,.6,.69,.76,.60,.67,18,0.,1.]
    rows=[person.copy(),car.copy()]
    detector.refine_riders(rows,np.zeros((6,448,448,3),np.uint8))
    assert [r[1] for r in rows]==[15,2]
    assert rows[0][3:]==person[3:] and rows[1]==car


def test_wide_traffic_endpoint_ties_rgb_to_its_exposure(lab,monkeypatch):
    calls=[]
    def detect(data, *, rgba=False, rgb_tiles=False, height_m=None):
        calls.append((len(data),rgba,rgb_tiles,height_m))
        return {"rows":[[4,11,.95]],"sha256":"weights"}
    monkeypatch.setattr(lab,"wide_traffic",detect)
    router=APIRouter()
    add_urban_routes(router,lab)
    app=FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        headers={"content-type":"image/jpeg"}
        url="/urban/wide-traffic?frame="
        assert client.post(url+"7",content=b"lens atlas",headers=headers).json()=={
            "frame":7,"rows":[[4,11,.95]],"sha256":"weights"}
        assert client.post(url+"4294967296",content=b"a",headers=headers).status_code==422
        assert client.post(url+"7",json={"van":{"east":1}}).status_code==415
        assert client.post(url+"7",content=bytes(2*1024*1024+1),headers=headers).status_code==413
        raw_headers={"content-type":"application/vnd.aerodt.wide-traffic-rgba.v1"}
        size=6*448*448*4
        assert client.post(url+"8",content=bytes(size-1),headers=raw_headers).status_code==422
        assert client.post(url+"8",content=bytes(size+1),headers=raw_headers).status_code==413
        assert client.post(url+"8",content=bytes(size),headers=raw_headers).json()["frame"]==8
        rgb_headers={"content-type":"application/vnd.aerodt.wide-traffic-rgb-tiles.v1"}
        rgb_size=6*448*448*3
        assert client.post(url+"9",content=bytes(rgb_size-1),headers=rgb_headers).status_code==422
        assert client.post(url+"9",content=bytes(rgb_size+1),headers=rgb_headers).status_code==413
        assert client.post(url+"9",content=bytes(rgb_size),headers=rgb_headers).json()["frame"]==9
        assert client.post(url+"10&height_m=38.125",content=bytes(rgb_size),headers=rgb_headers).json()["frame"]==10
        assert client.post(url+"11&height_m=nan",content=b"atlas",headers=headers).status_code==422
    assert calls==[(len(b"lens atlas"),False,False,None),(size,True,False,None),
                   (rgb_size,False,True,None),(rgb_size,False,True,38.125)]


def test_wide_traffic_rgb_tiles_use_the_same_pixel_order_as_the_rgba_atlas(monkeypatch):
    import threading
    from user_application.apps.web_dashboard.domains import camera_instances

    detector=camera_instances.WideTrafficDetector.__new__(camera_instances.WideTrafficDetector)
    detector.report=dict(side=448,stride=4,thresholds=[.3],labels=[2],sha256="weights")
    detector.lock=threading.Lock()
    detector.engine=object()
    colour=np.random.default_rng(3).integers(0,256,(6,448,448,3),dtype=np.uint8)
    atlas=np.empty((3,448,2,448,4),np.uint8)
    atlas[...,:3]=colour.reshape(3,2,448,448,3).transpose(0,2,1,3,4)
    atlas[...,3]=217

    def infer(_,feeds):
        np.testing.assert_array_equal(feeds["tiles"],colour)
        assert feeds["tiles"].flags.c_contiguous
        scores=np.zeros((6,0),np.float32)
        indices=np.zeros((6,0),np.int64)
        geometry=np.zeros((6,0,12),np.float32)
        return scores,indices,geometry

    monkeypatch.setattr(camera_instances,"optical_run",infer)
    assert detector.detect(atlas.tobytes(),rgba=True)==detector.detect(colour.tobytes(),rgb_tiles=True)


def test_wide_traffic_accepts_the_four_camera_pipeline_requests_before_backpressure(lab,monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier, Event

    admitted=Barrier(5,timeout=5)
    complete=Event()

    def detect(data):
        admitted.wait()
        assert complete.wait(5)
        return {"rows":[]}

    monkeypatch.setattr(lab,"wide_traffic",detect)
    router=APIRouter()
    add_urban_routes(router,lab)
    app=FastAPI()
    app.include_router(router)
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=4) as executor:
        def send(frame):
            return client.post(f"/urban/wide-traffic?frame={frame}",content=b"atlas",
                               headers={"content-type":"image/jpeg"})

        requests=[executor.submit(send,i) for i in range(4)]
        try:
            admitted.wait()
            assert send(4).status_code==429
        finally:
            complete.set()
        assert [request.result().json()["frame"] for request in requests]==list(range(4))


def test_perspective_people_return_two_separate_native_outlines_and_discard_a_seam(monkeypatch):
    from user_application.apps.web_dashboard.domains import fisheye_pedestrians as optics

    mount = dict(direction_frd=[1,0,0], image_up_frd=[0,0,-1])
    rig = dict(hfov_deg=196, mounts=[mount]*4)
    monkeypatch.setattr(optics, "choose_views", lambda *_: [(2,.5,.5,None), (3,.5,.5,None)])
    # Pixel boxes in the 640-square montage. The third straddles the two views.
    detector = SimpleNamespace(boxes=lambda *_: [[0,1,210,104,180,136,292], [0,1,215,145,187,178,289],
                                                  [0,1,220,310,200,328,284]])
    detail = optics.perspective_people(detector,Image.new("RGB",(256,256)),None,[],rig,(5.5,9,-6))
    assert [r[0] for r in detail["views"]] == [2,3]
    assert len(detail["people"]) == 2
    assert detail["attitude"] == [9,-6]
    assert detail["outlines"] == [[0,104,84,136,196],[0,145,91,178,193]]
    for row in detail["people"]:
        cam,q,l,t,r,b,hx,hy,fx,fy = row
        assert cam == 2 and l <= hx <= r and l <= fx <= r and t <= hy < fy <= b
    geometry,_ = optics.view_geometry(128,(1,0,0),(0,0,-1),196,.5,.5,9,-6)
    forward,right,up,basis,hfov = geometry
    points=np.array([[35,68],[160,224],[305,405]])
    rays=optics.native_ray(optics.unwarp_points(points,*geometry),basis,hfov)
    screen=np.stack((rays@right,-rays@up),axis=1)/(rays@forward)[:,None]*optics.FOCAL
    np.testing.assert_allclose(screen+[160,224],points,atol=1e-9)


def test_horizon_windows_search_unseeded_directions_and_reject_a_cut_off_outline():
    from user_application.apps.web_dashboard.domains.fisheye_pedestrians import perspective_people
    directions=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0]]
    rig=dict(hfov_deg=196,mounts=[dict(direction_frd=d,image_up_frd=[0,0,-1]) for d in directions])
    calls=[]
    def detect(image,cam,limit):
        calls.append((image.size,limit))
        return [[cam,1,207,130,35,142,64],[cam,2,214,400,24,462,53],[cam,1,210,134,80,146,110]]
    detail=perspective_people(SimpleNamespace(boxes=detect),Image.new("RGB",(256,256)),
                              np.zeros((128,128,4),np.uint8),[],rig,(5.5,0,0))
    assert calls==[((640,640),32)] and detail["views"]==[]
    assert [r[:2] for r in detail["distant"]]==[[0,1],[1,2]]
    for cam,label,q,l,t,r,b,hx,hy,fx,fy,slope in detail["distant"]:
        assert l <= hx <= r and l <= fx <= r and t <= hy < fy <= b and 0 < slope < .3


def test_detail_mask_preserves_raw_response_and_is_opt_in(lab,monkeypatch):
    router=APIRouter()
    add_urban_routes(router,lab)
    app=FastAPI()
    app.include_router(router)
    pixels=b"test-exposure"
    detail={"views":[[1,.5,.5,54]],"people":[[1,205,11,22,44,99,27,22,28,99]]}
    monkeypatch.setattr(lab,"detailed_campus_frame",lambda data,pose,rgba: (pixels,"frozen",[],None,detail))
    monkeypatch.setattr(lab,"campus_mask",lambda *args,**kw: (pixels,"frozen"))
    headers={"content-type":"image/jpeg","accept":"application/vnd.aerodt.optical-rgba.v1"}
    url="/urban/mask?frame=11&scene=campus&metric=true&height_m=5.5&roll_deg=0&pitch_deg=0"
    with TestClient(app) as client:
        base=client.post(url,content=jpeg(),headers=headers)
        measured=client.post(url+"&pedestrian_views=true&instances=true",content=jpeg((32,32)),headers=headers)
        assert base.content==measured.content==pixels
        assert "x-aerodt-pedestrian-views" not in base.headers
        assert json.loads(measured.headers["x-aerodt-pedestrian-views"])==detail
        assert measured.headers["x-flight-frame"]=="11"


def test_detail_atlas_sizes_share_one_native_mask_and_reject_unexpected_dimensions(lab,monkeypatch):
    side=16
    packed=bytes(4*side*2*side*4)
    monkeypatch.setattr(lab,"read",lambda *_:{"size":side,"calibration":{},"run_id":"run"})
    def mask(native,pose,active,rgba):
        assert native.size==(2*side,2*side) and rgba
        return packed,"run"
    monkeypatch.setattr(lab,"campus_mask",mask)
    monkeypatch.setattr(lab,"native_observations",lambda *_:([],[],None,None))
    monkeypatch.setattr(lab,"locate_observations",lambda *_:([],None))
    monkeypatch.setattr(lab,"individual_detector",lambda:None)
    for n in (4*side,6*side):
        assert lab.detailed_campus_frame(jpeg((n,n)),(5.5,0,0),rgba=True)==(packed,"run",[],None,None)
    with pytest.raises(ValueError,match="dimensions"):
        lab.detailed_campus_frame(jpeg((6*side,4*side)),(5.5,0,0),rgba=True)


def test_native_pass_measures_each_new_four_lens_image_and_joins_its_own_heading(lab,monkeypatch):
    pose=(5.5,0,0)
    images=[]
    monkeypatch.setattr(lab,"read",lambda *_:{"size":8,"run_id":"active","sha256":"source"})
    def native(image,run,without_person):
        assert without_person and run=="active"
        images.append(image)
        return [[1,12,239,6,8,28,20]],[],None,None
    def centres(image,attitude,packed,source_run,with_facings):
        assert attitude==pose and source_run=="active" and not with_facings
        assert packed==image.tobytes()
        return {"rows":[],"run_id":"centres"}
    monkeypatch.setattr(lab,"campus_mask",lambda im,pose,active,rgba:(im.tobytes(),active["run_id"]))
    monkeypatch.setattr(lab,"native_observations",native)
    monkeypatch.setattr(lab,"street_observations",centres)
    monkeypatch.setattr(lab,"detection_facings",lambda im,rows,boxes,*_:{"legacy_facings":[[0,45,.9]]} if boxes else {})
    for _ in range(2):
        _,run,boxes,street=lab.native_campus_frame(jpeg(),pose,rgba=True)
        assert run=="active" and boxes[0][1]==12 and street["legacy_facings"]==[[0,45,.9]]
    assert len(images)==2 and images[0] is not images[1]
    with pytest.raises(ValueError,match="size|JPEG"):
        lab.native_campus_frame(jpeg((32,32)),pose,rgba=True)


def test_native_pass_http_keeps_camera_identity_and_negotiates_lossless_encoding(lab,monkeypatch):
    router=APIRouter()
    add_urban_routes(router,lab)
    app=FastAPI()
    app.include_router(router)
    pixels=bytes(range(256))*512
    boxes=[[0,12,210,7,22,48,90]]
    monkeypatch.setattr(lab,"native_campus_frame",lambda data,pose,rgba:(pixels,"camera-run",boxes,None))
    url="/urban/mask?frame=37&scene=campus&metric=true&height_m=5.5&roll_deg=0&pitch_deg=0&native_pass=true"
    headers={"Content-Type":"image/jpeg","Accept":"application/vnd.aerodt.optical-rgba.v1","Accept-Encoding":"zstd"}
    with TestClient(app,client=("127.0.0.1",50100)) as client:
        assert client.post(url,content=jpeg(),headers=headers).status_code==422
        assert client.post(url+"&instances=true&pedestrian_views=true",content=jpeg(),headers=headers).status_code==422
        with client.stream("POST",url+"&instances=true",content=jpeg(),headers=headers) as reply:
            data=b"".join(reply.iter_raw())
            if reply.headers["content-encoding"]=="zstd":
                import zstandard
                data=zstandard.ZstdDecompressor().decompress(data)
            assert reply.status_code==200 and data==pixels
            assert reply.headers["x-flight-frame"]=="37" and reply.headers["x-model-run"]=="camera-run"
            assert json.loads(reply.headers["x-aerodt-instances"])==boxes
            assert "x-aerodt-pedestrian-views" not in reply.headers
        top=np.array([[1,0,210,255],[2,80,255,255],[8,212,120,255],[12,255,88,255]],np.uint8)
        bottom=np.array([[0,255,0,255],[5,120,0,255],[100,255,0,255],[0,255,0,255]],np.uint8)
        pixels=top.tobytes()+bottom.tobytes()
        planes="application/vnd.aerodt.optical-planes.v1"
        compact=client.post(url+"&instances=true",content=jpeg(),headers={**headers,"Accept":planes})
        assert compact.headers["content-type"]==planes and compact.headers["x-flight-frame"]=="37"
        assert compact.content==bytes([1,2,8,12, 0,80,212,255, 210,255,120,88, 0,75,112,255, 255,40,43,0])


def test_mask_only_optical_planes_reuse_cpu_without_replacing_the_precision_engine(lab,monkeypatch):
    active={"run_id":"campus-survey","size":16,"classes":list(range(11)),"intervals":[1,1,1]}
    monkeypatch.setattr(lab,"read",lambda name:active)
    opened=[]
    dispatched=[]
    def load(checkpoint,*,campus_batch,use_gpu=True):
        assert checkpoint is active and campus_batch
        opened.append(use_gpu)
        def infer(_,inputs):
            assert inputs["rgb"].shape==(4,3,16,16)
            dispatched.append(use_gpu)
            shape=(4,16,16)
            return np.zeros(shape,np.int64),np.full(shape,.5),np.full(shape,.05),np.ones(shape)
        return SimpleNamespace(run=infer)
    monkeypatch.setattr(lab,"inference_engine",load)
    router=APIRouter();add_urban_routes(router,lab)
    app=FastAPI();app.include_router(router)
    url="/urban/mask?frame=42&scene=campus&metric=true&height_m=7&pitch_deg=0&roll_deg=0"
    with TestClient(app) as client:
        for layout in ("rgba","planes","planes","rgba"):
            media="application/vnd.aerodt.optical-"+layout+".v1"
            reply=client.post(url,content=jpeg((32,32)),headers={"Content-Type":"image/jpeg","Accept":media})
            assert reply.status_code==200 and reply.headers["x-model-run"]==active["run_id"]
    assert opened==[True,False]
    assert dispatched==[True,False,False,True]


def test_live_camera_tiles_retain_detector_context_and_ignore_unobserved_background():
    from communication.web.domains.drone.urban_routes import traffic_tiles
    side=128
    packed=np.zeros((2,side,side,4),np.uint8)
    packed[0,:,:,1:3]=[120,200]
    packed[1,:,:,0:2]=[100,146]
    packed[0,4,5,0]=1
    # The lower right lens has a detector box even with no classified silhouette.
    wire=traffic_tiles(packed.tobytes(),[[3,12,240,350,350,480,480]],[])
    mask=np.unpackbits(np.frombuffer(wire[:8],np.uint8),bitorder="little").reshape(8,8)
    assert mask[0,0] and mask[1,1] and mask[6,6] and not mask[0,6]
    tiles=np.frombuffer(wire[8:],np.uint8).reshape(-1,5,16,16)
    assert len(tiles)==int(mask.sum())
    assert tiles[0,:,4,5].tolist()==[1,120,200,20,26]


def test_live_raw_rgb_reaches_both_models_on_each_exposure_at_its_own_pose(lab,monkeypatch):
    from communication.web.domains.drone.urban_routes import CAMERA_RGB,TRAFFIC_TILES
    side=32
    active={"size":side//2,"run_id":"rgb-run"}
    captures=[]
    def native(image,run,without_person):
        assert without_person and run=="rgb-run"
        captures.append(image)
        return [[1,1,255,20,20,40,80]],[],None,None
    ranges=[]
    def metric(image,pose,model,rgba):
        assert rgba and model is active
        ranges.append((image,pose))
        return bytes(8*side*side),model["run_id"]
    monkeypatch.setattr(lab,"read",lambda *_:active)
    monkeypatch.setattr(lab,"native_observations",native)
    monkeypatch.setattr(lab,"campus_mask",metric)
    router=APIRouter();add_urban_routes(router,lab)
    app=FastAPI();app.include_router(router)
    headers={"Content-Type":CAMERA_RGB,"Accept":TRAFFIC_TILES,"Accept-Encoding":"identity"}
    url="/urban/mask?scene=campus&metric=true&instances=true&native_pass=true&height_m=5.5&roll_deg=0&pitch_deg=2"
    with TestClient(app) as client:
        for value in (12,48):
            body=bytes([value,2,3])*(side*side)
            res=client.post(url+f"&frame={value}",headers=headers,content=body)
            assert res.status_code==200 and res.headers["x-flight-frame"]==str(value)
            assert res.headers["content-type"]==TRAFFIC_TILES
            assert captures[-1] is ranges[-1][0] and ranges[-1][1]==(5.5,2,0)
            assert captures[-1].getpixel((0,0))==(value,2,3)
        assert client.post(url+"&frame=49",headers=headers,content=body[:-1]).status_code==422
    assert len(captures)==2


def test_six_camera_rgb_preserves_lens_identity_detector_resolution_and_metric_registration(lab,monkeypatch):
    active={"size":16,"run_id":"camera-run"}
    monkeypatch.setattr(lab,"read",lambda *_:active)
    image=Image.new("RGB",(1280,1920),'white')
    image.paste('red',(0,1280,640,1920));image.paste('blue',(640,1280,1280,1920))
    encoded=io.BytesIO();image.save(encoded,'JPEG',quality=94)
    core,tiles=lab.axial_exposure(encoded.getvalue(),True)
    assert core.size==(1280,1280) and all(tile.size==(640,640) for tile in tiles)
    assert core.getpixel((100,100))==(255,255,255)
    def native(image,run,without_person,axial_tiles):
        assert image.size==(1280,1280) and without_person
        assert axial_tiles[0].getpixel((100,100))[0]>250 and axial_tiles[1].getpixel((100,100))[2]>250
        return [[cam,1,215,200,175,236,275] for cam in (4,5)],[],None,None
    def metric(image,pose,model,rgba):
        assert image.size==(32,32) and pose==(5.5,2,0) and rgba
        return bytes(8*32*32),model['run_id']
    monkeypatch.setattr(lab,'native_observations',native);monkeypatch.setattr(lab,'campus_mask',metric)
    _,run,boxes,_=lab.traffic_campus_frame(core,(5.5,2,0),axial_tiles=tiles)
    assert run=='camera-run' and [r[0] for r in boxes]==[4,5]
    with pytest.raises(ValueError):lab.axial_exposure(jpeg((1280,1280)),True)
    with pytest.raises(ValueError):lab.axial_exposure(jpeg((120,180)),True)

    # First two rows serve the metric model. The last two rows contain four
    # distinct physical pinhole images that can be read even if a metric tile is blank.
    full=Image.new("RGB",(1280,2560),'black')
    for i,colour in enumerate(['red','blue','green','yellow']):
        x=i%2*640;y=1280+i//2*640
        full.paste(colour,(x,y,x+640,y+640))
    buffer=io.BytesIO();full.save(buffer,'JPEG')
    core,views=lab.axial_exposure(buffer.getvalue(),True,lateral=True)
    assert core.getpixel((640,640))==(0,0,0)
    assert [max(range(3),key=tile.getpixel((60,60)).__getitem__) for tile in views[:3]]==[0,2,1]
    assert min(views[3].getpixel((60,60))[:2])>250
    with pytest.raises(ValueError):lab.axial_exposure(buffer.getvalue(),True)


def test_forward_car_recheck_requires_two_scales_and_keeps_one_optical_instance():
    from intelligence.training.drone_urban.front_vehicles import confirm_front_cars
    image = Image.new("RGB", (1280,1280))
    features = [0]*11
    features[6:8] = [.8,.64]
    region = [268,373,307,410]
    calls = []
    def zoom(tile, cam, limit):
        calls.append((tile.size,cam,limit))
        return [[4,2,209,244,247,301,302], [4,2,201,246,250,302,303], [4,2,241,50,110,100,150]]
    got = confirm_front_cars(image,[(region,features)],[],zoom)
    assert calls == [((870,870),4,32)]
    assert len(got) == 1 and got[0][:3] == [4,2,209]
    assert confirm_front_cars(image,[(region,features)],got,zoom) == []
    assert confirm_front_cars(image,[(region,[0]*11)],[],zoom) == []
    assert len(calls) == 1


@pytest.mark.parametrize("additional,camera_ids",[(0,[0,1,2,3]),(2,[0,1,2,3,4,5]),(4,[0,1,6,7,4,5])])
def test_lens_batch_keeps_anchor_coordinates_and_rechecks_crowded_lens(monkeypatch,additional,camera_ids):
    from user_application.apps.web_dashboard.domains import camera_instances as ci
    count=len(camera_ids)
    detector=object.__new__(ci.CameraInstances)
    detector.batched=object()
    detector.six_batched=object()
    detector.grid=np.zeros((600,2),np.float32)
    detector.stride=np.full((600,1),8,np.float32)
    ids=np.array([[400+i,20+i] for i in range(count)])
    rows=np.zeros((count,2,85),np.float32)
    for cam in range(count):
        detector.grid[400+cam]=[10+cam,8]
        rows[cam,0,4:6]=1
    rows[2,1,4]=.02
    exhaustive=[]
    def single(image):
        exhaustive.append(image)
        output=np.zeros((600,85),np.float32)
        output[402,4:6]=1
        return output
    detector.predict_lens=single
    monkeypatch.setattr(ci,"optical_run",lambda *args:(rows,ids))
    axial=[Image.new("RGB",(32,32)) for _ in range(additional)]
    boxes,_=detector.detect_with_proposals(Image.new("RGB",(64,64)),None,axial_tiles=axial)
    assert len(exhaustive)==1
    assert boxes==[[cam,1,255,76+8*i,60,84+8*i,68] for i,cam in enumerate(camera_ids)]


def test_parking_head_leaves_regular_vehicle_detections_intact():
    import numpy as np
    from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector

    detector=WideTrafficDetector.__new__(WideTrafficDetector)
    detector.report={"version":3,"labels":[2,12],"thresholds":[.4,.4],"tracking_thresholds":[.2,.2]}
    geometry=np.zeros((1,4,12),np.float32)
    geometry[:,:,2:4]=1.0
    geometry[:,:,6]=.75
    geometry[:,:,8]=.9
    geometry[:,:,11]=.9
    idx=lambda x,y,label:label*112*112+y*112+x
    anchors=np.array([[idx(25,66,0),idx(83,58,1),idx(25,66,2),idx(65,89,2)]])
    scores=np.array([[.71,.67,.62,.50]],np.float32)
    reference=detector.decode(scores[:,:2],anchors[:,:2],geometry[:,:2,:],112)
    detector.report["parked_proposals"]={"threshold":.32}
    rows=detector.decode(scores,anchors,geometry,112)
    assert rows[:2]==reference
    assert len(rows)==3 and rows[2][1]==2 and rows[2][14] is True
    assert rows[2][10:12]==[0,0]


def test_parking_rgb_appearance_recovers_only_validated_lower_scoring_boxes():
    import numpy as np
    from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector

    detector=WideTrafficDetector.__new__(WideTrafficDetector)
    detector.report={
        "parked_proposals":{"threshold":.32},
        "parking_appearance":{"minimum_score":.21,"direct_score":.45,
                              "proposal_weight":.95,"combined_logit":1.6},
    }

    class DistinctCrops:
        def run(self,outputs,feeds):
            assert feeds["rgb"].shape==(2,48,48,3)
            return [np.array([[0.,2.3],[2.3,0.]])]

    detector.parking_engine=DistinctCrops()
    parking=lambda score:[0,2,score,.1,.2,.3,.4,.2,.3,24.,0,0,0,1,True]
    regular=[1,12,.67,.2,.3,.4,.5,.3,.4,24.,0,1,0,1]
    rows=[regular,parking(.24),parking(.32),parking(.20),parking(.45)]
    tiles=np.zeros((6,448,448,3),dtype=np.uint8)
    assert detector.refine_parking(rows,tiles)==[rows[0],rows[1],rows[4]]


def test_bus_crop_direction_resolves_the_front_without_moving_the_box_or_axis():
    import numpy as np
    from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector

    detector = WideTrafficDetector.__new__(WideTrafficDetector)
    detector.report = {"side":448, "bus_direction":{"minimum_detection":.295, "minimum_direction":.68}}

    class Directions:
        def run(self, outputs, feeds):
            assert feeds["rgb"].shape == (3,3,40,40)
            assert feeds["rgb"].dtype == np.float32
            np.testing.assert_allclose(feeds["rgb"][0,:,10,10], [.75,.5,.25], atol=.003)
            np.testing.assert_allclose(feeds["region"][0], [-.4,-.2,.2,.2,1,0])
            return [np.array([[0,-.88],[.95,0],[0,-.54]])]

    detector.bus_direction_engine = Directions()
    bus = [1,12,.62,.2,.3,.4,.5,.3,.4,18.,0,.48,0,1.]
    car = [4,2,*bus[2:]]
    small = [3,12,.66,.21,.31,.22,.32,*bus[7:]]
    rows = [bus.copy(),bus.copy(),bus.copy(),car.copy(),small.copy()]
    tiles = np.empty((6,448,448,3), dtype=np.uint8)
    tiles[:]=[64,128,191]
    detector.refine_bus_directions(rows,tiles)
    assert rows==[[*bus[:10],0,-.88,*bus[12:]],bus,bus,car,small]


def test_bird_appearance_refines_weak_rgb_proposals_and_leaves_road_targets_intact():
    from user_application.apps.web_dashboard.domains.camera_instances import WideTrafficDetector

    detector = WideTrafficDetector.__new__(WideTrafficDetector)
    detector.report = {
        "side": 448, "labels": [3, 2], "thresholds": [.37, .32], "tracking_thresholds": [.32, .23],
        "bird_appearance": {
            "mean": [0] * 6, "std": [1] * 6, "mix": .85, "threshold": .16,
            "range_gain": .8, "range_residual_limit": .70,
        },
    }

    def infer(_, inputs):
        assert inputs["rgb"].shape == (2, 3, 24, 24)
        assert inputs["rgb"].dtype == inputs["features"].dtype == np.float32
        assert np.all(inputs["rgb"] == 1)
        assert inputs["features"].shape == (2, 6)
        return [np.array([[2., .5], [-4., .3]], np.float32)]

    detector.bird_engine = SimpleNamespace(run=infer)
    bird = [1, 3, .24, .4, .4, .45, .46, .42, .43, 16.]
    rejected = [1, 3, .46, .5, .5, .55, .56, .52, .53, 16.]
    car = [1, 2, .36, .4, .4, .45, .46, .42, .43, 8.]
    before = car.copy()
    rows = detector.refine_birds([bird, rejected, car], np.full((6, 448, 448, 3), 255, np.uint8))
    assert rows == [bird, before]
    assert bird[2] > .37 and bird[9] == pytest.approx(23.869, abs=.001)


def test_auxiliary_parking_scan_preserves_primary_boxes_and_skips_a_busy_dispatch():
    import threading
    from user_application.apps.web_dashboard.domains import camera_instances as camera

    detector=camera.WideTrafficDetector.__new__(camera.WideTrafficDetector)
    detector.engine=camera._DirectMLWideTraffic(None,b"wide",())
    detector.report={"labels":[2,11,12],"thresholds":[.4,.4,.4],"side":448,"stride":4,"sha256":"test"}
    detector.parking_lock=threading.Lock()
    detector.parking_index=0
    detector.parking_observer_path=Path("test.onnx")
    calls=[]
    primary_running=threading.Event()
    auxiliary_running=threading.Event()
    proposal=lambda cam,left:[cam,2,.66,left,.30,left+.10,.40,left+.05,.35,0,0,0,0,0,True]

    def observe(image,cam):
        calls.append(cam)
        assert image.size==(448,448)
        if cam==4:
            auxiliary_running.set()
            assert primary_running.wait(2)
        return [proposal(cam,.10),proposal(cam,.40)]

    detector.parking_observer=SimpleNamespace(
        engine=SimpleNamespace(get_providers=lambda:["DmlExecutionProvider"]),
        parking_boxes=observe,
    )
    primary=[1,12,.65,.10,.30,.20,.40,.15,.35,18.,0,0,0,0]

    def infer(_tiles,_grid):
        if detector.parking_lock.locked() and detector.parking_index==3:
            assert auxiliary_running.wait(2)
            primary_running.set()
        return [primary]

    detector.detect_tiles=infer
    tiles=np.zeros((6,448,448,3),np.uint8).tobytes()
    with detector.parking_lock:
        assert detector.detect(tiles,rgb_tiles=True)["rows"]==[primary]
    assert detector.detect(tiles,rgb_tiles=True)["rows"]==[primary,proposal(1,.40)]
    assert detector.detect(tiles,rgb_tiles=True)["rows"]==[primary]
    detector.engine.weights=None
    assert detector.detect(tiles,rgb_tiles=True)["rows"]==[primary,proposal(4,.10),proposal(4,.40)]
    detector.engine.device_failed=True
    assert detector.detect(tiles,rgb_tiles=True)["rows"]==[primary]
    assert calls==[1,4]


def test_bus_candidate_uses_current_calibrated_car_outline_to_reject_duplicate(lab,monkeypatch):
    active={"size":16,"run_id":"active"}
    van=[1,11,235,120,140,330,410]
    extra=[[1,12,150,*van[3:]]]
    monkeypatch.setattr(lab,"read",lambda *_:active)
    monkeypatch.setattr(lab,"native_observations",lambda *a,**kw:([],extra,{"run_id":"bus"},None))
    monkeypatch.setattr(lab,"campus_mask",lambda *a,**kw:(b"this exposure","active"))
    checked=[]
    def centres(im,attitude,packed,source_run,legacy_rows,cameras):
        assert attitude==(5.5,3,-1) and packed==b"this exposure" and source_run=="active"
        assert cameras=={1}
        checked.append(im)
        return {"run_id":"calibrated","rows":[van],"labels":[11]}
    monkeypatch.setattr(lab,"street_observations",centres)
    _,_,_,street=lab.traffic_campus_frame(bytes(3*32*32),(5.5,3,-1),raw_rgb=True)
    assert street["rows"]==[van] and street["bus_proposals"]==[]
    assert len(checked)==1


def test_candidate_lenses_keep_their_original_colour_and_batch_slots(monkeypatch):
    from user_application.apps.web_dashboard.domains import camera_instances as ci
    detector=object.__new__(ci.StreetInstances)
    detector.side=4;detector.channels=[2];detector.engine=object()
    image=np.zeros((8,8,3),np.uint8)
    for cam in range(4):
        y,x=divmod(cam,2)
        image[y*4:y*4+4,x*4:x*4+4]=[cam+1,71,209]
    inputs=[]
    def optical(_,feeds):
        rgb=feeds["rgb"]
        inputs.append(rgb.copy())
        return rgb[:,0],rgb[:,1]
    monkeypatch.setattr(ci,"optical_run",optical)
    monkeypatch.setattr(ci,"centre_candidates",lambda peak,*a,**kw:[float(peak[0,0])])
    _,all_rows=detector.proposals(Image.fromarray(image))
    tiles,rows=detector.proposals(Image.fromarray(image),cameras={1,3})
    assert rows==[[],all_rows[1],[],all_rows[3]] and tiles[0] is None and tiles[2] is None
    assert np.array_equal(inputs[0][[1,3]],inputs[1][[1,3]]) and not inputs[1][[0,2]].any()


def test_two_paired_receivers_can_wait_for_inference_with_a_bounded_queue(lab,monkeypatch):
    import asyncio
    import threading
    import httpx
    router=APIRouter()
    add_urban_routes(router,lab)
    app=FastAPI()
    app.include_router(router)
    running,release=threading.Event(),threading.Event()
    lock=threading.Lock()
    calls=[]
    def mask(*args):
        with lock:
            calls.append(1)
            if len(calls)==2:
                running.set()
        assert release.wait(5)
        return b"RGB","test"
    monkeypatch.setattr(lab,"mask",mask)
    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as client:
            def post(i):
                return client.post("/urban/mask",params={"frame":i},content=jpeg(),headers={"Content-Type":"image/jpeg"})
            pending=[asyncio.create_task(post(i)) for i in range(4)]
            try:
                assert await asyncio.to_thread(running.wait,3)
                assert (await post(4)).status_code==429
            finally:
                release.set()
            replies=await asyncio.gather(*pending)
            assert [int(r.headers["x-flight-frame"]) for r in replies]==list(range(4))
    asyncio.run(exercise())


def test_road_user_geometry_is_bound_to_both_optical_models_and_completed_validation(lab):
    from user_application.apps.web_dashboard.domains.camera_instances import MODEL_SHA256

    run="20261204T000000Z-1234abcd"
    folder=lab.directory(run)
    folder.mkdir(parents=True)
    lab.registry.mkdir(parents=True)
    model={"version":1,"source_sha256":"optical","detector":MODEL_SHA256,"classes":{"1":{}}}
    path=folder/"road_user_model.json"
    def record():
        path.write_text(json.dumps(model),"utf8")
        sha=hashlib.sha256(path.read_bytes()).hexdigest()
        (folder/"evaluation.json").write_text(json.dumps({"source_sha256":"optical","candidate_passed":True,"sha256":sha}),"utf8")
        (lab.registry/"campus_road_users.json").write_text(json.dumps({"run_id":run,"sha256":sha}),"utf8")
    record()
    (folder/"manifest.json").write_text('{"status":"running"}',"utf8")
    assert lab.road_user_observation({"sha256":"optical"}) is None
    (folder/"manifest.json").write_text('{"status":"completed"}',"utf8")
    assert lab.road_user_observation({"sha256":"optical"})["run_id"]==run
    assert lab.road_user_observation({"sha256":"other"}) is None
    path.write_text("{}","utf8")
    assert lab.road_user_observation({"sha256":"optical"}) is None
    model["detector"]="old"
    record()
    assert lab.road_user_observation({"sha256":"optical"}) is None


def test_live_optical_registry_survives_archived_evaluation_files(lab,tmp_path):
    lab.registry.mkdir(parents=True)
    run = "20261203T000000Z-deadbeef"
    model = {"run_id": run, "sha256": "a" * 64, "truth_revision": 2}
    for name in ("active", "campus_active", "detail_active"):
        (lab.registry / (name + ".json")).write_text(json.dumps(model))
    (lab.registry / "campus_optics.json").write_text(json.dumps({"run_id": run, "model_run": run}))
    lab.wide_folder = tmp_path / "wide"
    lab.wide_folder.mkdir()
    wide = {"side": 448, "version": 6, "sha256": "b" * 64, "labels": [2], "thresholds": [.4]}
    (lab.wide_folder / "wide_traffic.json").write_text(json.dumps(wide))
    (lab.wide_folder / "wide_traffic.onnx").write_bytes(b"fixture")
    result = lab.describe()
    assert result["campus"]["wide_traffic"]["sha256"] == wide["sha256"]
    assert all(result[key] is None for key in ("evaluation", "campus_evaluation", "campus_optical_evaluation",
                                                "detail_evaluation"))


def test_newest_wide_model_is_described_with_its_tracking_figures_and_its_high_variant(lab, tmp_path):
    lab.registry.mkdir(parents=True)
    active = {"run_id": "20261203T000000Z-deadbeef", "sha256": "a" * 64, "truth_revision": 2}
    (lab.registry / "campus_active.json").write_text(json.dumps(active))
    models = tmp_path / "detection_models"
    for version, digest in ((6, "6" * 64), (7, "7" * 64), (8, "8" * 64)):
        folder = models / f"wide_traffic_v{version}"
        folder.mkdir(parents=True)
        (folder / "wide_traffic.json").write_text(json.dumps(
            {"side": 448, "version": 3, "sha256": digest, "labels": [2], "thresholds": [.4]}))
        (folder / "wide_traffic.onnx").write_bytes(b"fixture")
    newest = models / "wide_traffic_v8"
    tracking = {"families": {"vehicle": {"sure": [.4, .34], "seen": [.98, .97, .95, .9, .8]}}}
    registry = {"side": 448, "version": 3, "sha256": "8" * 64, "labels": [1, 2], "thresholds": [.5, .4], "tracking": tracking,
                "high_altitude_vehicles": {"minimum_height_m": 27, "sha256": "c" * 64, "folder": "high_altitude"}}
    (newest / "wide_traffic.json").write_text(json.dumps(registry))

    lab.select_wide_model(models)
    assert lab.wide_folder == newest
    # Registered but not delivered: the base model serves every height.
    assert lab.high_altitude_vehicles is None
    described = lab.describe()["campus"]["wide_traffic"]
    assert described["tracking"] == tracking and "high_altitude_vehicles" not in described

    earlier = newest / "high_altitude"
    earlier.mkdir()
    (earlier / "wide_traffic.json").write_text(json.dumps(
        {"side": 448, "version": 3, "sha256": "6" * 64, "labels": [1, 2], "thresholds": [.37, .32],
         "high_altitude_vehicles": {"minimum_height_m": 27, "sha256": "c" * 64}}))
    (earlier / "wide_traffic_high.onnx").write_bytes(b"roof")
    lab.select_wide_model(models)
    assert lab.describe()["campus"]["wide_traffic"]["high_altitude_vehicles"] == {
        "minimum_height_m": 27, "sha256": "c" * 64, "labels": [1, 2], "thresholds": [.37, .32]}

    # A variant beside the base model is read with the base model's own thresholds.
    lab.select_wide_model(tmp_path / "none")
    plain = tmp_path / "none/wide_traffic_v1"
    plain.mkdir(parents=True)
    (plain / "wide_traffic.json").write_text(json.dumps(
        {"side": 448, "version": 3, "sha256": "1" * 64, "labels": [2], "thresholds": [.4],
         "high_altitude_vehicles": {"minimum_height_m": 27, "sha256": "d" * 64}}))
    (plain / "wide_traffic.onnx").write_bytes(b"fixture")
    (plain / "wide_traffic_high.onnx").write_bytes(b"roof")
    lab.select_wide_model(tmp_path / "none")
    assert lab.describe()["campus"]["wide_traffic"]["high_altitude_vehicles"] == {"minimum_height_m": 27, "sha256": "d" * 64}


def test_campus_registry_says_whether_the_surface_model_is_here(lab):
    # 2026-12-12: the surface model's run folder is gone and surface recognition was set aside. The receiver offers
    # its surface views (도심 인지, accumulated photographic 3D) only while the graph is here.
    lab.registry.mkdir(parents=True)
    active = {"run_id": "20261203T000000Z-deadbeef", "sha256": "a" * 64}
    (lab.registry / "campus_active.json").write_text(json.dumps(active))
    assert lab.describe()["campus"]["surface"] is False
    run = lab.directory(active["run_id"])
    run.mkdir(parents=True)
    (run / "model.onnx").write_bytes(b"graph")
    assert lab.describe()["campus"]["surface"] is True


def test_unpublished_model_is_reported(lab):
    router = APIRouter()
    add_urban_routes(router, lab)
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        assert client.get("/urban/training").json()["active"] is None
        assert client.get("/urban/comparison/example").status_code == 404
        data = dict(content=jpeg(), headers={"Content-Type": "image/jpeg"})
        assert client.post("/urban/mask?frame=1", **data).status_code == 503
        assert client.post("/urban/mask?frame=-1", **data).status_code == 400
        data["headers"]["Origin"] = "http://example.org"
        assert client.post("/urban/mask?frame=1", **data).status_code == 403


def test_field_photo_report_and_image_follow_the_completed_check_of_the_active_model(lab):
    model = "20261203T000000Z-deadbeef"
    check = "20261203T001000Z-cafecafe"
    lab.registry.mkdir(parents=True)
    lab.directory(model).mkdir(parents=True)
    lab.directory(check).mkdir()
    active = {"run_id": model, "sha256": "a" * 64}
    report = {"run_id": check, "model_run": model, "sha256": active["sha256"], "pixels": 45}
    (lab.registry / "campus_active.json").write_text(json.dumps(active))
    (lab.registry / "campus_field.json").write_text(json.dumps({"run_id": check, "model_run": model}))
    (lab.directory(model) / "evaluation.json").write_text("{}")
    (lab.directory(check) / "evaluation.json").write_text(json.dumps(report))
    (lab.directory(check) / "comparison.jpg").write_bytes(jpeg())
    router = APIRouter()
    add_urban_routes(router, lab)
    app = FastAPI()
    app.include_router(router)
    image_url = f"/urban/comparison/{check}?scene=campus_field"
    with TestClient(app) as client:
        manifest = lab.directory(check) / "manifest.json"
        manifest.write_text('{"status":"running"}')
        assert client.get("/urban/training").json()["campus_field_evaluation"] is None
        assert client.get(image_url).status_code == 404
        manifest.write_text('{"status":"completed"}')
        assert client.get("/urban/training").json()["campus_field_evaluation"] == report
        assert client.get(image_url).content == jpeg()
        assert client.get(f"/urban/comparison/{model}?scene=campus_field").status_code == 404
        active["sha256"] = "b" * 64
        (lab.registry / "campus_active.json").write_text(json.dumps(active))
        assert client.get("/urban/training").json()["campus_field_evaluation"] is None
        assert client.get(image_url).status_code == 404


def test_ground_contact_report_matches_a_completed_optical_checkpoint(lab):
    active={"run_id":"20261203T000000Z-deadbeef","sha256":"a"*64}
    contact={"run_id":"20261204T000000Z-12345678","source_sha256":active["sha256"]}
    active["ground_contact"]=contact
    folder=lab.directory(contact["run_id"])
    folder.mkdir(parents=True)
    result={"parent":active["run_id"],"parent_sha256":active["sha256"],"classes":{}}
    (folder/"evaluation.json").write_text(json.dumps(result))
    assert lab.campus_ground_contact_evaluation(active) is None
    (folder/"manifest.json").write_text('{"status":"completed"}')
    assert lab.campus_ground_contact_evaluation(active)==result
    assert lab.campus_ground_contact_evaluation({**active,"sha256":"b"*64}) is None
    assert lab.campus_ground_contact_evaluation({**active,"run_id":"20261204T000000Z-90008668"}) is None


def test_overlay_keeps_camera_quadrants_and_background_transparency(lab, monkeypatch):
    run_id = "20261203T000000Z-deadbeef"
    monkeypatch.setattr(lab, "read", lambda _: {"size": 8, "run_id": run_id})

    def infer(_, feeds):
        rgb = feeds["rgb"]
        logits = np.zeros((1, 5, 8, 8))
        logits[:, 1] = rgb[:, 0] - 0.5
        return [logits]

    lab.engine = SimpleNamespace(run=infer)
    lab.run_id = run_id
    result, selected = lab.mask(jpeg())
    assert selected == run_id
    with Image.open(io.BytesIO(result)) as image:
        assert image.info["transparency"] == 0
        assert np.all(np.array(image)[:8, :8] == 1)
        assert np.all(np.array(image)[8:, :] == 0)
        assert np.all(np.array(image)[:, 8:] == 0)
    with pytest.raises(ValueError, match="size"):
        lab.mask(jpeg((8, 8)))


def test_metric_atlas_encodes_each_quadrant_with_class_range_and_confidence(lab, monkeypatch):
    run_id = "20261203T000000Z-deadbeef"
    monkeypatch.setattr(lab, "read", lambda _: {"size": 8, "run_id": run_id, "schema_version": 2})

    def infer(_, feeds):
        x = feeds["rgb"][:, :1]
        logits = np.zeros((1, 5, 8, 8))
        logits[:, 3] = 12 * x[:, 0]
        return logits, 0.25 + 0.5 * x

    lab.run_id, lab.engine = run_id, SimpleNamespace(run=infer)
    data, selected = lab.mask(jpeg(), metric=True)
    pixels = np.asarray(Image.open(io.BytesIO(data)))
    assert selected == run_id
    assert pixels.shape == (16, 16, 3)
    assert np.all(pixels[2:6, 2:6] == [3, 191, 255])
    assert np.all(pixels[10:14, 10:14] == [0, 64, 51])
    with pytest.raises(FileNotFoundError, match="Metric"):
        monkeypatch.setattr(lab, "read", lambda _: {"size": 8, "run_id": run_id})
        lab.mask(jpeg(), metric=True)


def test_schedule_accepts_local_same_origin_and_carries_only_a_known_model(lab, monkeypatch):
    router = APIRouter()
    add_urban_routes(router, lab)
    app = FastAPI()
    app.include_router(router)
    monkeypatch.setattr(lab, "schedule_training", lambda kind, at: {"kind": kind, "start_at": at})
    params = {"kind": "detail", "at": "2099-01-01T00:00:00Z"}
    headers = {"Origin": "http://127.0.0.1"}
    with TestClient(app, base_url=headers["Origin"], client=("127.0.0.1", 45000)) as client:
        assert client.post("/urban/schedule", params=params, headers=headers).json()["kind"] == "detail"
        assert (
            client.post(
                "/urban/schedule", params=params, headers={"Origin": "http://example.org"}
            ).status_code
            == 403
        )
        assert (
            client.post("/urban/schedule", params={**params, "kind": "unknown"}, headers=headers).status_code
            == 422
        )
    with TestClient(app, base_url=headers["Origin"], client=("192.0.2.1", 45000)) as client:
        assert client.post("/urban/schedule", params=params, headers=headers).status_code == 403


def test_campus_batch_and_interval_tiles_use_matching_lens_and_pose(lab,monkeypatch):
    run="20261203T000000Z-deadbeef"
    active={"size":8,"run_id":run,"classes":list(range(13)),"intervals":[1.,2.,3.]}
    monkeypatch.setattr(lab,"read",lambda name:active if name=="campus_active.json" else None)
    def predict(_,feeds):
        assert list(feeds["lens"])==[0,1,2,3]
        assert feeds["rgb"].shape==(4,3,8,8) and feeds["rgb"][0,:,4,4].min()>.95
        assert feeds["rgb"][1:,:,:,4].max()<.05
        np.testing.assert_allclose(feeds["attitude"],[[6,-4,3]]*4)
        labels=np.broadcast_to(np.array([10,5,1,0],np.uint8)[:,None,None],(4,8,8))
        return labels,np.full(labels.shape,.5),np.full(labels.shape,.1),np.full(labels.shape,.8)
    lab.campus_run,lab.campus_engine=run,SimpleNamespace(run=predict)
    router=APIRouter();add_urban_routes(router,lab);app=FastAPI();app.include_router(router)
    with TestClient(app) as client:
        data=dict(content=jpeg(),headers={"Content-Type":"image/jpeg"})
        url="/urban/mask?frame=73&scene=campus&metric=true&height_m=6&pitch_deg=-4&roll_deg=3"
        result=client.post(url,**data)
        assert result.status_code==200 and result.headers["x-model-run"]==run and result.headers["x-flight-frame"]=="73"
        out=np.array(Image.open(io.BytesIO(result.content)))
        assert out.shape==(32,16,3)
        direct=client.post(url,content=jpeg(),headers={**data["headers"],"Accept":"application/vnd.aerodt.optical-rgba.v1"})
        assert direct.status_code==200 and direct.headers["x-flight-frame"]=="73"
        assert direct.headers["content-type"]=="application/vnd.aerodt.optical-rgba.v1"
        from communication.web.response_compression import TileAwareGZipMiddleware
        wire=FastAPI()
        wire.include_router(router)
        wire.add_middleware(TileAwareGZipMiddleware)
        for host,encodings,expected in [("127.0.0.1","gzip","identity"),("::1","gzip","identity"),
                                        ("192.0.2.1","gzip","gzip"),("127.0.0.1","gzip, identity;q=0","gzip")]:
            with TestClient(wire,client=(host,43000)) as receiver:
                reply=receiver.post(url,content=jpeg(),headers={**data["headers"],"Accept":direct.headers["content-type"],
                                                               "Accept-Encoding":encodings})
                assert reply.headers["content-encoding"]==expected and reply.content==direct.content
        raw=np.frombuffer(direct.content,np.uint8).reshape(32,16,4)
        np.testing.assert_array_equal(raw[:,:,:3],out)
        assert np.all(raw[:,:,3]==255)
        from user_application.apps.web_dashboard.domains.camera_instances import MODEL_NAME
        damaged=lab.registry/"pretrained"/MODEL_NAME
        damaged.parent.mkdir(parents=True,exist_ok=True)
        damaged.write_bytes(b"damaged optical weights")
        fallback=client.post(url+"&instances=true",**data)
        assert fallback.status_code==200 and fallback.content==result.content
        assert "x-aerodt-instance-model" not in fallback.headers
        assert lab.failed_detector_file is not None
        boxes=[[1,1,230,10,20,50,70],[1,1,222,51,20,92,71]]
        monkeypatch.setattr(lab,"instance_boxes",lambda data:boxes)
        street={"version":1,"run_id":run,"rows":[[1,11,212,44,140,92,176,68,158,730,182,389,71,235]]}
        monkeypatch.setattr(lab,"street_observations",lambda data,attitude,packed,source_run,legacy_rows:street)
        measured=client.post(url+"&instances=true",**data)
        assert json.loads(measured.headers["x-aerodt-street-objects"])==street
        assert json.loads(measured.headers["x-aerodt-instances"])==boxes
        assert measured.headers["x-model-run"]==run and measured.headers["x-flight-frame"]=="73"
        assert "x-aerodt-instances" not in result.headers
        for i,(cl,lo,hi) in enumerate([(10,102,153),(5,76,178),(1,51,204),(0,51,204)]):
            y,x=divmod(i,2);y=y*8+3;x=x*8+3
            np.testing.assert_array_equal(out[y,x],[cl,128,204])
            np.testing.assert_allclose(out[16+y,x],[lo,hi,0],atol=1)
        assert client.post(url.split("&roll_deg")[0],**data).status_code==422
        assert client.post(url.replace("pitch_deg=-4","pitch_deg=nan"),**data).status_code==422
        assert client.post(url,content=jpeg((8,8)),headers=data["headers"]).status_code==422
        assert client.post(url,content=jpeg(),headers={"Content-Type":"image/png"}).status_code==400
        monkeypatch.setattr(lab,"read",lambda name:None)
        assert client.post(url,**data).status_code==503


def test_optical_sweep_visits_unseeded_quadrants_with_a_fixed_detection_budget():
    from user_application.apps.web_dashboard.domains.fisheye_pedestrians import road_strips

    axes = [[1,0,0], [-1,0,0], [0,1,0], [0,-1,0]]
    rig = dict(hfov_deg=196, mounts=[dict(direction_frd=d, image_up_frd=[0,0,-1]) for d in axes])
    mask = np.zeros((128,128,4), np.uint8)
    headings = set()
    for step in range(8):
        strips = road_strips(mask, rig, (5.5,0,0), survey=step)
        assert len(strips) == 4
        headings.update(a for _, a, *_ in strips)
    assert len(headings) == 12


def test_canine_zoom_needs_a_classified_native_coat_and_excludes_a_person_or_tile_seam(monkeypatch):
    from user_application.apps.web_dashboard.domains import camera_dog_windows as zoom

    rig = {"hfov_deg": 196}
    monkeypatch.setattr(zoom, "pavement_candidates",
                        lambda *_: [(1., 3, .5, .5, 6., None)])
    image = Image.new("RGB", (1280,1280), (100,100,100))
    image.paste((164,116,80),(947,947,974,974))
    def detector(rows):
        return SimpleNamespace(boxes=lambda *args: rows)
    box = [0,14,183,65,65,145,145]
    result = zoom.zoom_dogs(detector([box]), image, rig, (5.5,0,0))
    assert len(result) == 1 and result[0][:3] == [3,14,183]
    assert all(298 <= coord <= 342 for coord in result[0][3:])
    assert zoom.zoom_dogs(detector([[0,1,*box[2:]], [0,14,245,0,20,200,200]]), image, rig, (5.5,0,0)) == []
    assert zoom.zoom_dogs(detector([box]), Image.new("RGB", image.size, "grey"), rig, (5.5,0,0)) == []


def test_dog_category_uses_its_own_coco_score_and_winning_class():
    from user_application.apps.web_dashboard.domains.camera_instances import CameraInstances

    detector=CameraInstances.__new__(CameraInstances)
    detector.grid=np.array([[4,5]], dtype=np.float32)
    detector.stride=np.array([[16]], dtype=np.float32)
    row=np.zeros((1,85), dtype=np.float32)
    row[0,4]=.9
    row[0,5+16]=.75
    assert detector.decode(row,3)[0][:2] == [3,14]
    row[0,5+15]=.95
    assert detector.decode(row,3) == []


def test_detectors_lists_each_installed_version_newest_first_with_the_one_in_use(tmp_path):
    models = tmp_path / "detection_models"
    for version, images in ((7, 4220), (8, 9029), (10, 100)):
        folder = models / f"wide_traffic_v{version}"
        folder.mkdir(parents=True)
        (folder / "wide_traffic.onnx").write_bytes(b"graph")
        (folder / "wide_traffic.json").write_text(json.dumps({
            "test_images": images, "train_images": 10 * images, "steps": version * 1000, "split": "sections",
            "test": {"1": {"threshold": .37, "truth": 50, "tp": 30, "fp": 3, "precision": .91, "recall": .6,
                           "by_range_m": {"0-10": {"truth": 5, "recall": .9}}}},
            "heading_test": {"2": {"nose_median_deg": 5.9}},
            "training_recipe": {"continued_from": f"v{version - 1}", "reason": "why", "photos": {"many": 1}},
            # From 27 m up v7 answered with a graph built on v6, v8 with its own trained on views 25 to 45 m (2026-12-12).
            **({"high_altitude_vehicles": {"folder": "high", "minimum_height_m": 27,
                                           "base": "wide_traffic_v6" if version == 7 else "wide_traffic_v8",
                                           **({"heights_m": [25, 45]} if version == 8 else {})}}
               if version in (7, 8) else {})}), "utf8")
    (models / "wide_traffic_v9").mkdir()  # no graph: not a detector the server could use
    lab = UrbanPerception(tmp_path / "workspace")
    lab.select_wide_model(models)
    listed = lab.detectors()
    assert listed["active"] == "wide_traffic_v8", "the server answers with the newest one it is set to look for"
    assert [row["name"] for row in listed["detectors"]] == ["wide_traffic_v10", "wide_traffic_v8", "wide_traffic_v7"]
    assert [row["active"] for row in listed["detectors"]] == [False, True, False]
    newest = listed["detectors"][1]
    assert newest["test_images"] == 9029 and newest["steps"] == 8000 and newest["continued_from"] == "v7"
    assert newest["test"]["1"] == {"precision": .91, "recall": .6, "truth": 50, "by_range_m": {"0-10": {"truth": 5, "recall": .9}}}
    assert newest["heading_test"] == {"2": {"nose_median_deg": 5.9}} and newest["built"][:4].isdigit()
    assert "photos" not in newest, "only what the page shows leaves the server"
    assert [row["high_altitude"] for row in listed["detectors"]] == [
        None, {"minimum_height_m": 27, "graph": "wide_traffic_v8", "heights_m": [25, 45]},
        {"minimum_height_m": 27, "graph": "wide_traffic_v6", "heights_m": None}]
    router = APIRouter()
    add_urban_routes(router, lab)
    app = FastAPI()
    app.include_router(router)
    assert TestClient(app).get("/urban/detectors").json() == listed
