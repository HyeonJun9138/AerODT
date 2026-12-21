"""Read-only experiment results and bounded RGB inference requests."""

import asyncio
import json
from datetime import datetime
from math import isfinite, isqrt
from time import perf_counter
from typing import Literal

import numpy as np
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect
try:
    import zstandard
except ImportError:
    zstandard = None


OPTICAL_RGBA = "application/vnd.aerodt.optical-rgba.v1"
OPTICAL_PLANES = "application/vnd.aerodt.optical-planes.v1"
TRAFFIC_TILES = "application/vnd.aerodt.traffic-tiles.v1"
CAMERA_RGB = "application/vnd.aerodt.rgb8.v1"
WIDE_RGBA = "application/vnd.aerodt.wide-traffic-rgba.v1"
WIDE_RGB_TILES = "application/vnd.aerodt.wide-traffic-rgb-tiles.v1"
WIDE_PIXELS = 6 * 448 * 448
WIDE_RAW_LAYOUTS = {
    WIDE_RGBA: (WIDE_PIXELS * 4, {"rgba": True}),
    WIDE_RGB_TILES: (WIDE_PIXELS * 3, {"rgb_tiles": True}),
}


def traffic_tiles(result, boxes, proposals):
    """Lossless 16 px tiles around traffic evidence, including its neighbouring ground."""
    top, bottom = np.frombuffer(result, np.uint8).reshape(2, -1, 4)
    side = isqrt(len(top))
    if side * side != len(top) or side % 32:
        raise ValueError("Unexpected traffic atlas size")
    tile = 16
    grid = side // tile
    top = top.reshape(side, side, 4)
    bottom = bottom.reshape(side, side, 4)
    moving = np.zeros(256, bool)
    moving[[1, 2, 3, 9, 11, 12]] = True
    foreground = moving[top[:, :, 0]] & (top[:, :, 2] >= 142)
    seen = foreground.reshape(grid, tile, grid, tile).any(axis=(1, 3))
    lens = side // 2
    for cam, _, _, l, t, r, b, *_ in [*(boxes or []), *(proposals or [])]:
        x = (cam % 2) * lens
        y = (cam // 2) * lens
        seen[(y + int(t * lens / 640)) // tile:(y + max(1, int(b * lens / 640)) - 1) // tile + 1,
             (x + int(l * lens / 640)) // tile:(x + max(1, int(r * lens / 640)) - 1) // tile + 1] = True
    padded = np.pad(seen, 1)
    keep = np.logical_or.reduce([padded[y:y+grid, x:x+grid] for y in range(3) for x in range(3)])
    rows, cols = np.nonzero(keep)
    def gather(atlas):
        return atlas.reshape(grid, tile, grid, tile, 4)[rows, :, cols].transpose(0, 3, 1, 2)
    pixels, bounds = gather(top), gather(bottom)
    planes = np.empty((len(rows), 5, tile, tile), np.uint8)
    planes[:, :3] = pixels[:, :3]
    np.subtract(pixels[:, 1], bounds[:, 0], out=planes[:, 3])
    np.subtract(bounds[:, 1], pixels[:, 1], out=planes[:, 4])
    bitmap = np.packbits(keep, bitorder="little").tobytes()
    return bitmap + planes.tobytes()


def numeric_body(result, planes, compress):
    if planes:
        # Five byte planes: class, depth, confidence, distance to the lower and
        # upper bounds. Alpha and the unused interval colour are constant.
        top,bottom=np.frombuffer(result,np.uint8).reshape(2,-1,4)
        payload=np.empty((5,len(top)),np.uint8)
        payload[:3]=top[:,:3].T
        np.subtract(top[:,1],bottom[:,0],out=payload[3])
        np.subtract(bottom[:,1],top[:,1],out=payload[4])
        result=payload
    if compress:
        return zstandard.ZstdCompressor(level=1).compress(result)
    return result.tobytes() if planes else result


def add_urban_routes(router, lab):
    gate = asyncio.Semaphore(2)
    admitted = asyncio.Semaphore(4)
    surface_slot = asyncio.Semaphore(1)
    # The six-camera pixel stream uses four in-flight exposures. Admission
    # includes the HTTP body upload, so reserve one slot for that overlap.
    wide_slots = asyncio.Semaphore(4)

    @router.post("/urban/wide-traffic")
    async def wide_traffic(request: Request, frame: int, height_m: float | None = None):
        origin=request.headers.get("origin")
        if request.headers.get("sec-fetch-site")=="cross-site" or (origin and origin!=str(request.base_url).rstrip("/")):
            raise HTTPException(403)
        if not 0<=frame<=0xffffffff:
            raise HTTPException(422)
        if height_m is not None and not isfinite(height_m):
            raise HTTPException(422, "Expected a finite camera height in metres")
        media_type=request.headers.get("content-type")
        layout=WIDE_RAW_LAYOUTS.get(media_type)
        if layout is None and media_type!="image/jpeg":
            raise HTTPException(415)
        byte_limit,options=layout or (2*1024*1024,{})
        if wide_slots.locked():
            raise HTTPException(429,"Traffic detector busy")
        async with wide_slots:
            received=perf_counter()
            body=bytearray()
            try:
                async for chunk in request.stream():
                    if len(body)+len(chunk)>byte_limit:
                        raise HTTPException(413)
                    body.extend(chunk)
                if layout is not None and len(body)!=byte_limit:
                    raise HTTPException(422,"Expected six calibrated 448×448 camera tiles")
                ready=perf_counter()
                if height_m is not None:
                    options={**options, "height_m": height_m}
                result=await run_in_threadpool(lab.wide_traffic,body,**options)
                timing=f"input;dur={(ready-received)*1000:.1f}, infer;dur={(perf_counter()-ready)*1000:.1f}"
                return JSONResponse(dict(frame=frame,**result),headers={"Server-Timing":timing})
            except ClientDisconnect:
                return Response(status_code=499)
            except FileNotFoundError:
                raise HTTPException(503,"Wide traffic model unavailable")
            except (RuntimeError, EOFError, BrokenPipeError) as exc:
                raise HTTPException(503,"Wide traffic inference unavailable") from exc
            except (ValueError,OSError) as exc:
                raise HTTPException(422,str(exc))

    @router.post("/urban/terrain-stereo")
    async def terrain_stereo(request: Request):
        if request.headers.get("sec-fetch-site") == "cross-site" or (
            request.headers.get("origin") and request.headers["origin"] != str(request.base_url).rstrip("/")
        ):
            raise HTTPException(403)
        if request.headers.get("content-type") != "application/vnd.aerodt.stereo-atlas.v1":
            raise HTTPException(415)
        if surface_slot.locked():
            raise HTTPException(429, "Surface inference busy")
        async with surface_slot:
            body = bytearray()
            try:
                async for chunk in request.stream():
                    if len(body)+len(chunk)>1277952:
                        raise HTTPException(413)
                    body.extend(chunk)
                meta = json.loads(request.headers.get("x-aerodt-stereo",""))
                return await run_in_threadpool(lab.terrain_stereo.estimate, body, meta)
            except ClientDisconnect:
                raise HTTPException(400, "Incomplete stereo pair")
            except OSError:
                raise HTTPException(503, "HITNet weights unavailable")
            except (ValueError, KeyError, IndexError, TypeError, OverflowError):
                raise HTTPException(422, "Invalid stereo input")

    @router.get("/urban/training")
    def training():
        return lab.describe()

    @router.get("/urban/detectors")
    def detectors():
        return lab.detectors()

    @router.post("/urban/schedule")
    def schedule(request: Request, kind: Literal["metric", "detail", "campus"], at: datetime):
        if not request.client or request.client.host not in {"127.0.0.1", "::1"}:
            raise HTTPException(403)
        if request.headers.get("origin") != str(request.base_url).rstrip("/"):
            raise HTTPException(403)
        try:
            return lab.schedule_training(kind, at.isoformat())
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    @router.get("/urban/detail/{run_id}")
    def detail(run_id: str):
        try:
            model = lab.aux_model("detail", run_id)
        except FileNotFoundError as exc:
            raise HTTPException(404) from exc
        return Response(
            model, media_type="application/json", headers={"Cache-Control": "private, max-age=86400"}
        )

    @router.get("/urban/comparison/{run_id}")
    def comparison(run_id: str, scene: Literal["synthetic", "campus", "campus_field"] = "synthetic"):
        active = lab.read("active.json" if scene == "synthetic" else "campus_active.json")
        if scene == "campus_field":
            active = lab.campus_field_evaluation(active)
        if not active or run_id != active["run_id"]:
            raise HTTPException(404)
        return FileResponse(lab.directory(run_id) / "comparison.jpg", media_type="image/jpeg")

    @router.post("/urban/mask")
    async def mask(request: Request, frame: int, metric: bool = False,scene: Literal["synthetic","campus"]="synthetic",
                   height_m: float|None=None,pitch_deg: float|None=None,roll_deg: float|None=None,instances: bool=False,
                   pedestrian_views: bool=False, native_pass: bool=False, survey: int|None=None, axial: bool=False, lateral: bool=False):
        if request.headers.get("sec-fetch-site") == "cross-site" or (
            request.headers.get("origin") and request.headers["origin"] != str(request.base_url).rstrip("/")
        ):
            raise HTTPException(403)
        requested=request.headers.get("accept")
        sparse = native_pass and requested == TRAFFIC_TILES
        raw_input=sparse and request.headers.get("content-type")==CAMERA_RGB
        if lateral and not axial:raise HTTPException(422,"Lateral views require a six-camera exposure")
        if axial and (raw_input or scene!="campus" or not metric or not instances or not (native_pass or pedestrian_views)):
            raise HTTPException(422,"Axial cameras require a campus RGB instance exposure")
        if frame < 0 or frame > 0xFFFFFFFF or (not raw_input and request.headers.get("content-type")!="image/jpeg"):
            raise HTTPException(400)
        if native_pass and (scene!="campus" or not metric or not instances or pedestrian_views):
            raise HTTPException(422, "Native pass requires a metric campus instance exposure")
        if admitted.locked():
            raise HTTPException(429, "Inference busy")
        rgba = scene == "campus" and (sparse or requested in (OPTICAL_RGBA,OPTICAL_PLANES))
        planes=rgba and requested==OPTICAL_PLANES
        response_headers = {"Vary":"Accept"}
        started=perf_counter()
        async with admitted, gate:
            body = bytearray()
            try:
                async for chunk in request.stream():
                    if len(body) + len(chunk) > 2 * 1024 * 1024:
                        raise HTTPException(413)
                    body.extend(chunk)
            except ClientDisconnect:
                return Response(status_code=499)
            try:
                received=perf_counter()
                if scene=="campus":
                    if not metric or None in (height_m,pitch_deg,roll_deg):raise ValueError("Missing optical attitude")
                    attitude=(height_m,pitch_deg,roll_deg)
                    options={}
                    if axial:
                        if lateral:body,tiles=await run_in_threadpool(lab.axial_exposure,body,native_pass,lateral=True)
                        else:body,tiles=await run_in_threadpool(lab.axial_exposure,body,native_pass)
                        options["axial_tiles"]=tiles
                    if sparse:
                        result,run,boxes,street=await run_in_threadpool(lab.traffic_campus_frame,body,attitude,raw_rgb=raw_input,**options)
                    elif native_pass:
                        result,run,boxes,street=await run_in_threadpool(lab.native_campus_frame,body,attitude,rgba=rgba,**options)
                    elif pedestrian_views and instances:
                        if survey is not None and not 0<=survey<=0xFFFFFFFF:raise HTTPException(422, "Invalid camera survey")
                        if survey is not None:options["survey"]=survey
                        result,run,boxes,street,detail=await run_in_threadpool(lab.detailed_campus_frame,body,attitude,rgba=rgba,**options)
                        if detail is not None:
                            response_headers["X-AeroDT-Pedestrian-Views"]=json.dumps(detail,separators=(",",":"))
                    else:
                        # The live six-lens receiver requests a mask-only landmark
                        # survey alongside its traffic detector. Keep that survey
                        # off the Windows GPU dispatch queue.
                        if planes and not instances:
                            options["use_gpu"]=False
                        result,run=await run_in_threadpool(lab.campus_mask,body,attitude,rgba=rgba,**options)
                    if instances:
                        if not pedestrian_views and not native_pass:
                            boxes,street=await run_in_threadpool(lab.receiver_boxes,body,attitude,result,run)
                        if boxes is not None:
                            response_headers["X-AeroDT-Instances"]=json.dumps(boxes,separators=(",",":"))
                            response_headers["X-AeroDT-Instance-Model"]="yolox-s-coco-0.1.1rc0"
                        if street is not None:
                            response_headers["X-AeroDT-Street-Objects"]=json.dumps(street,separators=(",",":"))
                else:
                    result, run = await run_in_threadpool(lab.mask, body, metric)
            except FileNotFoundError as exc:
                raise HTTPException(503, str(exc)) from exc
            except (OSError, ValueError) as exc:
                raise HTTPException(422, "Invalid RGB frame") from exc
        # Keep compression off the event loop that also carries flight and camera messages.
        inferred=perf_counter()
        compress=False
        if (rgba and request.client and request.client.host in ("127.0.0.1","::1")
                and ";" not in request.headers.get("accept-encoding","")):
            encodings={item.strip().lower() for item in request.headers.get("accept-encoding","").split(",")}
            compress="zstd" in encodings and zstandard is not None and len(result)>65536
            response_headers["Content-Encoding"]="zstd" if compress else "identity"
            response_headers["Vary"]="Accept, Accept-Encoding"
        if sparse:
            regions=[*(street or {}).get("rows",[]),*(street or {}).get("bus_proposals",[])]
            metric_boxes=[row for row in boxes or [] if row[0]<4] if axial else boxes
            result=await run_in_threadpool(traffic_tiles,result,metric_boxes,regions)
        if planes or compress:
            result=await run_in_threadpool(numeric_body,result,planes,compress)
        response_headers["Server-Timing"]=f"input;dur={(received-started)*1000:.1f}, infer;dur={(inferred-received)*1000:.1f}, pack;dur={(perf_counter()-inferred)*1000:.1f}"
        return Response(
            result,
            media_type=requested if rgba else "image/png",
            headers={"Cache-Control": "no-store", "X-Flight-Frame": str(frame), "X-Model-Run": run,**response_headers},
        )
