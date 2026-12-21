"""Finite vertical-wall image-source reflections for a single selected radio link.

Footprints with holes define solid volumes up to local terrain plus roof height.
The two straight legs use geometric visibility. The adjustable single reflection
loss is a study assumption, independent of incidence angle and material.
"""
from dataclasses import dataclass
import math

import numpy as np

from digital_twin.simulation.radio_coverage import (
    EFFECTIVE_EARTH_M, LIGHT_MPS, RadioGrid, antenna_loss_db, parse_sites,
)


MAX_BUILDINGS = 3000
MAX_EDGES = 20000
MAX_BUILDING_EDGES = 2048
MAX_VISIBILITY_CHECKS = 48
MAX_PATHS = 3
EPS = 1e-8


def _subtract(p,q):
    return p[0]-q[0], p[1]-q[1]


def _cross(p,q):
    return p[0]*q[1] - p[1]*q[0]


def _norm2(p):
    return p[0]*p[0]+p[1]*p[1]


def _at(p, d, t):
    return p[0]+t*d[0], p[1]+t*d[1]


@dataclass
class _Building:
    id: str
    rings: list
    bounds: tuple
    height: float | None


def _buildings(grid, outlines):
    count = 0
    buildings = []
    if len(outlines) > MAX_BUILDINGS:
        raise ValueError("reflection footprint count exceeds work limit")
    for raw in outlines:
        rings = []
        building_edges = 0
        for ring in raw["rings"]:
            count += len(ring) - 1
            building_edges += len(ring) - 1
            if count > MAX_EDGES or building_edges > MAX_BUILDING_EDGES or len(ring) < 4 or ring[0] != ring[-1]:
                raise ValueError("invalid or oversized reflection rings")
            points = []
            for point in ring:
                lon,lat = grid.position(point,"reflection footprint")
                points.append(((lon-grid.west)*grid.east_scale,(lat-grid.south)*grid.north_scale))
            rings.append(points)
        height = raw["height_m"]
        if not rings or height is not None and (type(height) not in (int,float) or not 0 <= height <= 2500):
            raise ValueError("invalid reflection building")
        xs,ys = zip(*rings[0])
        buildings.append(_Building(str(raw["id"]), rings, (min(xs),min(ys),max(xs),max(ys)), height))
    return buildings


def _inside(point, rings):
    """Even-odd polygon fill; clipped exterior and interior ring winding can differ."""
    x,y = point
    inside = False
    for ring in rings:
        for (ax,ay),(bx,by) in zip(ring,ring[1:]):
            if (ay > y) != (by > y) and x < ax + (y-ay)*(bx-ax)/(by-ay):
                inside = not inside
    return inside


def _solid_intervals(p,q,buildings):
    """Exact segment intervals inside footprint solids, including narrow crossings."""
    d = _subtract(q,p)
    length_sq = _norm2(d)
    lo_x,hi_x = sorted((p[0],q[0]))
    lo_y,hi_y = sorted((p[1],q[1]))
    for building in buildings:
        left,bottom,right,top = building.bounds
        if hi_x < left or lo_x > right or hi_y < bottom or lo_y > top:
            continue
        crossings = []
        coincident = []
        for ring in building.rings:
            for a,b in zip(ring,ring[1:]):
                edge, ap = _subtract(b,a), _subtract(a,p)
                denominator = _cross(d,edge)
                if abs(denominator) < EPS:
                    if abs(_cross(ap,d)) < EPS and length_sq > 0:
                        bp = _subtract(b,p)
                        t0,t1 = sorted(((ap[0]*d[0]+ap[1]*d[1])/length_sq,
                                        (bp[0]*d[0]+bp[1]*d[1])/length_sq))
                        if min(t1,1)-max(t0,0) > EPS:
                            coincident.append((max(t0,0),min(t1,1)))
                    continue
                # Half-open ray crossing convention. A ray grazing a vertex
                # crosses zero or two incident edges, preserving inside/outside.
                if (_cross(d,ap) > 0) != (_cross(d,_subtract(b,p)) > 0):
                    t = _cross(ap,edge)/denominator
                    if EPS < t < 1-EPS:
                        crossings.append(t)
        for t0,t1 in coincident:
            yield t0,t1,building.height
        cuts = [0.,*sorted(crossings),1.]
        inside = _inside(_at(p,d,cuts[1]/2),building.rings)
        for t0,t1 in zip(cuts,cuts[1:]):
            if t1-t0 > EPS and inside:
                yield t0,t1,building.height
            inside = not inside


def _grid_cuts(start,end):
    # Integer grid lines change the bilinear terrain patch, half-integers the roof cell.
    if abs(end-start) <= EPS:
        return []
    low, high = sorted((2*start,2*end))
    return [(k/2-start)/(end-start) for k in range(math.floor(low)+1,math.ceil(high))]


def _clear(grid,a,b,buildings):
    dx,dy = _subtract(b,a)
    length = math.hypot(dx,dy)
    sx,sy = grid.dx*grid.east_scale, grid.dy*grid.north_scale
    x,y = a[0]/sx,grid.rows-1-a[1]/sy
    ex,ey = b[0]/sx,grid.rows-1-b[1]/sy
    solid = list(_solid_intervals(a,b,buildings))
    if any(h is None for _,_,h in solid):
        return False
    cuts = sorted({0.,1.,*_grid_cuts(x,ex),*_grid_cuts(y,ey),*(t for row in solid for t in row[:2])})
    cuts = np.clip(np.array(cuts),0,1)
    mid = (cuts[:-1]+cuts[1:])/2
    roof = np.zeros(mid.shape)
    for t0,t1,h in solid:
        roof = np.where((t0 < mid) & (mid < t1),np.maximum(roof,h),roof)
    fractions = np.concatenate((cuts,mid))
    ground, raster = grid.heights(np.clip(x+(ex-x)*fractions,0,grid.cols-1),
                                  np.clip(y+(ey-y)*fractions,0,grid.rows-1))
    if not np.isfinite(ground).all() or not np.isfinite(raster).all():
        return False
    # Between cuts, terrain is bilinear in x,y and hence quadratic along the ray.
    # End/mid samples determine its exact minimum clearance on that interval.
    clearance = (a[2]+(b[2]-a[2])*fractions-ground
                 - length**2*fractions*(1-fractions)/(2*EFFECTIVE_EARTH_M))
    end, middle = clearance[:len(cuts)], clearance[len(cuts):]
    g0,g1 = end[:-1],end[1:]
    quadratic = 2*(g0+g1-2*middle)
    linear = g1-g0-quadratic
    t = np.clip(-linear / np.where(quadratic > EPS,2*quadratic,1.),0,1)
    minimum = np.minimum(g0,g1)
    minimum = np.where(quadratic > EPS,np.minimum(minimum,g0+t*(linear+t*quadratic)),minimum)
    return bool(np.all(minimum > roof+EPS))


def _image_point(a,b,p,q):
    """Intersection of the source image-to-receiver line with the finite wall."""
    edge = _subtract(q,p)
    length = math.hypot(*edge)
    if length <= EPS:
        return None
    nx,ny = -edge[1]/length,edge[0]/length
    da = (a[0]-p[0])*nx+(a[1]-p[1])*ny
    db = (b[0]-p[0])*nx+(b[1]-p[1])*ny
    if da*db <= EPS:
        return None
    image = (a[0]-2*da*nx,a[1]-2*da*ny)
    t = da/(da+db)
    point = _at(image,_subtract(b,image),t)
    u = ((point[0]-p[0])*edge[0]+(point[1]-p[1])*edge[1])/length**2
    if EPS < u < 1-EPS:
        return (*point, a[2]+(b[2]-a[2])*t)
    return None


def _ground(grid, point):
    x = np.clip(point[0]/(grid.dx*grid.east_scale),0,grid.cols-1)
    y = np.clip(grid.rows-1-point[1]/(grid.dy*grid.north_scale),0,grid.rows-1)
    ground,_ = grid.heights(x,y)
    return float(ground)


def reflected_paths(area,site,settings,probe):
    """Estimate individually visible reflected rays relative to the selected direct-link power."""
    loss = float(settings.get("reflection_loss_db",10))
    result = {"paths":[], "loss_db":loss, "checked_facades":0, "clipped_facades":0,
              "candidate_paths":0, "visibility_checks":0, "truncated":False,
              "reference":"selected_direct_rx_dbm", "status":"ok"}
    outlines = area.get("outlines",[])
    if not outlines or probe.get("rx_dbm") is None:
        result["status"] = "no_outlines" if not outlines else "direct_unknown"
        return result
    grid = RadioGrid(area)
    station = parse_sites(grid,[site])[0]
    try:
        buildings = _buildings(grid,outlines)
    except (TypeError,ValueError,KeyError):
        # Never drop a malformed footprint while accepting the rays it could block.
        result["status"] = "invalid_or_oversize_geometry"
        return result
    tx = ((station.lon-grid.west)*grid.east_scale,(station.lat-grid.south)*grid.north_scale)
    rx = ((probe["lon"]-grid.west)*grid.east_scale,(probe["lat"]-grid.south)*grid.north_scale)
    tx = (*tx, _ground(grid,tx)+station.height)
    rx = (*rx, _ground(grid,rx)+settings.get("altitude_m",120))
    direct_distance = math.dist(tx,rx)
    width = grid.east_scale*(grid.east-grid.west)
    height = grid.north_scale*(grid.north-grid.south)
    power = settings.get("aircraft_eirp_dbm",51) if station.service == "adsb" else station.eirp
    wavelength = LIGHT_MPS/(station.freq*1e6)
    candidates = []
    for building in buildings:
        if building.height is None:
            continue
        for ring in building.rings:
            for p,q in zip(ring,ring[1:]):
                if any(abs(p[i]-v) < .02 and abs(q[i]-v) < .02
                       for i,v in ((0,0),(0,width),(1,0),(1,height))):
                    result["clipped_facades"] += 1
                    continue
                result["checked_facades"] += 1
                bounce = _image_point(tx,rx,p,q)
                if bounce is None:
                    continue
                agl = bounce[2]-_ground(grid,bounce)
                if not EPS < agl < building.height-EPS:
                    continue
                east,north = _subtract(bounce,tx)
                dh = math.hypot(east,north)
                azimuth = math.degrees(math.atan2(east,north))
                elevation = math.degrees(math.atan2(bounce[2]-tx[2]-dh**2/(2*EFFECTIVE_EARTH_M),dh))
                distance = math.dist(tx,bounce)+math.dist(bounce,rx)
                rx_dbm = power-20*math.log10(4*math.pi*distance/wavelength)-antenna_loss_db(station,azimuth,elevation)-loss
                candidates.append((float(rx_dbm),distance,building.id,bounce,agl))
    candidates.sort(key=lambda c:(-c[0],c[1],c[2],c[3]))
    result["candidate_paths"] = len(candidates)
    seen = set()
    for rx_dbm,distance,key,bounce,agl in candidates:
        position = tuple(round(v,3) for v in bounce)
        if position in seen:
            continue
        seen.add(position)
        if result["visibility_checks"] >= MAX_VISIBILITY_CHECKS:
            result["truncated"] = True
            break
        result["visibility_checks"] += 1
        if _clear(grid,tx,bounce,buildings) and _clear(grid,bounce,rx,buildings):
            result["paths"].append({
                "building_id":key,"point":[grid.west+bounce[0]/grid.east_scale,grid.south+bounce[1]/grid.north_scale],
                "distance_m":round(distance,3),"excess_delay_ns":round(max(0,distance-direct_distance)/LIGHT_MPS*1e9,3),
                "height_agl_m":round(agl,3),"relative_db":round(rx_dbm-probe["rx_dbm"],3)})
            if len(result["paths"]) == MAX_PATHS:
                break
    return result
