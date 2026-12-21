"""Local outdoor radio planning on a north-first grid of terrain and roof heights.

Ground sites use AGL antenna heights. Terrain and profile heights use the input
ellipsoid datum. Sites transmit towards an isotropic aircraft except for 1090ES,
where the aircraft transmits and the same ground antenna pattern receives.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
import math

import numpy as np


SERVICES = ("vhf", "lte", "nr", "adsb")
EARTH_M = 6371008.8
EFFECTIVE_EARTH_M = 4 / 3 * EARTH_M
LIGHT_MPS = 299792458.
KTB_MW_HZ = 1.380649e-23 * 290 * 1000
MAX_GRID = 128
MAX_OUTPUT = 65
MAX_SITES = 16
MAX_WAYPOINTS = 128
MAX_ROUTE_SAMPLES = 2048
REASONS = ("", "unknown_terrain", "unknown_building", "indoor", "near_field")


def _number(value, field, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        raise ValueError(f"{field}: finite number between {low:g} and {high:g} required")
    return float(value)


def _sequence(value, field, low, high):
    if not isinstance(value, (list, tuple)) or not low <= len(value) <= high:
        raise ValueError(f"{field}: expected {low} to {high} entries")
    return value


class RadioGrid:
    def __init__(self, area):
        if not isinstance(area, dict):
            raise ValueError("area: object required")
        raw = _sequence(area.get("bounds"), "bounds", 4, 4)
        self.west, self.south, self.east, self.north = [
            _number(v, "bounds", -limit, limit) for v, limit in zip(raw, (180, 85, 180, 85))]
        self.bounds = [self.west, self.south, self.east, self.north]
        width = self.east - self.west
        height = self.north - self.south
        self.north_scale = math.radians(1) * EARTH_M
        self.east_scale = self.north_scale * math.cos(math.radians((self.south+self.north)/2))
        if (width <= 0 or height <= 0 or width > 2 or
                not 1 <= width*self.east_scale <= 100_000 or not 1 <= height*self.north_scale <= 100_000):
            raise ValueError("bounds: local rectangle with sides 1 m to 100 km required")
        self.rows, self.cols = area.get("rows"), area.get("cols")
        for n in (self.rows, self.cols):
            if type(n) is not int or not 2 <= n <= MAX_GRID:
                raise ValueError(f"rows/cols: integer between 2 and {MAX_GRID} required")
        self.dx = width / (self.cols - 1)
        self.dy = height / (self.rows - 1)
        self.terrain = self._layer(area, "terrain_m", -1500, 11000)
        self.building = self._layer(area, "building_m", 0, 2500)

    def _layer(self, area, key, low, high):
        n = self.rows * self.cols
        raw = _sequence(area.get(key), key, n, n)
        for value in raw:
            if value is not None:
                _number(value, key, low, high)
        return np.asarray(raw, dtype=float).reshape(self.rows, self.cols)

    def position(self, raw, field):
        lon, lat = _sequence(raw, field, 2, 2)
        return (_number(lon, field, self.west, self.east),
                _number(lat, field, self.south, self.north))

    def pixels(self, lon, lat):
        # Retain exact grid-node identity despite subtraction of large longitudes.
        return (np.clip(np.round((lon-self.west)/self.dx, 9), 0, self.cols-1),
                np.clip(np.round((self.north-lat)/self.dy, 9), 0, self.rows-1))

    def heights(self, x, y):
        col, row = x.astype(int), y.astype(int)
        east, south = np.minimum(col+1, self.cols-1), np.minimum(row+1, self.rows-1)
        fx, fy = x-col, y-row
        # A missing neighbour with zero interpolation weight cannot affect this point.
        terrain = np.zeros_like(x)
        for rr, cc, weight in ((row,col,(1-fx)*(1-fy)), (row,east,fx*(1-fy)),
                               (south,col,(1-fx)*fy), (south,east,fx*fy)):
            terrain += np.where(weight > 1e-10, self.terrain[rr, cc] * weight, 0.)
        # A rasterized roof occupies its nearest-node cell. Do not taper building
        # edges by interpolating a height with a neighbouring empty cell.
        building = self.building[np.floor(y+.5).astype(int), np.floor(x+.5).astype(int)]
        return terrain, building


@dataclass(frozen=True)
class _Site:
    id: str
    service: str
    lon: float
    lat: float
    height: float
    freq: float
    band: float
    eirp: float
    azimuth: float
    tilt: float
    h_beam: float
    v_beam: float


def parse_sites(grid, raw):
    sites = []
    ids = set()
    for site in _sequence(raw, "sites", 0, MAX_SITES):
        if not isinstance(site, dict):
            raise ValueError("sites: site object required")
        key, service = site.get("id"), site.get("service", site.get("preset"))
        if not isinstance(key, str) or not 1 <= len(key.strip()) <= 80 or key in ids:
            raise ValueError("site.id: short unique site identifier required")
        ids.add(key)
        if service not in SERVICES:
            raise ValueError("site.service: expected vhf, lte, nr or adsb")
        lon, lat = grid.position([site.get("lon"),site.get("lat")], "site position")
        freq = _number(site.get("frequency_mhz"), "frequency_mhz", 30, 100000)
        band = _number(site.get("bandwidth_mhz"), "bandwidth_mhz", .001, 1000)
        if band/2 >= freq or service == "adsb" and freq != 1090:
            raise ValueError("frequency_mhz: band must be positive and 1090ES uses 1090 MHz")
        eirp = 0. if service == "adsb" else _number(site.get("eirp_dbm"), "eirp_dbm", -100, 100)
        sites.append(_Site(key, service, lon, lat, _number(site.get("height_m"), "height_m", .1, 1000),
                           freq, band, eirp, _number(site.get("azimuth_deg",0), "azimuth_deg", 0, 360),
                           _number(site.get("tilt_deg",0), "tilt_deg", -90, 90),
                           _number(site.get("h_beam_deg",360), "h_beam_deg", 1, 360),
                           _number(site.get("v_beam_deg",180), "v_beam_deg", 1, 180)))
    return sorted(sites, key=lambda s: s.id)


def _route(grid, raw):
    points = [grid.position(p, "route position") for p in _sequence(raw, "route", 0, MAX_WAYPOINTS)]
    if not points:
        return []
    samples = [(*points[0], 0.)]
    for (lon, lat), (end_lon, end_lat) in zip(points, points[1:]):
        dx, dy = end_lon-lon, end_lat-lat
        if dx == dy == 0:
            continue
        count = max(1, math.ceil(max(abs(dx/grid.dx), abs(dy/grid.dy)) - 1e-9))
        if len(samples) + count > MAX_ROUTE_SAMPLES:
            raise ValueError(f"route: at most {MAX_ROUTE_SAMPLES} interpolated samples")
        length = math.hypot(dx*grid.east_scale, dy*grid.north_scale)
        start = samples[-1][2]
        samples.extend((lon + dx*k/count, lat + dy*k/count, start + length*k/count)
                       for k in range(1,count))
        samples.append((end_lon, end_lat, start+length))
    return samples


def _inputs(area, sites, raw):
    if not isinstance(raw, dict) or raw.get("service") not in SERVICES:
        raise ValueError("settings.service: expected vhf, lte, nr or adsb")
    grid = RadioGrid(area)
    settings = {"service":raw["service"]}
    for key, default, low, high in (("altitude_m",120,0,10000), ("sensitivity_dbm",-100,-200,0),
                                    ("min_sinr_db",6,-40,100), ("noise_figure_db",7,0,40),
                                    ("aircraft_eirp_dbm",51,-100,100)):
        settings[key] = _number(raw.get(key,default), key, low, high)
    probe = None if raw.get("probe") is None else grid.position(raw["probe"], "probe")
    return grid, parse_sites(grid, sites), settings, probe, _route(grid, raw.get("route", []))


def validate_inputs(area, sites, settings):
    """Validate a draft, including its maximum work, without evaluating propagation."""
    _inputs(area, sites, settings)


def _finite(value):
    return round(float(value), 4) if math.isfinite(value) else None


def antenna_loss_db(site, bearing, elevation):
    """Boresight-referenced parabolic planning pattern, capped at 30 dB."""
    horizontal_offset = (bearing-site.azimuth+180) % 360 - 180
    h_loss = 0. if site.h_beam == 360 else 12*(horizontal_offset/site.h_beam)**2
    v_loss = 0. if site.v_beam == 180 else 12*((elevation+site.tilt)/site.v_beam)**2
    return np.minimum(30., h_loss+v_loss)


def _profile_fractions(tx_x,tx_y,dx,dy):
    """Sample every crossed roof cell and terrain knot, including short corner crossings."""
    zeros = np.zeros((len(dx),1))
    cuts = [zeros, zeros+1.]
    for start,delta in ((tx_x,dx),(tx_y,dy)):
        low = min(float(start), float(start+delta.min()))
        high = max(float(start), float(start+delta.max()))
        for offset in (.5,0.):
            knots = np.arange(math.floor(low-offset)+1,math.ceil(high-offset)) + offset
            if knots.size:
                t = (knots-start) / np.where(delta == 0, 1., delta)[:,None]
                cuts.append(np.where((delta[:,None] != 0) & (t > 1e-10) & (t < 1-1e-10), t, 1.))
    bounds = np.sort(np.concatenate(cuts,axis=1),axis=1)
    # Drop shared padding before allocating the terrain and propagation arrays.
    bounds = bounds[:,:int(np.count_nonzero(bounds < 1,axis=1).max())+1]
    middle = (bounds[:,:-1]+bounds[:,1:])/2
    sample = np.empty((len(dx),2*bounds.shape[1]-1))
    sample[:,::2] = bounds
    sample[:,1::2] = middle
    return sample


def _link(grid, site, lon, lat, settings, detail):
    """Evaluate a batch of rays. Each ray's sample locations depend only on its endpoints."""
    tx_x, tx_y = grid.pixels(site.lon, site.lat)
    rx_x, rx_y = grid.pixels(lon, lat)
    dx, dy = rx_x-tx_x, rx_y-tx_y
    fraction = _profile_fractions(tx_x,tx_y,dx,dy)
    inside = (fraction > 0) & (fraction < 1)
    x = np.clip(tx_x + dx[:,None]*fraction, 0, grid.cols-1)
    y = np.clip(tx_y + dy[:,None]*fraction, 0, grid.rows-1)
    terrain, building = grid.heights(x,y)
    tx_height = terrain[:,0] + site.height
    altitude = settings["altitude_m"]
    dz = terrain[:,-1] + altitude - tx_height
    east, north = (lon-site.lon)*grid.east_scale, (lat-site.lat)*grid.north_scale
    horizontal = np.hypot(east,north)
    distance = np.hypot(horizontal,dz)
    wavelength = LIGHT_MPS/(site.freq*1e6)
    reason = np.select((np.isnan(terrain).any(axis=1), np.isnan(building).any(axis=1),
                        (building[:,0] > site.height) | (building[:,-1] > altitude),
                        distance < max(1., wavelength)), (1,2,3,4), default=0)
    safe_distance = np.maximum(1.,distance)
    bulge = horizontal[:,None]**2 * fraction * (1-fraction) / (2*EFFECTIVE_EARTH_M)
    ray = tx_height[:,None] + dz[:,None]*fraction - bulge
    clearance = ray - terrain - building
    los = ~np.any(inside & (clearance <= 0), axis=1)
    # ITU-R P.526-16 §4.1. Approximate each obstacle as a single edge,
    # retaining the maximum normalized intrusion along the path.
    perpendicular = clearance * (horizontal/safe_distance)[:,None]
    scale = np.sqrt(2 / (wavelength * safe_distance[:,None] * np.where(inside,fraction*(1-fraction),1.)))
    v = np.where(inside, -perpendicular*scale, -np.inf)
    # A vertical ray has no intervening horizontal terrain or roof edge.
    v = np.where(horizontal[:,None] > 1e-6, v, -np.inf)
    worst = np.argmax(v, axis=1)
    peak = np.max(v, axis=1)
    shifted = np.maximum(peak, -.78)-.1
    diffraction = np.where(peak > -.78, 6.9 + 20*np.log10(np.hypot(1.,shifted)+shifted), 0.)
    bearing = np.degrees(np.arctan2(east,north))
    elevation = np.degrees(np.arctan2(dz - horizontal**2/(2*EFFECTIVE_EARTH_M), horizontal))
    antenna = np.broadcast_to(antenna_loss_db(site,bearing,elevation), distance.shape)
    # P.525-5 eq. (5). EIRP is total channel power in the boresight direction.
    fspl = 20*np.log10(4*math.pi*safe_distance/wavelength)
    eirp = settings["aircraft_eirp_dbm"] if site.service == "adsb" else site.eirp
    power = eirp-fspl-antenna-diffraction
    power[reason != 0] = np.nan
    result = {"power":power, "los":los, "reason":reason}
    if detail and reason[0] == 0:
        k = worst[0]
        obstacle = None
        if diffraction[0] > 0:
            obstacle = {"kind":"building" if building[0,k] > 0 else "terrain",
                        "distance_m":_finite(fraction[0,k]*distance[0]), "clearance_m":_finite(clearance[0,k])}
        result["detail"] = {
            "distance_m":_finite(distance[0]), "fspl_db":_finite(fspl[0]),
            "antenna_loss_db":_finite(antenna[0]), "diffraction_db":_finite(diffraction[0]),
            "obstacle":obstacle, "profile":[
                {"distance_m":_finite(t*distance[0]), "terrain_m":_finite(g),
                 "roof_m":_finite(g+b), "ray_m":_finite(h)}
                for i,(t,g,b,h) in enumerate(zip(fraction[0],terrain[0],building[0],ray[0]))
                if i == 0 or t-fraction[0,i-1] > 1e-10]}
    return result


def _overlap(receiver, transmitter):
    """Fraction of a flat interfering spectrum admitted by a rectangular receiver band."""
    left = max(receiver.freq-receiver.band/2, transmitter.freq-transmitter.band/2)
    right = min(receiver.freq+receiver.band/2, transmitter.freq+transmitter.band/2)
    return max(0.,right-left)/transmitter.band


def _evaluate(grid, sites, lon, lat, settings, detail=False):
    receivers = [s for s in sites if s.service == settings["service"]]
    empty = {"site_id":None, "rx_dbm":None, "sinr_db":None, "covered":None, "los":None}
    extras = {"distance_m":None, "fspl_db":None, "antenna_loss_db":None, "diffraction_db":None,
              "interference_dbm":None, "noise_dbm":None, "obstacle":None, "profile":[]}
    if not receivers:
        return [{**empty, "covered":False, "reason":"no_site", **(extras if detail else {})} for _ in lon]
    passive = settings["service"] == "adsb"
    sources = [s for s in sites if (s.service == "adsb") == passive and
               (s in receivers or any(_overlap(r,s) > 0 for r in receivers))]
    links = {s.id:_link(grid,s,lon,lat,settings,detail) for s in sources}
    # Choose the candidate with the largest smaller margin against the two thresholds.
    # Site-id order resolves exact ties regardless of placement/edit order.
    scores, budgets, unknown = [], [], np.zeros(len(lon), dtype=int)
    for receiver in receivers:
        link = links[receiver.id]
        reason = link["reason"].copy()
        interference = np.zeros(len(lon))
        for source in sources:
            if passive or source == receiver:
                continue
            fraction = _overlap(receiver, source)
            if fraction > 0:
                other = links[source.id]
                interference += 10**(other["power"]/10)*fraction
                reason = np.where(reason == 0,other["reason"],reason)
        noise = KTB_MW_HZ * receiver.band*1e6 * 10**(settings["noise_figure_db"]/10)
        sinr = link["power"] - 10*np.log10(noise + interference)
        margin = np.minimum(link["power"]-settings["sensitivity_dbm"], sinr-settings["min_sinr_db"])
        unknown = np.where(unknown == 0,reason,unknown)
        scores.append(np.where(reason == 0,margin,-np.inf))
        budgets.append((sinr, interference, noise))
    winner = np.argmax(scores,axis=0)
    best_score = np.max(scores,axis=0)
    results = []
    for j, i in enumerate(winner):
        if best_score[j] < 0 and unknown[j]:
            results.append({**empty, "reason":REASONS[unknown[j]], **(extras if detail else {})})
            continue
        receiver = receivers[i]
        link = links[receiver.id]
        sinr, interference, noise = budgets[i]
        power = link["power"][j]
        covered = bool(best_score[j] >= 0)
        if covered:
            why = "covered"
        elif power < settings["sensitivity_dbm"]:
            why = "weak_signal"
        elif power-10*math.log10(noise) < settings["min_sinr_db"]:
            why = "low_snr"
        else:
            why = "interference"
        cell = {"site_id":receiver.id, "rx_dbm":_finite(power), "sinr_db":_finite(sinr[j]),
                "covered":covered, "los":bool(link["los"][j]), "reason":why}
        if detail:
            cell.update(link["detail"], noise_dbm=_finite(10*math.log10(noise)),
                        interference_dbm=_finite(10*math.log10(interference[j])) if interference[j] > 0 else None)
        results.append(cell)
    return results


def _summary(cells):
    total = len(cells)
    known = sum(cell["covered"] is not None for cell in cells)
    covered = sum(cell["covered"] is True for cell in cells)
    return {"total":total, "known":known, "unknown":total-known, "covered":covered,
            "coverage_pct":round(100*covered/known, 2) if known else None,
            "reasons":dict(Counter(cell["reason"] for cell in cells))}


def analyze(area, sites, settings, *, view_bounds=None):
    """Predict channel power and SINR at grid nodes, along a route, and at an optional exact probe.

    Resolution is capped only for the output map. Profiles follow the input
    grid boundaries and include a sample inside each traversed roof cell.
    Reports use dBm for total in-band power, including LTE/NR (not RSRP).
    """
    grid, sites, settings, probe, route = _inputs(area, sites, settings)
    rows, cols = min(grid.rows, MAX_OUTPUT), min(grid.cols, MAX_OUTPUT)
    bounds = grid.bounds
    if view_bounds is not None:
        w,s,e,n = _sequence(view_bounds, "view_bounds", 4, 4)
        west,south = grid.position([w,s], "view_bounds SW")
        east,north = grid.position([e,n], "view_bounds NE")
        if west>=east or south>=north:
            raise ValueError("view_bounds: positive width and height required")
        bounds = [west,south,east,north]
    w,s,e,n = bounds
    lon, lat = np.meshgrid(np.linspace(w,e,cols), np.linspace(n,s,rows))
    lons = np.concatenate((lon.ravel(),[p[0] for p in route]))
    lats = np.concatenate((lat.ravel(),[p[1] for p in route]))
    points = []
    for i in range(0,len(lons),64):
        points.extend(_evaluate(grid,sites,lons[i:i+64],lats[i:i+64],settings))
    cells = points[:rows*cols]
    samples = [dict(cell,lon=p[0],lat=p[1],distance_m=_finite(p[2]))
               for cell,p in zip(points[rows*cols:],route)]
    point = None
    if probe is not None:
        point = _evaluate(grid,sites,np.array(probe[:1]),np.array(probe[1:]),settings,detail=True)[0]
        point.update(lon=probe[0],lat=probe[1])
    return {"bounds":bounds, "rows":rows, "cols":cols, "service":settings["service"],
            "altitude_m":settings["altitude_m"], "cells":cells, "summary":_summary(cells),
            "probe":point, "route":samples, "route_summary":_summary(samples) if samples else None,
            "link_direction":"air_to_ground" if settings["service"] == "adsb" else "ground_to_air",
            "interference_model":"thermal_only" if settings["service"] == "adsb" else "overlapping_channels"}
