"""Load completed urban RGB models on demand and expose local experiment results."""

import hashlib
import io
import json
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from datetime import datetime
import subprocess

import numpy as np
from PIL import Image
from intelligence.training.drone_urban.vehicle_facing_output import vehicle_facings
from intelligence.training.drone_urban.terrain_stereo import MODEL_NAME as TERRAIN_WEIGHTS, TerrainStereo
from .camera_instances import (
    CameraInstances, MODEL_NAME, MODEL_SHA256, SIDE as DETECTOR_SIDE, StreetInstances,
    WideTrafficDetector, attach_bus_proposals, camera_rgb, optical_run, optical_session,
)
from .fisheye_pedestrians import perspective_people
from .camera_dog_windows import zoom_dogs
from .wide_camera_process import WideCameraProcess

PALETTE = [0, 0, 0, 236, 107, 155, 244, 164, 50, 77, 172, 250, 87, 202, 115]


class UrbanPerception:
    def __init__(self, workspace):
        self.workspace = Path(workspace)
        self.registry = self.workspace / "models/drone_urban"
        self.terrain_stereo = TerrainStereo(self.registry / "pretrained" / TERRAIN_WEIGHTS, optical_session, optical_run)
        self.lock = threading.Lock()
        self.instance_lock = threading.Lock()
        self.mask_lock = threading.Lock()
        self.select_wide_model(Path(__file__).resolve().parents[4]/"models/detection_models")
        self.wide_detector = WideCameraProcess(self.wide_folder, self.registry / "pretrained" / MODEL_NAME)
        self.run_id = self.engine = None
        self.instance_detector = None
        self.proposal_models = {}
        self.failed_detector_file = None
        self.street_key = self.street_engine = None
        self.facing_key = self.facing_engine = None
        self.campus_run = self.campus_engine = None
        self.campus_cpu_run = self.campus_cpu_engine = None

    def select_wide_model(self, detection_models):
        """The newest complete six-lens traffic model and, when it is registered and present, its high-altitude variant."""
        candidates = [detection_models / f"wide_traffic_v{version}" for version in range(8, 0, -1)]
        self.wide_folder = next((folder for folder in candidates if all(
            (folder / f"wide_traffic.{ext}").is_file() for ext in ("json", "onnx"))), candidates[-1])
        self.high_altitude_vehicles = None
        registered = None
        if (self.wide_folder / "wide_traffic.json").is_file():
            registered = json.loads((self.wide_folder / "wide_traffic.json").read_bytes()).get("high_altitude_vehicles")
        # The high-altitude graph lies beside the base model, or whole in a folder of its own when it was
        # built on an earlier base. That folder's registry then holds the thresholds its answers are read with.
        high_folder = self.wide_folder / str((registered or {}).get("folder", ""))
        if registered is not None and (high_folder / WideTrafficDetector.HIGH_VEHICLE_MODEL).is_file():
            self.high_altitude_vehicles = registered
            if "folder" in registered:
                own = json.loads((high_folder / "wide_traffic.json").read_bytes())
                self.high_altitude_vehicles = {**registered, "labels": own["labels"], "thresholds": own["thresholds"]}

    def read(self, name):
        try:
            return json.loads((self.registry / name).read_text(encoding="utf-8-sig"))
        except FileNotFoundError:
            return None

    def schedule_training(self, kind, at):
        flags = {"metric": [], "detail": ["-NativeDetail"], "campus": ["-Campus"]}
        if kind not in flags:
            raise ValueError("알 수 없는 학습 종류입니다.")
        when = datetime.fromisoformat(at)
        if when.tzinfo is None or when <= datetime.now().astimezone():
            raise ValueError("미래의 예약 시각을 선택하세요.")
        script = Path(__file__).resolve().parents[2] / "drone_urban_training/schedule.ps1"
        result = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-File",
                str(script),
                "-At",
                when.astimezone().replace(tzinfo=None).isoformat(timespec="seconds"),
                *flags[kind],
            ],
            capture_output=True,
            timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode:
            raise ValueError("예약을 등록할 수 없습니다. 해당 작업이 실행 중인지 확인하세요.")
        return self.read(
            {"metric": "schedule.json", "detail": "detail_schedule.json", "campus":"campus_schedule.json"}[
                kind
            ]
        )

    def directory(self, run_id):
        if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}", run_id or ""):
            raise ValueError("Invalid run")
        return self.workspace / "logs/runs" / run_id

    def evaluation(self, run_id, filename="evaluation.json"):
        try:
            return json.loads((self.directory(run_id) / filename).read_bytes())
        except FileNotFoundError:
            return None

    def detectors(self):
        """The six-lens traffic detectors on disk, newest first: what each was trained on and how it tested, and which
        one this server answers with (select_wide_model). Each version tested on its own held-out photographs, so
        their figures are told beside their test size rather than ranked as one."""
        def number(folder):
            tail = folder.name.rsplit("_v", 1)[-1]
            return int(tail) if tail.isdigit() else -1
        rows = []
        for folder in sorted(self.wide_folder.parent.glob("wide_traffic_v*"), key=number, reverse=True):
            graph, registry = folder / "wide_traffic.onnx", folder / "wide_traffic.json"
            if not graph.is_file() or not registry.is_file():
                continue
            wide = json.loads(registry.read_bytes())
            recipe = wide.get("training_recipe") or {}
            high = wide.get("high_altitude_vehicles")
            rows.append({
                "name": folder.name, "version": number(folder), "active": folder == self.wide_folder,
                "built": datetime.fromtimestamp(graph.stat().st_mtime).astimezone().isoformat(timespec="minutes"),
                "train_images": wide.get("train_images"), "validation_images": wide.get("validation_images"),
                "test_images": wide.get("test_images"), "steps": wide.get("steps"), "split": wide.get("split"),
                "continued_from": recipe.get("continued_from"), "reason": recipe.get("reason"),
                "test": {label: {key: row[key] for key in ("precision", "recall", "average_precision", "truth", "by_range_m")
                                 if key in row} for label, row in (wide.get("test") or {}).items()},
                "heading_test": wide.get("heading_test"),
                # Which graph answers from `minimum_height_m` up: this version's own, or one built on an earlier base.
                "high_altitude": {"minimum_height_m": high.get("minimum_height_m"), "graph": high.get("base") or folder.name,
                                  "heights_m": high.get("heights_m")}
                if high else None,
            })
        return {"active": self.wide_folder.name, "detectors": rows}

    def describe(self):
        status = self.read("status.json")
        active = self.read("active.json")
        report = None
        campus = self.read("campus_active.json")
        if campus:
            campus={**campus,"street_detector_lens_px":DETECTOR_SIDE,"street_axial_cameras":True}
            # Whether the campus surface model's graph is here: without it the receiver offers no surface views.
            campus["surface"]=(self.directory(campus["run_id"])/"model.onnx").is_file()
            if (self.wide_folder/"wide_traffic.json").is_file() and (self.wide_folder/"wide_traffic.onnx").is_file():
                wide=json.loads((self.wide_folder/"wide_traffic.json").read_bytes())
                campus["wide_traffic"]={key:wide[key] for key in ("side","version","sha256","labels","thresholds")}
                if "tracking" in wide:
                    # What the map's tracker was measured to expect of this detector's answers.
                    campus["wide_traffic"]["tracking"] = wide["tracking"]
                campus["wide_traffic"]["rgba"] = wide["side"] == 448
                campus["wide_traffic"]["rgb_tiles"] = wide["side"] == 448
                if self.high_altitude_vehicles and wide.get("high_altitude_vehicles"):
                    campus["wide_traffic"]["high_altitude_vehicles"] = {
                        key: self.high_altitude_vehicles[key] for key in ("minimum_height_m", "sha256", "labels", "thresholds")
                        if key in self.high_altitude_vehicles}
        if campus and (lamp := self.lamp_observation(campus)):
            campus={**campus,"lamp_observation":lamp}
        if campus and (road := self.road_user_observation(campus)):
            campus={**campus,"road_user_observation":road}
        if campus and (street := self.read("campus_street_instances.json")) and street.get("source_sha256")==campus["sha256"]:
            campus={**campus,"street_instances":{"version":1,"run_id":street["run_id"],"labels":street["labels"],
                                                "range_calibrated":bool(street.get("geometry_sha256"))}}
        optical_check = self.read("campus_optics.json")
        checked = None
        if campus and optical_check and optical_check.get("model_run") == campus["run_id"]:
            checked = self.evaluation(optical_check["run_id"])
        field = self.campus_field_evaluation(campus)
        if active:
            report = self.evaluation(active["run_id"])
            if report is not None:
                spatial = self.evaluation(active["run_id"], "spatial_evaluation.json")
                if spatial and spatial.get("sha256") == active["sha256"]:
                    report["spatial"] = spatial
        return {
            "status": status,
            "schedule": self.read("schedule.json"),
            "active": active,
            "evaluation": report,
            "detail": self.aux_active("detail"),
            "detail_status": self.read("detail_status.json"),
            "detail_schedule": self.read("detail_schedule.json"),
            "detail_evaluation": self.aux_report("detail"),
            "campus": campus,
            "campus_status": self.read("campus_status.json"),
            "campus_evaluation": self.evaluation(campus["run_id"]) if campus else None,
            "campus_schedule": self.read("campus_schedule.json"),
            "campus_optical_evaluation": checked,
            "campus_field_evaluation": field,
            "campus_ground_contact_evaluation": self.campus_ground_contact_evaluation(campus),
        }

    def lamp_observation(self,campus,candidate=None):
        return self._observation_model(campus,candidate,"campus_lamps.json","lamp_model.json")

    def road_user_observation(self,campus,candidate=None):
        model=self._observation_model(campus,candidate,"campus_road_users.json","road_user_model.json")
        return model if model and model.get("detector")==MODEL_SHA256 else None

    def _observation_model(self,campus,candidate,registry_name,filename):
        try:
            pointer={"run_id":candidate} if candidate else self.read(registry_name)
            if not pointer:
                return None
            folder=self.directory(pointer["run_id"])
            report=json.loads((folder/"evaluation.json").read_bytes())
            manifest=json.loads((folder/"manifest.json").read_bytes())
            if (manifest["status"]!="completed" or report["source_sha256"]!=campus["sha256"]
                    or not candidate and (not report["candidate_passed"] or report["sha256"]!=pointer["sha256"])):
                return None
            raw=(folder/filename).read_bytes()
            if hashlib.sha256(raw).hexdigest()==report["sha256"]:
                return {**json.loads(raw),"run_id":pointer["run_id"]}
        except (OSError,ValueError,KeyError,TypeError):
            return None
        return None

    def campus_ground_contact_evaluation(self, campus):
        contact = (campus or {}).get("ground_contact")
        if not contact or contact.get("source_sha256") != campus.get("sha256"):
            return None
        directory = self.directory(contact["run_id"])
        try:
            manifest = json.loads((directory / "manifest.json").read_bytes())
            report = json.loads((directory / "evaluation.json").read_bytes())
        except FileNotFoundError:
            return None
        if (manifest["status"] == "completed" and report.get("parent") == campus["run_id"]
                and report.get("parent_sha256") == campus["sha256"]):
            return report
        return None

    def campus_field_evaluation(self, campus):
        field = self.read("campus_field.json")
        if not campus or not field or field.get("model_run") != campus["run_id"]:
            return None
        directory = self.directory(field["run_id"])
        try:
            manifest = json.loads((directory / "manifest.json").read_bytes())
            if manifest["status"] != "completed":
                return None
            result = json.loads((directory / "evaluation.json").read_bytes())
        except FileNotFoundError:
            return None
        if (result.get("run_id"), result.get("model_run"), result.get("sha256")) == (
            field["run_id"], campus["run_id"], campus["sha256"]
        ) and (directory / "comparison.jpg").is_file():
            return result
        return None

    def aux_active(self, name):
        value = self.read(name + "_active.json")
        return value if value and value.get("truth_revision") == 2 else None

    def aux_report(self, name):
        active = self.aux_active(name)
        if active:
            return self.evaluation(active["run_id"])

    def aux_model(self, name, run_id):
        active = self.aux_active(name)
        if not active or active["run_id"] != run_id:
            raise FileNotFoundError
        model = (self.directory(run_id) / (name + "_model.json")).read_bytes()
        if hashlib.sha256(model).hexdigest() != active["sha256"]:
            raise RuntimeError("Model checksum mismatch")
        return model

    def inference_engine(self, active, *, campus_batch=False, use_gpu=True):
        model = (self.directory(active["run_id"]) / "model.onnx").read_bytes()
        if hashlib.sha256(model).hexdigest() != active["sha256"]:
            raise RuntimeError("Checkpoint checksum mismatch")
        return optical_session(model,camera_batch=campus_batch,gpu=campus_batch and use_gpu)

    def individual_detector(self):
        if self.instance_detector is None:
            path=self.registry/"pretrained"/MODEL_NAME
            try:
                stat=path.stat()
            except FileNotFoundError:
                return None
            stamp=(stat.st_mtime_ns,stat.st_size)
            if self.failed_detector_file==stamp:
                return None
            try:
                self.instance_detector=CameraInstances(path)
            except (OSError,ValueError,RuntimeError) as exc:
                self.failed_detector_file=stamp
                logging.getLogger(__name__).warning("Individual RGB detector unavailable: %s",exc)
                return None
            self.failed_detector_file=None
        return self.instance_detector

    def instance_boxes(self,data):
        with self.instance_lock:
            detector=self.individual_detector()
            return detector.detect(data) if detector else None

    def proposal_model(self,subject,source_run,candidate):
        filename=subject+"_proposals.json"
        registry_name="campus_"+filename
        pointer={"run_id":candidate} if candidate else self.read(registry_name)
        if pointer:
            campus=self.read("campus_active.json")
            if campus and campus["run_id"]==source_run:
                key=(pointer.get("run_id"),pointer.get("sha256"),campus["sha256"])
                with self.lock:
                    cached=self.proposal_models.get(subject)
                    if cached and cached[0]==key:return cached[1]
                    loaded=self._observation_model(campus,candidate,registry_name,filename)
                    if loaded and loaded.get("detector")==MODEL_SHA256:
                        self.proposal_models[subject]=(key,loaded)
                        return loaded
        if candidate:raise ValueError("Incompatible "+subject+" proposal candidate")
        return None

    def receiver_boxes(self,data,attitude,packed,source_run,street_candidate=None,labels=None,bus_candidate=None,without_bus=False,
                       person_candidate=None,without_person=False):
        data=camera_rgb(data)
        observations=self.native_observations(data,source_run,bus_candidate,without_bus,person_candidate,without_person)
        return self.locate_observations(data,attitude,packed,source_run,observations,street_candidate,labels)

    def native_observations(self,data,source_run,bus_candidate=None,without_bus=False,person_candidate=None,without_person=False,axial_tiles=()):
        bus_model=None if without_bus else self.proposal_model("bus",source_run,bus_candidate)
        person_model=None if without_person else self.proposal_model("person",source_run,person_candidate)
        extra=[]
        if bus_model or person_model or axial_tiles:
            with self.instance_lock:
                detector=self.individual_detector()
                options={"axial_tiles":axial_tiles} if axial_tiles else {}
                boxes,extra=detector.detect_with_proposals(data,bus_model,person_model,**options) if detector else (None,[])
        else:
            boxes=self.instance_boxes(data)
        return boxes,extra,bus_model,person_model

    def locate_observations(self,data,attitude,packed,source_run,observations,street_candidate=None,labels=None):
        boxes,extra,bus_model,person_model=observations
        kwargs={"candidate":street_candidate,"labels":labels} if street_candidate or labels else {}
        street=self.street_observations(data,attitude=attitude,packed=packed,source_run=source_run,legacy_rows=boxes,**kwargs)
        if street and person_model:
            street={**street,"person_proposal_model":person_model["run_id"],"person_proposals":[r for r in extra if r[1]==1]}
        return boxes,attach_bus_proposals(street,extra,(bus_model or {}).get("run_id"))

    def street_observations(self,data,candidate=None,labels=None,attitude=None,packed=None,source_run=None,legacy_rows=None,with_facings=True,cameras=None):
        with self.lock:
            pointer={"run_id":candidate,"labels":labels} if candidate else self.read("campus_street_instances.json")
            if not pointer:
                return None
            campus=self.read("campus_active.json")
            if not campus or (source_run is not None and campus.get("run_id")!=source_run):
                return None
            try:
                folder=self.directory(pointer["run_id"])
                weights=folder/"street_centres.onnx"
                stat=weights.stat()
                chosen=tuple(sorted(set(pointer["labels"])))
                geometry=folder/"street_geometry.json"
                geometry_stamp=geometry.stat().st_mtime_ns if geometry.is_file() else None
                key=(folder.name,stat.st_mtime_ns,stat.st_size,geometry_stamp,campus["sha256"],chosen,
                     pointer.get("sha256"),pointer.get("geometry_sha256"))
                if key!=self.street_key:
                    report=json.loads((folder/"evaluation.json").read_bytes())
                    completed=json.loads((folder/"manifest.json").read_bytes())["status"]=="completed"
                    if (not completed or report["version"]!=1 or report["source_sha256"]!=campus["sha256"] or
                            report["calibration"]!=campus["calibration"] or report["side"]!=320 or
                            not chosen or not set(chosen)<=set(report["labels"]) or
                            (not candidate and (pointer["sha256"]!=report["sha256"] or
                                                pointer.get("geometry_sha256")!=report.get("geometry_sha256")))):
                        raise ValueError("Unqualified street centre model")
                    self.street_engine=StreetInstances(weights,report,chosen)
                    self.street_key=key
                kwargs={} if cameras is None else {"cameras":cameras}
                rows=self.street_engine.detect(data,attitude,packed,**kwargs)
                result=dict(version=1,run_id=folder.name,labels=list(chosen),calibrated_labels=[v for v in chosen if str(v) in self.street_engine.calibration],
                            rows=rows)
                if with_facings and not candidate and attitude is not None and (rows or legacy_rows):
                    result.update(self.detection_facings(data,rows,legacy_rows,campus,pointer,attitude))
                return result
            except (ValueError,KeyError,OSError,RuntimeError,TypeError) as exc:
                if candidate:
                    raise ValueError("Cannot evaluate the requested street model") from exc
                logging.getLogger(__name__).warning("Street centre observations unavailable: %s",exc)
                return None

    def detection_facings(self,data,rows,legacy_rows,campus,street,attitude):
        try:
            pointer=self.read("campus_vehicle_facing.json")
            if not pointer or pointer["street_run"]!=street["run_id"] or pointer["source_sha256"]!=campus["sha256"]:
                return {}
            groups=[("facings",rows,pointer["thresholds"])]
            if legacy_rows and pointer.get("legacy_sha256")==MODEL_SHA256:
                groups.append(("legacy_facings",legacy_rows,pointer.get("legacy_thresholds",{})))
            eligible=[(name,boxes,cuts) for name,boxes,cuts in groups if any(str(r[1]) in cuts for r in boxes)]
            if not eligible:return {}
            folder=self.directory(pointer["run_id"])
            weights=folder/"heading.onnx"
            key=(folder.name,pointer["sha256"],weights.stat().st_mtime_ns)
            if key!=self.facing_key:
                raw=weights.read_bytes()
                if hashlib.sha256(raw).hexdigest()!=pointer["sha256"]:
                    raise ValueError("Vehicle facing model checksum mismatch")
                self.facing_engine=optical_session(raw,gpu=False)
                self.facing_key=key
            atlas=np.asarray(camera_rgb(data))
            def infer(patches,features):
                return self.facing_engine.run(None,{"image":patches,"features":features})[0]
            result={}
            for name,boxes,cuts in eligible:
                estimates=vehicle_facings(atlas,boxes,campus["calibration"],attitude,cuts,infer)
                if estimates:result[name]=estimates
            return result
        except (KeyError,ValueError,OSError,RuntimeError,TypeError) as exc:
            logging.getLogger(__name__).warning("Camera facing unavailable: %s",exc)
            return {}

    def wide_traffic(self, data, *, rgba=False, rgb_tiles=False, height_m=None):
        high = self.high_altitude_vehicles
        high_vehicles = height_m is not None and high is not None and height_m >= high["minimum_height_m"]
        return self.wide_detector.detect(data, rgba=rgba, rgb_tiles=rgb_tiles, high_vehicles=high_vehicles)

    def axial_exposure(self, data, native, *, lateral=False):
        """Split a single exposure before inference. Detector coordinates stay local to the named lens."""
        active=self.read("campus_active.json")
        if not active:raise FileNotFoundError("No campus model published")
        side=active["size"]
        widths=(2*side,2*DETECTOR_SIDE) if native else (4*side,6*side)
        with Image.open(io.BytesIO(data)) as source:
            width,height=source.size
            if source.format!="JPEG" or width not in widths or height!=(4 if lateral else 3)*(width//2):
                raise ValueError("Unexpected six-camera atlas dimensions")
            image=source.convert("RGB")
        lens=width//2
        tiles=[image.crop((i%2*lens,width+i//2*lens,(i%2+1)*lens,width+(i//2+1)*lens))
               for i in range(4 if lateral else 2)]
        return image.crop((0,0,width,width)),tiles

    def detailed_campus_frame(self, data, pose, *, rgba=False, survey=None, axial_tiles=()):
        active = self.read("campus_active.json")
        if not active:
            raise FileNotFoundError("No campus model published")
        side = active["size"]
        try:
            source=camera_rgb(data,(4*side,4*side),alternate_size=(6*side,6*side))
        except ValueError as exc:
            raise ValueError("Unexpected detail atlas dimensions") from exc
        native = source.resize((2*side,2*side),Image.Resampling.BILINEAR)
        # Independent sessions see the same immutable photograph. A single helper
        # overlaps the native detector with depth, then the centre head with zooms.
        with ThreadPoolExecutor(max_workers=1) as executor:
            pending=executor.submit(self.campus_mask,native,pose,active,rgba=rgba)
            detector_side=min(source.width,2*DETECTOR_SIDE)
            detector_image=source.resize((detector_side,detector_side),Image.Resampling.BILINEAR)
            options={"axial_tiles":axial_tiles} if axial_tiles else {}
            optical=self.native_observations(detector_image,active["run_id"],**options)
            axial_boxes=[r for r in optical[0] or [] if r[0]>=4]
            if axial_boxes:optical=([r for r in optical[0] if r[0]<4],*optical[1:])
            result,run=pending.result()
            located=executor.submit(self.locate_observations,native,pose,result,run,optical)
            if rgba:
                mask=np.frombuffer(result,np.uint8).reshape(4*side,2*side,4)[:2*side]
            else:
                with Image.open(io.BytesIO(result)) as image:
                    mask=np.asarray(image)[:2*side]
            with self.instance_lock:
                detector=self.individual_detector()
                detail=perspective_people(detector,source,mask,optical[0] or [],active["calibration"],pose,**({"survey":survey} if survey is not None else {})) if detector else None
                if detector and survey is not None:
                    dogs=zoom_dogs(detector,source,active["calibration"],pose)
                    if dogs:detail["dogs"]=dogs
            boxes,street=located.result()
        if axial_boxes:boxes=[*(boxes or []),*axial_boxes]
        return result,run,boxes,street,detail

    def traffic_campus_frame(self, data, pose, *, raw_rgb=False, axial_tiles=()):
        active = self.read("campus_active.json")
        if not active:
            raise FileNotFoundError("No campus model published")
        side = active["size"] * 2
        if raw_rgb:
            if len(data)!=3*side*side:raise ValueError("Unexpected camera RGB array")
            image=Image.frombytes("RGB",(side,side),bytes(data))
        else:
            image=camera_rgb(data,(side,side),alternate_size=(2*DETECTOR_SIDE,2*DETECTOR_SIDE))
        # Both heads use the same exposure at their trained spatial resolution.
        metric_image=image if image.width==side else image.resize((side,side),Image.Resampling.BILINEAR)
        with ThreadPoolExecutor(max_workers=1) as executor:
            options={"axial_tiles":axial_tiles} if axial_tiles else {}
            native = executor.submit(self.native_observations, image, active["run_id"], without_person=True,**options)
            packed, run = self.campus_mask(metric_image, pose, active, rgba=True)
            boxes, extra, bus_model, _ = native.result()
        street = None
        bus_lenses={r[0] for r in [*(boxes or []),*extra] if r[1]==12 and r[0]<4}
        if bus_lenses:
            # The calibrated centre and facing heads distinguish a bus-sized
            # silhouette from a close car or van, on this same exposure.
            street=self.street_observations(metric_image,attitude=pose,packed=packed,source_run=run,legacy_rows=[r for r in boxes or [] if r[0]<4],cameras=bus_lenses)
        if street is None:street={"rows":[],"labels":[],"calibrated_labels":[]}
        return packed, run, boxes, attach_bus_proposals(street, extra, (bus_model or {}).get("run_id"))

    def native_campus_frame(self, data, pose, *, rgba=False, axial_tiles=()):
        active=self.read("campus_active.json")
        if not active:
            raise FileNotFoundError("No campus model published")
        side=active["size"]*2
        image=camera_rgb(data,(side,side),alternate_size=(2*DETECTOR_SIDE,2*DETECTOR_SIDE))
        metric_image=image if image.width==side else image.resize((side,side),Image.Resampling.BILINEAR)
        # Every native view runs the detector, depth and centre heads on this exposure.
        # Rotated pedestrian views and horizon zooms are handled by the detailed pass.
        with ThreadPoolExecutor(max_workers=1) as executor:
            options={"axial_tiles":axial_tiles} if axial_tiles else {}
            native=executor.submit(self.native_observations,image,active["run_id"],without_person=True,**options)
            result,run=self.campus_mask(metric_image,pose,active,rgba=rgba)
            street=self.street_observations(metric_image,attitude=pose,packed=result,source_run=run,with_facings=False)
            boxes,extra,bus_model,_=native.result()
        if street and (boxes or street["rows"]):
            with self.lock:
                street.update(self.detection_facings(metric_image,street["rows"],[r for r in boxes or [] if r[0]<4],active,street,pose))
        return result,run,boxes,attach_bus_proposals(street,extra,(bus_model or {}).get("run_id"))

    def campus_mask(self,data,pose,checkpoint=None,*,rgba=False,use_gpu=True):
        with self.mask_lock:
            active=self.read("campus_active.json") if checkpoint is None else checkpoint
            if not active:raise FileNotFoundError("No campus model published")
            height,pitch,roll=pose
            if not np.all(np.isfinite(pose)) or not (-5<=height<=10000 and abs(pitch)<=90 and abs(roll)<=180):
                raise ValueError("Invalid optical attitude")
            side=active["size"]
            image=camera_rgb(data,(2*side,2*side))
            atlas=np.asarray(image,dtype=np.float32)/255
            run=active["run_id"]
            if use_gpu:
                if self.campus_run!=run:
                    self.campus_engine=self.inference_engine(active,campus_batch=True);self.campus_run=run
                engine=self.campus_engine
            else:
                if self.campus_cpu_run!=run:
                    self.campus_cpu_engine=self.inference_engine(active,campus_batch=True,use_gpu=False);self.campus_cpu_run=run
                engine=self.campus_cpu_engine
            tiles=atlas.reshape(2,side,2,side,3).transpose(0,2,4,1,3).reshape(4,3,side,side)
            inputs = {
                "rgb":np.ascontiguousarray(tiles),"attitude":np.tile(np.asarray(pose,dtype=np.float32),(4,1)),
                "lens":np.arange(4,dtype=np.int64)}
            try:
                labels, mu, sigma, confidence = optical_run(engine, inputs)
            except Exception:
                if not use_gpu or "DmlExecutionProvider" not in engine.get_providers():
                    raise
                logging.getLogger(__name__).warning("Campus GPU inference failed, retrying frame on CPU", exc_info=True)
                if self.campus_cpu_run!=run:
                    self.campus_cpu_engine=self.inference_engine(active,campus_batch=True,use_gpu=False);self.campus_cpu_run=run
                self.campus_engine=self.campus_cpu_engine
                labels, mu, sigma, confidence = self.campus_engine.run(None, inputs)
            factors=np.full(len(active["classes"]),active["intervals"][2],dtype=np.float32)
            factors[[6,7,10]]=active["intervals"][0];factors[5]=active["intervals"][1]
            delta=factors[labels]*sigma
            byte=lambda x:np.rint(np.clip(x,0,1)*255).astype(np.uint8)
            channels = 4 if rgba else 3
            packed = np.empty((4 * side, 2 * side, channels), dtype=np.uint8)
            for lens in range(4):
                row, col = divmod(lens, 2)
                y, x = row * side, col * side
                top = packed[y:y + side, x:x + side]
                bottom = packed[2 * side + y:3 * side + y, x:x + side]
                top[:, :, 0] = labels[lens]
                top[:, :, 1] = byte(mu[lens])
                top[:, :, 2] = byte(confidence[lens])
                bottom[:, :, 0] = byte(mu[lens] - delta[lens])
                bottom[:, :, 1] = byte(mu[lens] + delta[lens])
                bottom[:, :, 2] = 0
            if rgba:
                packed[:, :, 3] = 255
                return packed.tobytes(), run
            out = io.BytesIO()
            Image.fromarray(packed).save(out, format="PNG", compress_level=1)
            return out.getvalue(), run

    def mask(self, data, metric=False):
        with self.lock:
            active = self.read("active.json")
            if not active:
                raise FileNotFoundError("No trained model published")
            if metric and active.get("schema_version", 1) < 2:
                raise FileNotFoundError("Metric model is not ready")
            size = active["size"]
            with Image.open(io.BytesIO(data)) as picture:
                if picture.format != "JPEG" or picture.size != (2 * size, 2 * size):
                    raise ValueError("Unexpected JPEG atlas size")
                rgb = np.asarray(picture.convert("RGB"), dtype=np.float32) / 255.0
            if self.run_id != active["run_id"]:
                self.engine = self.inference_engine(active)
                self.run_id = active["run_id"]
            labels = np.zeros((2 * size, 2 * size), dtype=np.uint8)
            packed = np.empty((2 * size, 2 * size, 3), dtype=np.uint8) if metric else None
            for y in (0, size):
                for x in (0, size):
                    tile = rgb[y : y + size, x : x + size].transpose(2, 0, 1)[None]
                    outputs = self.engine.run(None, {"rgb": np.ascontiguousarray(tile)})
                    logits = outputs[0]
                    labels[y : y + size, x : x + size] = logits[0].argmax(0)
                    if metric:
                        target = packed[y : y + size, x : x + size]
                        target[:, :, 0] = labels[y : y + size, x : x + size]
                        target[:, :, 1] = np.rint(outputs[1][0, 0].clip(0, 1) * 255).astype(np.uint8)
                        confidence = 1 / np.exp(logits[0] - logits[0].max(0)).sum(0)
                        target[:, :, 2] = np.rint(confidence * 255).astype(np.uint8)
            out = io.BytesIO()
            if metric:
                Image.fromarray(packed).save(out, format="PNG", compress_level=1)
            else:
                image = Image.fromarray(labels)
                image.putpalette(PALETTE)
                image.save(out, format="PNG", transparency=0)
            return out.getvalue(), self.run_id
