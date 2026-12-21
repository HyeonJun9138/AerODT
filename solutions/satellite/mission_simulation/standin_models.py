"""Stand-ins for the five simulation models other teams supply.

Each fills one seat of engine/contracts/sdc.py with the simplest model that makes the
verification environment run end to end: a circular orbit with a battery, links decided by
geometry, scenes that are descriptions rather than pictures. They are placeholders with
stated rules, not the programme's models, and every run records that it used them.
"""
import hashlib
import math

from solutions.satellite.mission_simulation import orbit as geometry


class StandInSatelliteModel:
    """Satellite model: orbit propagation and power change."""

    def __init__(self, members, epoch_unix_s, power):
        self.orbits = {identifier: orbit for identifier, _plane, _slot, orbit in members}
        self.epoch_unix_s, self.power = epoch_unix_s, power

    def state(self, satellite_id, time_s, step_s, load_w, battery_soc):
        fixed, velocity, inertial = geometry.earth_fixed_state(self.orbits[satellite_id], self.epoch_unix_s, time_s)
        latitude, longitude, height = geometry.geodetic(fixed)
        lit = geometry.sunlit(inertial, geometry.sun_direction_eci(self.epoch_unix_s + time_s))
        generation = self.power['panel_w'] if lit else 0.0
        soc = battery_soc + (generation - load_w) * step_s / 3600.0 / self.power['battery_wh']
        return {'id': satellite_id, 'time_s': time_s, 'position_ecef_m': [round(v, 1) for v in fixed],
                'velocity_ecef_mps': [round(v, 3) for v in velocity], 'latitude_deg': round(latitude, 4),
                'longitude_deg': round(longitude, 4), 'altitude_km': round(height / 1000.0, 2), 'sunlit': lit,
                'battery_soc': max(0.0, min(1.0, soc)), 'generation_w': generation, 'load_w': load_w}


class StandInCommunicationModel:
    """Communication model: contact opportunities, delay and loss.

    Inter-satellite links follow the usual grid: each satellite to the one ahead and behind
    in its plane and to the same slot in the neighbouring planes. A link is up while the
    two ends see each other within range. A ground link is up above the station's mask.
    """

    def __init__(self, members, stations, epoch_unix_s, parameters):
        self.members, self.stations, self.epoch_unix_s, self.parameters = members, stations, epoch_unix_s, parameters
        self.orbits = {identifier: orbit for identifier, _plane, _slot, orbit in members}
        self.ground = {station['id']: geometry.surface_point(station['latitude_deg'], station['longitude_deg'])
                       for station in stations}
        grid = {(plane, slot): identifier for identifier, plane, slot, _orbit in members}
        planes = 1 + max(plane for _i, plane, _s, _o in members)
        per_plane = 1 + max(slot for _i, _p, slot, _o in members)
        pairs = set()
        for identifier, plane, slot, _orbit in members:
            for other in (grid.get((plane, (slot + 1) % per_plane)), grid.get(((plane + 1) % planes, slot))):
                if other and other != identifier:
                    pairs.add(tuple(sorted((identifier, other))))
        self.pairs = sorted(pairs)
        self._next_contact = {}

    def links(self, time_s, satellites):
        p, found = self.parameters, []
        reach = p['isl_max_range_km'] * 1000.0
        for a, b in self.pairs:
            one, two = satellites[a]['position_ecef_m'], satellites[b]['position_ecef_m']
            distance = geometry.distance_m(one, two)
            up = distance <= reach and geometry.line_of_sight(one, two)
            found.append({'id': f'{a}|{b}', 'a': a, 'b': b, 'kind': 'isl', 'available': up,
                          'range_km': round(distance / 1000.0, 1), 'delay_ms': round(distance / geometry.LIGHT_M_S * 1000.0, 2),
                          'loss': p['isl_loss'] if up else 1.0, 'capacity_mbps': p['isl_capacity_mbps'] if up else 0.0})
        for station in self.stations:
            ground = self.ground[station['id']]
            for identifier, state in satellites.items():
                elevation = geometry.elevation_deg(ground, state['position_ecef_m'])
                up = elevation >= station['min_elevation_deg']
                if not up:
                    continue
                distance = geometry.distance_m(ground, state['position_ecef_m'])
                # Loss falls away as the satellite climbs from the mask towards overhead.
                loss = p['ground_loss_at_mask'] * math.exp(-(elevation - station['min_elevation_deg']) / 12.0)
                found.append({'id': f'{identifier}|{station["id"]}', 'a': identifier, 'b': station['id'], 'kind': 'ground',
                              'available': True, 'range_km': round(distance / 1000.0, 1), 'elevation_deg': round(elevation, 1),
                              'delay_ms': round(distance / geometry.LIGHT_M_S * 1000.0, 2), 'loss': round(loss, 4),
                              'capacity_mbps': p['ground_capacity_mbps']})
        return found

    def next_ground_contact_s(self, satellite_id, time_s, horizon_s=10800.0, step_s=20.0):
        """When this satellite next rises over any station, looked up once per contact."""
        held = self._next_contact.get(satellite_id)
        if held is not None and (held[0] is None and time_s < held[1] or held[0] is not None and time_s <= held[0]):
            return held[0]
        orbit, at = self.orbits[satellite_id], time_s
        while at <= time_s + horizon_s:
            fixed, _velocity, _inertial = geometry.earth_fixed_state(orbit, self.epoch_unix_s, at)
            if any(geometry.elevation_deg(self.ground[station['id']], fixed) >= station['min_elevation_deg']
                   for station in self.stations):
                self._next_contact[satellite_id] = (at, at)
                return at
            at += step_s
        # Nothing within the horizon: ask again once half of it has passed.
        self._next_contact[satellite_id] = (None, time_s + horizon_s / 2)
        return None


class StandInObservationModel:
    """Observation model: scene supply with place and time.

    A satellite images a target while its ground point is inside the target's circle and
    the Sun is up there. A scene here is a description (cloud cover, object count) drawn
    from the scenario seed, standing in for the picture the real model supplies.
    """

    def __init__(self, targets, epoch_unix_s, parameters, seed):
        self.targets, self.epoch_unix_s, self.parameters, self.seed = targets, epoch_unix_s, parameters, seed
        self._last = {}

    def _scene(self, satellite_id, target_id, index):
        digest = hashlib.sha256(f'{self.seed}|{satellite_id}|{target_id}|{index}'.encode()).digest()
        return {'content': 'standin_descriptor', 'cloud_fraction': round(digest[0] / 255.0, 3), 'objects': digest[1] % 12}

    def scenes(self, time_s, step_s, satellites):
        p, found = self.parameters, []
        for target in self.targets:
            if geometry.sun_elevation_deg(target['latitude_deg'], target['longitude_deg'],
                                          self.epoch_unix_s + time_s) < p['min_sun_elevation_deg']:
                continue
            for identifier, state in satellites.items():
                if geometry.ground_distance_m(state['latitude_deg'], state['longitude_deg'], target['latitude_deg'],
                                              target['longitude_deg']) > target['radius_km'] * 1000.0:
                    continue
                key = (identifier, target['id'])
                if time_s - self._last.get(key, -1e18) < p['capture_interval_s']:
                    continue
                self._last[key] = time_s
                index = int(time_s // p['capture_interval_s'])
                found.append({'satellite_id': identifier, 'target_id': target['id'], 'time_s': time_s,
                              'latitude_deg': state['latitude_deg'], 'longitude_deg': state['longitude_deg'],
                              'size_mb': p['scene_mb'], 'scene': self._scene(identifier, target['id'], index)})
        return found


class StandInResourceModel:
    """Resource model: computing and storage. Every satellite has the same, one job at a time."""

    def __init__(self, parameters):
        self.parameters = parameters

    def capacity(self, satellite_id):
        return {'storage_mb': self.parameters['storage_mb'], 'jobs': 1}


class StandInMissionExecutionModel:
    """Mission execution model: how long carrying out a command takes."""

    def __init__(self, mission, power):
        self.mission, self.power = mission, power

    def analysis_seconds(self, satellite_id, size_mb):
        return size_mb * self.mission['analysis_s_per_mb']

    def transfer_megabytes(self, link, step_s):
        # Lost frames are sent again, so loss is paid for in throughput.
        return link['capacity_mbps'] * (1.0 - link['loss']) / 8.0 * step_s

    def load_w(self, computing, transmitting):
        return self.power['base_load_w'] + (self.power['compute_load_w'] if computing else 0.0) \
            + (self.power['transmit_load_w'] if transmitting else 0.0)


def build_models(config, members, epoch_unix_s):
    """One model for each seat, as the configuration names them."""
    p = config['parameters']
    return {
        'satellite': StandInSatelliteModel(members, epoch_unix_s, p['power']),
        'communication': StandInCommunicationModel(members, config['stations'], epoch_unix_s, p['communication']),
        'observation': StandInObservationModel(config['targets'], epoch_unix_s, p['observation'], config['scenario']['seed']),
        'resource': StandInResourceModel(p['resource']),
        'mission_execution': StandInMissionExecutionModel(p['mission'], p['power']),
    }
