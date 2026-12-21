"""Individual RGB detections from the frozen COCO YOLOX-S release."""

import hashlib
import io
import json
import logging
import math
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from time import perf_counter

import numpy as np
from PIL import Image
from intelligence.training.drone_urban.bus_proposals import recover_buses, box_iou, pedestrian_views, score_regions
from intelligence.training.drone_urban.front_vehicles import confirm_front_cars, front_model, front_regions, front_supplements
from intelligence.training.drone_urban.street_centre_output import area_rgb, centre_candidates, distinct_ranges
from intelligence.training.drone_urban.street_range_geometry import apply_calibration
from intelligence.training.drone_urban.wide_bus_appearance import verify_wide_buses


MODEL_SHA256 = "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063"
MODEL_NAME = "yolox_s_0_1_1rc0.onnx"
MODEL_URL = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx"
SIDE = 640
# These COCO categories have direct equivalents in this receiver. A generic
# truck box cannot distinguish a delivery van. The campus centre head learns that class.
CATEGORIES = {0: (1,.35), 1: (9,.27), 2: (2,.60), 5: (12,.45), 16: (14,.36)}


def batched_lens_detector(raw, lens_count):
    """Batch the pinned YOLOX graph and return the same rows with their anchor IDs."""
    import onnx
    from onnx import TensorProto, helper, numpy_helper
    model=onnx.load_from_string(raw)
    graph=model.graph
    shapes={n.input[1] for n in graph.node if n.op_type=="Reshape"}
    constants=[v for v in graph.initializer if v.name in shapes]
    if len(constants)!=3 or any(numpy_helper.to_array(v).tolist()!=[1,85,-1] for v in constants):
        raise ValueError("Unexpected YOLOX detection heads")
    for v in constants:
        v.CopyFrom(numpy_helper.from_array(np.array([lens_count,85,-1],np.int64),v.name))
    old_input=graph.input[0].name
    output=graph.output[0].name
    del graph.value_info[:]
    del graph.input[:]
    del graph.output[:]
    graph.input.append(helper.make_tensor_value_info("tiles",TensorProto.UINT8,[lens_count,SIDE,SIDE,3]))
    def constant(name,values):
        graph.initializer.append(numpy_helper.from_array(np.array(values,np.int64),name))
        return name
    prepare=[
        helper.make_node("Cast",["tiles"],["camera_float"],to=TensorProto.FLOAT),
        helper.make_node("Gather",["camera_float",constant("bgr_order",[2,1,0])],["camera_bgr"],axis=3),
        helper.make_node("Transpose",["camera_bgr"],[old_input],perm=[0,3,1,2]),
    ]
    for node in reversed(prepare):graph.node.insert(0,node)
    # Copy a bounded number of full COCO rows back from the GPU. If even the
    # last row can pass our weakest proposal, that lens takes the exhaustive path.
    anchors=sum((SIDE//stride)**2 for stride in (8,16,32))
    limit=256
    graph.node.extend([
        helper.make_node("Gather",[output,constant("objectness_column",4)],["objectness"],axis=2),
        helper.make_node("TopK",["objectness",constant("anchor_limit",[limit])],["top_scores","anchor_ids"],axis=1),
        helper.make_node("Add",["anchor_ids",constant("camera_offset",[[i*anchors] for i in range(lens_count)])],["global_ids"]),
        helper.make_node("Reshape",[output,constant("anchor_shape",[lens_count*anchors,85])],["flat_anchors"]),
        helper.make_node("Gather",["flat_anchors","global_ids"],["camera_rows"],axis=0),
    ])
    graph.output.extend([helper.make_tensor_value_info("camera_rows",TensorProto.FLOAT,[lens_count,limit,85]),
                         helper.make_tensor_value_info("anchor_ids",TensorProto.INT64,[lens_count,limit])])
    return model.SerializeToString()


_dml_dispatch = threading.Lock()


class _OpenVinoWideTraffic:
    def __init__(self, weights):
        from openvino import Core

        core=Core()
        model=core.read_model(model=weights,weights=b"")
        compiled=core.compile_model(model,"CPU",{
            "PERFORMANCE_HINT":"LATENCY",
            "INFERENCE_PRECISION_HINT":"f32",
            "INFERENCE_NUM_THREADS":min(6,os.cpu_count() or 1),
        })
        self.outputs=[compiled.output(name) for name in ("scores","indices","geometry")]
        self.request=compiled.create_infer_request()
        self.weights=weights
        self.fallback=None

    def run(self, _outputs, feeds):
        if self.request is not None:
            try:
                values=self.request.infer(feeds,share_inputs=True)
                return [values[output] for output in self.outputs]
            except RuntimeError as exc:
                logging.getLogger(__name__).warning("Wide traffic OpenVINO inference failed, using ONNX Runtime: %s",exc)
                self.fallback=optical_session(self.weights,gpu=False)
                self.weights=self.request=None
                self.outputs=()
        return optical_run(self.fallback,feeds)


def _wide_traffic_cpu_session(weights):
    try:
        return _OpenVinoWideTraffic(weights)
    except ModuleNotFoundError as exc:
        if exc.name!="openvino":
            logging.getLogger(__name__).warning("Wide traffic OpenVINO import failed: %s",exc)
    except (ImportError,OSError,RuntimeError,ValueError) as exc:
        logging.getLogger(__name__).warning("Wide traffic OpenVINO unavailable, using ONNX Runtime: %s",exc)
    return optical_session(weights,gpu=False)


class _DirectMLWideTraffic:
    def __init__(self, engine, weights, errors):
        self.engine=engine
        self.weights=weights
        self.errors=errors
        self.device_failed=False
        self.slow_dispatches=0
        self.compared_cpu=False

    def run(self, _outputs, feeds):
        if self.weights is None:
            return optical_run(self.engine,feeds)
        try:
            # Adapter speed excludes time queued behind unrelated GPU work.
            # A busy renderer or another session cannot trigger CPU fallback
            # by making a healthy dispatch wait for its turn.
            with _dml_dispatch:
                started=perf_counter()
                result=self.engine.run(None,feeds)
                elapsed=perf_counter()-started
        except self.errors as exc:
            logging.getLogger(__name__).warning("Wide traffic DirectML inference failed, switching to CPU: %s",exc)
            self.device_failed=True
            self.engine=_wide_traffic_cpu_session(self.weights)
            self.weights=None
            return optical_run(self.engine,feeds)

        if not self.compared_cpu:
            # A software or low-power adapter can offer DirectML yet take
            # the entire 20 Hz cycle on each serialized dispatch.
            self.slow_dispatches=self.slow_dispatches+1 if elapsed>.050 else 0
            if self.slow_dispatches>=4:
                self.compare_cpu(feeds,elapsed)
        return result

    def compare_cpu(self, feeds, gpu_elapsed):
        self.compared_cpu=True
        try:
            cpu=_wide_traffic_cpu_session(self.weights)
            optical_run(cpu,feeds)
            started=perf_counter()
            optical_run(cpu,feeds)
        except self.errors as exc:
            logging.getLogger(__name__).info("Wide traffic CPU speed comparison failed: %s",exc)
            return
        if perf_counter()-started<.85*gpu_elapsed:
            logging.getLogger(__name__).info("Wide traffic CPU inference is faster than the available DirectML adapter")
            self.engine=cpu
            self.weights=None


def _wide_traffic_session(weights):
    import onnxruntime as ort

    if "DmlExecutionProvider" in ort.get_available_providers():
        engine=optical_session(weights)
        if engine.get_providers()[0]=="DmlExecutionProvider":
            errors=ort.capi.onnxruntime_pybind11_state
            return _DirectMLWideTraffic(engine,weights,
                (RuntimeError,UnicodeDecodeError,errors.Fail,errors.RuntimeException,errors.EPFail))
    return _wide_traffic_cpu_session(weights)


class WideTrafficDetector:
    """One six-lens pass with a compact, trained traffic centre and range head."""
    HIGH_VEHICLE_MODEL = "wide_traffic_high.onnx"

    def __init__(self, folder, *, parking_observer_path=None, high_vehicles=False):
        self.report=json.loads((folder/"wide_traffic.json").read_bytes())
        self.high_bus_calibration=None
        self.bus_appearance=None
        self.bus_appearance_engine=None
        path=folder/"wide_traffic.onnx"
        if high_vehicles:
            variant=self.report.get("high_altitude_vehicles")
            if not variant or not variant.get("sha256"):
                raise ValueError("High-altitude vehicle checkpoint is not registered")
            if "folder" in variant:
                # A variant built on an earlier base model is kept whole in a
                # folder of its own, with that model's graphs and calibration.
                name=variant["folder"]
                if not isinstance(name,str) or not name or name in (".","..") or "/" in name or "\\" in name:
                    raise ValueError("High-altitude vehicle folder is not a plain name")
                folder=folder/name
                self.report=json.loads((folder/"wide_traffic.json").read_bytes())
                if (self.report.get("high_altitude_vehicles") or {}).get("sha256")!=variant["sha256"]:
                    raise ValueError("High-altitude vehicle checkpoint does not match its registration")
                variant=self.report["high_altitude_vehicles"]
            path=folder/self.HIGH_VEHICLE_MODEL
            self.report["sha256"]=variant["sha256"]
            self.high_bus_calibration=variant.get("bus_calibration")
            self.bus_appearance=variant.get("bus_appearance")
        raw=path.read_bytes()
        if hashlib.sha256(raw).hexdigest()!=self.report["sha256"]:
            raise ValueError("Wide traffic model checksum mismatch")
        self.engine=_wide_traffic_session(raw)
        if self.bus_appearance:
            weights=(folder/"wide_bus_appearance.onnx").read_bytes()
            if hashlib.sha256(weights).hexdigest()!=self.bus_appearance["sha256"]:
                raise ValueError("Wide bus appearance model checksum mismatch")
            self.bus_appearance_engine=optical_session(weights,gpu=False)
        self.parking_engine=None
        if appearance:=self.report.get("parking_appearance"):
            weights=(folder/"parking_appearance.onnx").read_bytes()
            if hashlib.sha256(weights).hexdigest()!=appearance["sha256"]:
                raise ValueError("Parking appearance model checksum mismatch")
            self.parking_engine=optical_session(weights,gpu=False)
        self.rider_engine=None
        if appearance:=self.report.get("rider_appearance"):
            weights=(folder/"rider_appearance.onnx").read_bytes()
            if hashlib.sha256(weights).hexdigest()!=appearance["sha256"]:
                raise ValueError("Rider appearance model checksum mismatch")
            self.rider_engine=optical_session(weights,gpu=False)
        self.bus_direction_engine=None
        if appearance:=self.report.get("bus_direction"):
            weights=(folder/"bus_direction.onnx").read_bytes()
            if hashlib.sha256(weights).hexdigest()!=appearance["sha256"]:
                raise ValueError("Bus direction model checksum mismatch")
            self.bus_direction_engine=optical_session(weights,gpu=False)
        self.bird_engine=None
        if appearance:=self.report.get("bird_appearance"):
            weights=(folder/"bird_appearance.onnx").read_bytes()
            if hashlib.sha256(weights).hexdigest()!=appearance["sha256"]:
                raise ValueError("Bird appearance model checksum mismatch")
            self.bird_engine=optical_session(weights,gpu=False)
        self.lock=threading.Lock()
        # A model that answers parked cars itself has no use for the second car detector on alternate lenses.
        self.parking_observer_path=parking_observer_path if self.report.get("auxiliary_car_observer",True) else None
        self.parking_observer=None
        self.parking_lock=threading.Lock()
        self.parking_index=0

    def detect(self, data, *, rgba=False, rgb_tiles=False):
        cfg=self.report
        side=cfg["side"];grid=side//cfg["stride"]
        if rgb_tiles:
            if side!=448 or len(data)!=6*side*side*3:
                raise ValueError("Expected six calibrated 448×448 RGB tiles")
            tiles=np.frombuffer(data,np.uint8).reshape(6,side,side,3)
        else:
            if rgba:
                if side!=448 or len(data)!=6*side*side*4:
                    raise ValueError("Expected six calibrated 448×448 RGBA tiles")
                raw=np.frombuffer(data,np.uint8).reshape(3*side,2*side,4)[:,:,:3]
            else:
                with Image.open(io.BytesIO(data)) as image:
                    if image.format!="JPEG" or image.size!=(2*side,3*side):
                        raise ValueError("Expected a calibrated six-lens wide-angle exposure")
                    raw=np.asarray(image.convert("RGB"))
            tiles=np.ascontiguousarray(raw.reshape(3,side,2,side,3).transpose(0,2,1,3,4).reshape(6,side,side,3))
        cam=self.reserve_parking()
        if cam is None:
            rows=self.detect_tiles(tiles,grid)
        else:
            try:
                if self.engine.weights is None:
                    # When the primary model is faster on the CPU, the known
                    # working GPU can still observe the selected lens.
                    with ThreadPoolExecutor(max_workers=1) as worker:
                        pending=worker.submit(self.observe_parking,tiles[cam],cam)
                        rows=self.detect_tiles(tiles,grid)
                        extra=pending.result()
                else:
                    rows=self.detect_tiles(tiles,grid)
                    extra=self.observe_parking(tiles[cam],cam)
                rows.extend(self.distinct_parking(extra,rows,cam))
            finally:
                self.parking_lock.release()
        return {"sha256":cfg["sha256"],"rows":rows}

    def detect_tiles(self,tiles,grid):
        cfg=self.report
        with self.lock:
            scores,indices,geometry=optical_run(self.engine,{"tiles":tiles})
        if getattr(self,"bus_appearance_engine",None) is not None:
            scores=verify_wide_buses(self.bus_appearance_engine,tiles,scores,indices,geometry,grid,self.bus_appearance)
        parking=getattr(self,"parking_engine",None)
        proposal_floor=cfg["parking_appearance"]["proposal_floor"] if parking is not None else None
        bird=getattr(self,"bird_engine",None)
        bird_floor=cfg["bird_appearance"]["proposal_floor"] if bird is not None else None
        rows=self.decode(scores,indices,geometry,grid,parking_floor=proposal_floor,bird_floor=bird_floor)
        if parking is not None:
            rows=self.refine_parking(rows,tiles)
        if bird is not None:
            rows=self.refine_birds(rows,tiles)
        if getattr(self,"rider_engine",None) is not None:
            self.refine_riders(rows,tiles)
        if getattr(self,"bus_direction_engine",None) is not None:
            self.refine_bus_directions(rows,tiles)
        return rows

    def reserve_parking(self):
        # Give each road-facing lens two visits for one nadir visit. Keep
        # the optional GPU work to one lens on alternate exposures.
        lenses=(1,4,2,5,3,4,5,2,3)
        if getattr(self,"parking_observer_path",None) is None:
            return None
        if not isinstance(self.engine,_DirectMLWideTraffic) or self.engine.device_failed:
            return None
        if not self.parking_lock.acquire(blocking=False):
            return None
        index=self.parking_index
        self.parking_index=(index+1)%(2*len(lenses))
        if index%2:
            self.parking_lock.release()
            return None
        return lenses[index//2]

    def observe_parking(self,tile,cam):
        try:
            if self.engine.device_failed:
                return []
            if self.parking_observer is None:
                self.parking_observer=CameraInstances(self.parking_observer_path,batch=False)
            observer=self.parking_observer
            if "DmlExecutionProvider" not in observer.engine.get_providers():
                self.parking_observer_path=None
                return []
            proposals=observer.parking_boxes(Image.fromarray(tile),cam)
            if "DmlExecutionProvider" not in observer.engine.get_providers():
                self.parking_observer_path=None
                return []
            return proposals
        except (OSError,RuntimeError,ValueError) as exc:
            logging.getLogger(__name__).warning("Parking camera observer unavailable: %s",exc)
            self.parking_observer_path=None
            return []

    def distinct_parking(self,extra,rows,cam):
        if not extra:
            return []
        cuts=dict(zip(self.report["labels"],self.report["thresholds"]))
        primary=[row for row in rows if row[0]==cam and row[1] in (2,11,12) and
                 (row[2]>=cuts[row[1]] or len(row)>14 and row[14])]
        return [candidate for candidate in extra if not any(
            box_iou(candidate[3:7],row[3:7])>(.31 if row[1]==2 else .53) for row in primary
        )]

    def calibrated_bus_scores(self, score, anchor, geometry, camera, grid, bus_head, birth):
        settings=self.high_bus_calibration
        start=settings["first_proposal"]
        selected=np.flatnonzero((anchor[start:]//(grid*grid)==bus_head)&np.isfinite(geometry[start:]).all(axis=1))+start
        if not len(selected):
            return score
        cells=anchor[selected]
        g=geometry[selected]
        xy=(np.column_stack((cells%grid,cells//grid%grid))+g[:,:2].clip(0,1))/grid
        wh=np.exp(g[:,2:4].clip(-4,4))/32
        visible=(xy+wh/2).clip(0,1)-(xy-wh/2).clip(0,1)
        slant=np.exp(g[:,6].clip(-4,5))/wh.max(axis=1)
        lens_scale=2*math.tan(math.radians(settings["lens_hfov_deg"][camera])/2)
        off_axis=np.linalg.norm((xy-.5)*lens_scale,axis=1)
        length=visible.max(axis=1)*slant*lens_scale/np.hypot(1,off_axis)
        # The side estimate is the visible image span at the model's slant
        # range. Use it only to calibrate a bus peak from the altitude head.
        selected=selected[length>=settings["minimum_long_side_m"]]
        if not len(selected):
            return score
        raw_birth=settings["raw_birth_threshold"]
        odds_scale=(birth/(1-birth))/(raw_birth/(1-raw_birth))
        calibrated=score.copy()
        value=calibrated[selected]
        calibrated[selected]=odds_scale*value/(1-value+odds_scale*value)
        return calibrated

    def decode(self,scores,indices,geometry,grid,*,parking_floor=None,bird_floor=None):
        cfg=self.report
        thresholds=np.asarray(cfg["thresholds"])
        lower=np.asarray(cfg.get("tracking_thresholds",cfg["thresholds"]))
        labels_by_head=np.asarray(cfg["labels"])
        if bird_floor is not None:
            lower=np.where(labels_by_head==3,bird_floor,lower)
        parking=cfg.get("parked_proposals")
        base_heads=len(labels_by_head)
        if parking:
            thresholds=np.append(thresholds,parking["threshold"])
            lower=np.append(lower,parking["threshold"] if parking_floor is None else parking_floor)
            labels_by_head=np.append(labels_by_head,2)
        bus_head=cfg["labels"].index(12) if getattr(self,"high_bus_calibration",None) else None
        rows=[]
        for cam,(score,anchor,g) in enumerate(zip(scores,indices,geometry)):
            if bus_head is not None:
                score=self.calibrated_bus_scores(score,anchor,g,cam,grid,bus_head,thresholds[bus_head])
            group=anchor//(grid*grid)
            selected=np.flatnonzero((score>=lower[group])&np.isfinite(g).all(axis=1))
            order=np.lexsort((-score[selected],score[selected]<thresholds[group[selected]],group[selected]>=base_heads))
            candidates=selected[order]
            anchor=anchor[candidates]; g=g[candidates]; score=score[candidates]
            labels=labels_by_head[group[candidates]]
            parked=group[candidates]>=base_heads
            strong=score>=thresholds[group[candidates]]
            xy=(np.column_stack((anchor%grid,anchor//grid%grid))+g[:,:2].clip(0,1))/grid
            wh=np.exp(g[:,2:4].clip(-4,4))/32
            uv=xy+wh*g[:,4:6].clip(-1.3,1.3)
            distance=np.exp(g[:,6].clip(-4,5))/wh.max(axis=1)
            box=np.column_stack((xy-wh/2,xy+wh/2)).clip(0,1)
            edge=np.minimum(box[:,:2],1-box[:,2:]).min(axis=1)<.013
            fragment=edge&(cfg.get("version",1)>=3)
            extent=np.where(fragment,.20,.03)[:,None]
            valid=(distance>=.2)&(distance<=np.where(labels==4,106,70))&((uv>=-extent)&(uv<=1+extent)).all(axis=1)
            box,uv,distance,labels,score,g,fragment,parked,strong=(a[valid] for a in (box,uv,distance,labels,score,g,fragment,parked,strong))
            boxes=np.round(box,4)
            # Retain the same asymmetric NMS: the accepted box is rounded as
            # it is on the wire, while the current proposal has full precision.
            lo=np.maximum(boxes[:,None,:2],box[None,:,:2])
            hi=np.minimum(boxes[:,None,2:],box[None,:,2:])
            overlap=np.maximum(0,hi-lo).prod(axis=2)
            union=(boxes[:,2:]-boxes[:,:2]).prod(axis=1)[:,None]+(box[:,2:]-box[:,:2]).prod(axis=1)-overlap
            families=np.select((np.isin(labels,[2,11,12]),np.isin(labels,[1,9,10,15])),(-1,-2),labels)
            limit=np.where(labels[:,None]==labels,.42,np.where(families[:,None]==families,.69,1.))
            base_to_parking=(~parked[:,None])&parked[None,:]
            limit=np.where(base_to_parking,np.where(strong[:,None]&(families[:,None]==families),.27,1.),limit)
            suppress=overlap>limit*np.maximum(1e-9,union)
            blocked=np.zeros(len(labels),dtype=bool)
            for i in range(len(labels)):
                if blocked[i]:continue
                blocked|=suppress[i]
                row=[cam,int(labels[i]),round(float(score[i]),3),*boxes[i].tolist(),
                     *np.round(uv[i] if fragment[i] else uv[i].clip(0,1),5).tolist(),
                     round(float(distance[i]),3),round(float(g[i,7]),3),round(float(g[i,8]),3)]
                if g.shape[1]>=12:
                    row.extend((round(float(g[i,10]),3),round(float(g[i,11]),3)))
                if parked[i]:
                    # A roof and side can resolve the axis without a reliable nose.
                    row[10]=row[11]=0.0
                    row.append(True)
                rows.append(row)
        return rows

    def refine_birds(self,rows,tiles):
        """Confirm bird proposals from RGB and refine only their slant ranges."""
        selected=[row for row in rows if row[1]==3]
        if not selected:
            return rows
        cfg=self.report["bird_appearance"]
        category=self.report["labels"].index(3)
        minimum=self.report.get("tracking_thresholds",self.report["thresholds"])[category]
        birth=self.report["thresholds"][category]
        birth_logit=math.log(birth/(1-birth))
        size=self.report["side"]
        images={cam:Image.fromarray(tiles[cam]) for cam in {row[0] for row in selected}}
        patches,features=[],[]
        for camera,_,score,left,top,right,bottom,u,v,depth,*_ in selected:
            width,height=(right-left)*size,(bottom-top)*size
            x,y=(left+right)*size/2,(top+bottom)*size/2
            radius=max(2.,.70*max(width,height))
            limits=(round(x-radius),round(y-radius),round(x+radius),round(y+radius))
            patch=images[camera].crop(limits).resize((24,24),Image.Resampling.BILINEAR)
            patches.append(np.asarray(patch,dtype=np.uint8))
            q=max(.001,min(.999,score))
            features.append((math.log(q/(1-q)),math.log(max(.2,depth)),math.log(max(1.,width)),
                             math.log(max(1.,height)),u,v))
        rgb=np.stack(patches).transpose(0,3,1,2).astype(np.float32)/127.5-1
        measured=np.asarray(features,dtype=np.float32)
        normalized=(measured-np.asarray(cfg["mean"],np.float32))/np.asarray(cfg["std"],np.float32)
        predictions=self.bird_engine.run(None,{"rgb":rgb,"features":normalized})[0]
        for index,(row,(appearance,depth)) in enumerate(zip(selected,predictions)):
            if not math.isfinite(appearance) or not math.isfinite(depth):
                continue
            score=(1-cfg["mix"])*(measured[index,0]-birth_logit)+cfg["mix"]*appearance
            logit=max(-12,min(12,score-cfg["threshold"]+birth_logit))
            row[2]=round(1/(1+math.exp(-logit)),3)
            residual=max(-cfg["range_residual_limit"],min(cfg["range_residual_limit"],float(depth)))
            row[9]=round(max(.2,min(70,row[9]*math.exp(cfg["range_gain"]*residual))),3)
        return [row for row in rows if row[1]!=3 or row[2]>=minimum]

    def refine_bus_directions(self, rows, tiles):
        """Resolve the signed front of an existing bus from its own RGB crop."""
        matches = []
        size = self.report["side"]
        settings = self.report["bus_direction"]
        for row in rows:
            if row[1] != 12 or len(row) < 14 or row[2] < settings["minimum_detection"]:
                continue
            camera = row[0]
            left, top, right, bottom = row[3:7]
            width, height = right-left, bottom-top
            if min(width, height)*size < 8:
                continue
            x0 = max(0, round((left-.06*width)*size))
            y0 = max(0, round((top-.06*height)*size))
            x1 = min(size, round((right+.06*width)*size))
            y1 = min(size, round((bottom+.06*height)*size))
            # The training tensor uses BGR order and the calibrated lens-relative region.
            crop = area_rgb(tiles[camera, y0:y1, x0:x1, ::-1], 40)
            region = (left+right-1, top+bottom-1, width, height, camera==1, camera==0)
            matches.append((row, crop, region))
        if not matches:
            return
        images = np.stack([crop for _,crop,_ in matches]).transpose(0,3,1,2).astype(np.float32)/255
        regions = np.asarray([region for _,_,region in matches], dtype=np.float32)
        directions = self.bus_direction_engine.run(None, {"rgb":images,"region":regions})[0]
        for (row,_,_), (sine, cosine) in zip(matches,directions):
            strength = math.hypot(sine, cosine)
            if not math.isfinite(strength) or strength < settings["minimum_direction"]:
                continue
            angle = math.atan2(sine, cosine)
            axis = .5*math.atan2(row[12], row[13])
            if math.hypot(row[12], row[13]) > .30 and abs(math.remainder(angle-axis, math.pi)) > math.pi/5:
                continue
            # Keep the existing location and unsigned axis; this model only identifies the front.
            row[10:12] = [round(float(sine),3), round(float(cosine),3)]

    def refine_parking(self,rows,tiles):
        from intelligence.training.drone_urban.rider_regions import rider_region

        cfg=self.report["parking_appearance"]
        selected=[i for i,row in enumerate(rows) if len(row)>14 and row[14] and
                  cfg["minimum_score"]<=row[2]<cfg["direct_score"]]
        accepted=set()
        if selected:
            images={cam:Image.fromarray(tiles[cam]) for cam in {rows[i][0] for i in selected}}
            regions=np.stack([rider_region(images[rows[i][0]],rows[i][3:7]) for i in selected])
            logits=self.parking_engine.run(None,{"rgb":regions})[0]
            scores=np.array([rows[i][2] for i in selected])
            combined=logits[:,1]-logits[:,0]+cfg["proposal_weight"]*np.log(scores/self.report["parked_proposals"]["threshold"])
            accepted={i for i,score in zip(selected,combined) if score>=cfg["combined_logit"]}
        return [row for i,row in enumerate(rows)
                if len(row)<=14 or not row[14] or row[2]>=cfg["direct_score"] or i in accepted]

    def refine_riders(self,rows,tiles):
        from intelligence.training.drone_urban.rider_regions import LABELS,rider_region

        side=self.report["side"]
        probabilities=self.report["rider_appearance"]["thresholds"]
        selected=[row for row in rows if row[1] in LABELS and row[2]>=.24 and
                  min(row[5]-row[3],row[6]-row[4])*side>=4.2 and
                  (row[5]-row[3])*(row[6]-row[4])*side**2>=38]
        if not selected:
            return
        images={cam:Image.fromarray(tiles[cam]) for cam in {row[0] for row in selected}}
        regions=np.stack([rider_region(images[row[0]],row[3:7]) for row in selected])
        logits=self.rider_engine.run(None,{"rgb":regions})[0]
        weights=np.exp(logits-logits.max(axis=1,keepdims=True))
        weights/=weights.sum(axis=1,keepdims=True)
        for row,probability in zip(selected,weights):
            winner=int(probability.argmax())
            confidence=float(probability[winner])
            if confidence<probabilities[winner] or LABELS[winner]==row[1]:
                continue
            if confidence-np.partition(probability,-2)[-2]<.19:
                continue
            # Appearance refines the kind of an existing detection. Its score
            # is still limited by the detector's evidence that a body is there.
            row[1]=LABELS[winner]
            row[2]=round(min(.94,max(.92*row[2],.74*np.sqrt(row[2]*confidence))),3)


def optical_run(engine, feeds):
    # The Windows provider shares a device queue across camera sessions.
    # Keep GPU dispatch exclusive while independent image processing overlaps.
    if hasattr(engine,"get_providers") and "DmlExecutionProvider" in engine.get_providers():
        with _dml_dispatch:
            return engine.run(None,feeds)
    return engine.run(None,feeds)


def camera_rgb(data,expected_size=None,*,alternate_size=None):
    if isinstance(data, Image.Image):
        if expected_size and data.size not in (expected_size,alternate_size):
            raise ValueError("Unexpected optical atlas size")
        return data
    with Image.open(io.BytesIO(data)) as source:
        if source.format!="JPEG" or source.width!=source.height or source.width%2 or (expected_size and source.size not in (expected_size,alternate_size)):
            raise ValueError("Unexpected four-lens JPEG")
        return source.convert("RGB")


def optical_session(model, *, camera_batch=False, gpu=True):
    import onnxruntime as ort
    options=ort.SessionOptions()
    options.intra_op_num_threads=3
    options.inter_op_num_threads=1
    # Several small appearance heads share the machine with flight and WebGL.
    # Let their unused CPU workers sleep between exposures.
    options.add_session_config_entry("session.intra_op.allow_spinning","0")
    if gpu and "DmlExecutionProvider" in ort.get_available_providers():
        options.enable_mem_pattern=False
        options.execution_mode=ort.ExecutionMode.ORT_SEQUENTIAL
        if camera_batch:
            options.add_free_dimension_override_by_name("camera",4)
        try:
            return ort.InferenceSession(model, options, providers=["DmlExecutionProvider","CPUExecutionProvider"])
        except RuntimeError as exc:
            logging.getLogger(__name__).warning("Optical GPU session unavailable, using CPU: %s",exc)
        except (ort.capi.onnxruntime_pybind11_state.Fail,ort.capi.onnxruntime_pybind11_state.RuntimeException,
                ort.capi.onnxruntime_pybind11_state.EPFail) as exc:
            logging.getLogger(__name__).warning("Optical GPU provider unavailable, using CPU: %s",exc)
    return ort.InferenceSession(model,options,providers=["CPUExecutionProvider"])


class CameraInstances:
    def __init__(self,path,*,batch=True):
        self.path=path
        data=path.read_bytes()
        if hashlib.sha256(data).hexdigest()!=MODEL_SHA256:raise ValueError("Individual detector checksum mismatch")
        self.engine=optical_session(data)
        self.batched=None
        if batch and "DmlExecutionProvider" in self.engine.get_providers():
            try:
                candidate=optical_session(batched_lens_detector(data,4))
                if "DmlExecutionProvider" in candidate.get_providers():self.batched=candidate
            except Exception as exc:
                logging.getLogger(__name__).warning("Four-lens batching unavailable: %s",exc)
        grids=[];strides=[]
        for stride in (8,16,32):
            yy,xx=np.mgrid[:SIDE//stride,:SIDE//stride]
            grids.append(np.stack((xx,yy),axis=-1).reshape(-1,2))
            strides.extend([stride]*xx.size)
        self.grid=np.concatenate(grids).astype(np.float32)
        self.stride=np.asarray(strides,np.float32)[:,None]

    def predict_lens(self,image):
        tile=image.resize((SIDE,SIDE),Image.Resampling.BILINEAR)
        # Official model input is unnormalised BGR, CHW. Every fisheye is square.
        rgb=np.asarray(tile)
        feeds={"images":np.ascontiguousarray(rgb[:,:,::-1].transpose(2,0,1)[None],dtype=np.float32)}
        try:
            output=optical_run(self.engine,feeds)[0][0]
        except Exception:
            if "DmlExecutionProvider" not in self.engine.get_providers():raise
            self.engine=optical_session(str(self.path),gpu=False)
            output=self.engine.run(None,feeds)[0][0]
        return output

    def corners(self,output,i):
        center=(output[i,:2]+self.grid[i])*self.stride[i]
        half=np.exp(np.clip(output[i,2:4],-10,10))*self.stride[i]/2
        return np.rint(np.clip(np.concatenate((center-half,center+half)),0,SIDE)).astype(int).tolist()

    def proposal_corners(self, output, anchor_ids=None):
        # The weakest calibrated proposal requires 0.012 objectness. Decode
        # only those anchors once, including overlapping native and rotated boxes.
        indices=np.flatnonzero(output[:,4]>=.012)
        rows=output[indices,:4]
        anchors=indices if anchor_ids is None else anchor_ids[indices]
        stride=self.stride[anchors]
        centre=(rows[:,:2]+self.grid[anchors])*stride
        half=np.exp(np.clip(rows[:,2:4],-10,10))*stride/2
        values=np.rint(np.clip(np.column_stack((centre-half,centre+half)),0,SIDE)).astype(int)
        lookup=dict(zip(indices,values.tolist()))
        return lambda _,index:lookup[index]

    def boxes(self,image,cam,limit=16):
        return self.decode(self.predict_lens(image),cam,limit)

    def parking_boxes(self,image,cam):
        output=self.predict_lens(image)
        scores=output[:,4]*output[:,7]
        selected=np.flatnonzero(scores>=.40)
        boxes=[]
        for i in selected[np.argsort(-scores[selected])]:
            if output[i,5:].argmax()!=2:
                continue
            box=[v/SIDE for v in self.corners(output,i)]
            left,top,right,bottom=box
            if min(left,top,1-right,1-bottom)<.009 or min(right-left,bottom-top)<.012:
                continue
            if any(box_iou(box,row[3:7])>.50 for row in boxes):
                continue
            boxes.append([cam,2,round(float(scores[i]),3),*box,(left+right)/2,(top+bottom)/2,
                          0,0,0,0,0,True])
            if len(boxes)>=16:
                break
        return boxes

    def decode(self,output,cam,limit=16,corners=None):
        # Each class probability is at most one. Objectness alone rules out
        # most anchors without reading all 80 scores for each of them.
        anchors=np.flatnonzero(output[:,4]>=.27)
        cls=output[anchors,5:].argmax(axis=1)
        scores=output[anchors,4]*output[anchors,5+cls]
        selected=np.flatnonzero(np.isin(cls,list(CATEGORIES))&(scores>=.27))
        selected=selected[np.argsort(-scores[selected])]
        boxes=[]
        bounds=corners or self.corners
        for i in selected:
            label,threshold=CATEGORIES[int(cls[i])]
            if scores[i]<threshold:continue
            x,y,r,b=bounds(output,anchors[i])
            if r-x<3 or b-y<3:continue
            for _,other,_,u,v,s,t in boxes:
                overlap=max(0,min(r,s)-max(x,u))*max(0,min(b,t)-max(y,v))
                if other==label and overlap>.5*((r-x)*(b-y)+(s-u)*(t-v)-overlap):break
            else:
                boxes.append([cam,label,round(float(scores[i])*255),x,y,r,b])
                if len(boxes)==limit:break
        return boxes

    def detect(self,data):
        return self.detect_with_proposals(data,None)[0]

    def detect_with_proposals(self,data,bus_model,person_model=None,*,axial_tiles=()):
        atlas=camera_rgb(data)
        size=atlas.width//2;out=[];proposals=[]
        tiles=[atlas.crop((x*size,y*size,(x+1)*size,(y+1)*size)) for y in (0,1) for x in (0,1)]
        cameras=list(range(4))
        if len(axial_tiles)==4:
            # Slots 2/3 in the metric image are virtual projections. Run YOLOX once
            # on each real lens, retaining its own coordinate system for localization.
            tiles[2:4]=axial_tiles[2:]
            cameras[2:4]=[6,7]
        if axial_tiles:
            if len(axial_tiles) not in (2,4):raise ValueError("Expected paired horizontal cameras")
            tiles.extend(axial_tiles[:2])
            cameras.extend([4,5])
        session=getattr(self,"batched",None)
        if axial_tiles:
            if session is not None and not hasattr(self,"six_batched"):
                self.six_batched=None
                try:
                    candidate=optical_session(batched_lens_detector(self.path.read_bytes(),6))
                    if "DmlExecutionProvider" in candidate.get_providers():self.six_batched=candidate
                except Exception:
                    logging.getLogger(__name__).warning("Six-camera batching unavailable",exc_info=True)
            session=getattr(self,"six_batched",None)
        batched=None
        if session is not None:
            pixels=np.stack([np.asarray(tile.resize((SIDE,SIDE),Image.Resampling.BILINEAR)) for tile in tiles])
            try:
                batched=optical_run(session,{"tiles":pixels})
            except Exception:
                logging.getLogger(__name__).warning("Camera batch failed, retrying each lens",exc_info=True)
                if axial_tiles:self.six_batched=None
                else:self.batched=None
        for index,(cam,tile) in enumerate(zip(cameras,tiles)):
            if batched is not None and batched[0][index,-1,4]<.012:
                ids=batched[1][index]
                order=np.argsort(ids)
                output=batched[0][index,order]
                corners=self.proposal_corners(output,ids[order])
            else:
                output=self.predict_lens(tile)
                corners=self.proposal_corners(output)
            accepted=self.decode(output,cam,limit=32 if cam>=4 else 16,corners=corners)
            if cam==4 and (calibration:=front_model()) is not None:
                regions=[(box,x) for box,x,_ in front_regions(tile,output,corners)]
                accepted.extend(front_supplements(regions,accepted,calibration))
                accepted.extend(confirm_front_cars(tile,regions,accepted,self.boxes))
                accepted.sort(key=lambda row:-row[2])
                accepted=accepted[:32]
            out.extend(accepted)
            if cam>=4:continue
            if bus_model:
                proposals.extend(recover_buses(tile,cam,output,corners,accepted,bus_model))
            if person_model:
                regions=pedestrian_views(self,tile,cam,output,accepted,person_model.get("rotate_down",False),corners)
                proposals.extend(score_regions(regions,cam,1,person_model))
        return out,proposals


def attach_bus_proposals(street,proposals,model_run):
    if not street or not model_run:
        return street
    vehicles=[r for r in street["rows"] if r[1] in (2,11,12)]
    distinct=[p for p in proposals if p[1]==12 and not any(p[0]==r[0] and box_iou(p[3:7],r[3:7])>.35 for r in vehicles)]
    return {**street,"bus_proposal_model":model_run,"bus_proposals":distinct}


class StreetInstances:
    """Apply the same four-lens RGB centre head used when scoring the receiver."""

    def __init__(self, path, report, labels):
        data=path.read_bytes()
        if hashlib.sha256(data).hexdigest()!=report["sha256"]:
            raise ValueError("Street centre model checksum mismatch")
        self.path=path
        self.engine=optical_session(data)
        self.side=report["side"]
        self.channels=report["labels"]
        self.classes=report["classes"]
        self.rig=report["calibration"]
        self.calibration={}
        if report.get("geometry_sha256"):
            raw=path.with_name("street_geometry.json").read_bytes()
            if hashlib.sha256(raw).hexdigest()!=report["geometry_sha256"]:
                raise ValueError("Street range calibration checksum mismatch")
            self.calibration=json.loads(raw)["classes"]
        enabled=set(labels)
        self.thresholds=[(.09 if str(label) in self.calibration else self.classes[str(label)]["threshold"])
                         if label in enabled else 2 for label in self.channels]

    def proposals(self, data, thresholds=None, cameras=None):
        atlas=np.asarray(camera_rgb(data))
        # Resize each lens independently so that samples on the atlas seams cannot bleed.
        lens=atlas.shape[0]//2
        selected=range(4) if cameras is None else sorted(cameras)
        tiles=[None]*4
        rgb=np.zeros((4,3,self.side,self.side),np.float32)
        for cam in selected:
            y,x=divmod(cam,2)
            tile=area_rgb(atlas[y*lens:(y+1)*lens,x*lens:(x+1)*lens],self.side)
            tiles[cam]=tile
            np.divide(tile.transpose(2,0,1),np.float32(255),out=rgb[cam])
        try:
            peaks,geometry=optical_run(self.engine,{"rgb":rgb})
        except Exception:
            if "DmlExecutionProvider" not in self.engine.get_providers():
                raise
            self.engine=optical_session(str(self.path),gpu=False)
            peaks,geometry=self.engine.run(None,{"rgb":rgb})
        # Preserve the proposal population used to calibrate the model, independent
        # of which validated categories the receiver currently displays.
        cuts=[.09]*len(self.channels) if thresholds is None else thresholds
        candidates=[[] for _ in range(4)]
        for cam in selected:
            candidates[cam]=centre_candidates(peaks[cam],geometry[cam],cuts,limit=32)
        return tiles,candidates

    @staticmethod
    def optical_tiles(packed):
        if packed is None:
            return [None]*4
        if packed.startswith(b"\x89PNG"):
            with Image.open(io.BytesIO(packed)) as image:
                atlas=np.asarray(image.convert("RGB"))
            side=atlas.shape[1]//2
        else:
            side=math.isqrt(len(packed)//32)
            if side<1 or len(packed)!=32*side*side:
                raise ValueError("Unexpected camera range atlas")
            atlas=np.frombuffer(packed,np.uint8).reshape(4*side,2*side,4)
        return [atlas[(c//2)*side:(c//2+1)*side,(c%2)*side:(c%2+1)*side,:3] for c in range(4)]

    def detect(self, data, attitude=None, packed=None, *, cameras=None):
        tiles,proposals=self.proposals(data) if cameras is None else self.proposals(data,cameras=cameras)
        optical=self.optical_tiles(packed) if any(f.get("optical") for f in self.calibration.values()) else [None]*4
        rows=[]
        for cam,observations in enumerate(proposals):
            local=[]
            for obs in observations:
                if obs["score"]<self.thresholds[obs["channel"]]:
                    continue
                label=self.channels[obs["channel"]]
                fit=self.calibration.get(str(label))
                if fit:
                    obs=apply_calibration(obs,cam,self.rig,attitude,tiles[cam],fit,optical[cam],label)
                    if obs is None:
                        continue
                corners=np.rint(obs["box"]*640).astype(int).tolist()
                uv=np.rint(np.clip(obs["uv"],0,1)*640).astype(int).tolist()
                error=obs.get("error",self.classes[str(label)]["range_p90_m"])
                supported=(error is not None and .6<=obs["range"]<=26 and
                           np.linalg.norm(obs["uv"]-.5)<.5 and obs["support"]>=.55)
                metric=[min(65535,round(100*obs[k])) for k in ("range","height","breadth")] if supported else [0,0,0]
                local.append([cam,label,round(obs["score"]*255),*corners,*uv,*metric,
                             max(1,round(100*error)) if supported else 0,round(255*obs["support"])])
            rows.extend(distinct_ranges(local)[:16])
        return rows
