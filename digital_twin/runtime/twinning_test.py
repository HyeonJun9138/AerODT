"""Sole owner of one isolated test pose. Never inserted into the live World."""
import math
from collections import deque
from dataclasses import dataclass

# How the link test reads raw outputs as the parts of a front-tiltrotor airframe
# such as the KP-2A. This is the convention of the test, for a sender to follow
# (project_support/docs/twinning_test_mavlink_v1.md), not the actuator model of
# the airframe: nothing here feeds a controller or the live World.
#   outputs 1-4   rotors FL, FR, RL, RR      1000-2000 us = 0-100 % command
#   outputs 5-6   front tilt, left and right 1000 us = rotors up (0 deg), 2000 us = forward (90 deg)
#   outputs 7-10  control surfaces           1500 us = neutral, +-500 us = +-20 deg
ROTORS = ('FL', 'FR', 'RL', 'RR')
TILTS = (('L', 5), ('R', 6))
SURFACES = (('aileron_l', 7), ('aileron_r', 8), ('ruddervator_l', 9), ('ruddervator_r', 10))
SURFACE_LIMIT_DEG = 20.
GROUP_STALE_SECONDS = 3.


def output(outputs, channel):
    """One output channel in microseconds, or None when it was not reported (0 means unused)."""
    if not outputs or channel > len(outputs) or not outputs[channel-1]:
        return None
    return outputs[channel-1]


def span(value, low, high):
    return max(low, min(high, value))


def multiply(a, b):
    w, x, y, z = a
    v, i, j, k = b
    return (w*v-x*i-y*j-z*k, w*i+x*v+y*k-z*j,
            w*j-x*k+y*v+z*i, w*k+x*j-y*i+z*v)


def quaternion(sample):
    r, p, y = (math.radians(x)/2 for x in (sample.roll_deg, sample.pitch_deg, sample.yaw_deg))
    return multiply(multiply((math.cos(y), 0, 0, math.sin(y)),
                             (math.cos(p), 0, math.sin(p), 0)),
                    (math.cos(r), math.sin(r), 0, 0))


@dataclass(frozen=True)
class TestPoseSnapshot:
    status: str
    age_seconds: object
    raw: object
    quaternion_wxyz: tuple
    applied_rpy_deg: tuple
    count: int
    session_id: int
    attitude: object
    acceleration: object
    gps: object
    sensors: dict
    gps_height_above_start_m: object
    gps_origin_altitude_m: object
    vehicle: object = None


class TwinningTestRuntime:
    def __init__(self):
        self.reset()

    def reset(self):
        self.session_id = getattr(self, 'session_id', 0)+1
        self.sample = None
        self.last_message = None
        self.acceleration = self.gps = None
        self.sensor_received = {}
        self.sensor_timestamps = {}
        self.sensor_source_age = {}
        self.gps_origin_altitude_m = None
        self.gps_origin_reference = None
        self.received_at = None
        self.reference = (1., 0., 0., 0.)
        self.count = 0
        # message name -> its last readings and when it was last heard.
        self.groups = {}

    def observe(self, sample, now):
        updates = {}
        for name, sensor, stamp in (
            ('attitude', sample if sample.roll_deg is not None else None, sample.attitude_observed_at_unix_ms),
            ('acceleration', sample.acceleration, sample.acceleration.observed_at_unix_ms if sample.acceleration else None),
            ('gps', sample.gps, sample.gps.observed_at_unix_ms if sample.gps else None)):
            if sensor is None:
                continue
            if stamp is not None and stamp <= self.sensor_timestamps.get(name, -1):
                continue
            self.sensor_received[name] = now
            self.sensor_source_age[name] = max(0., (sample.sent_at_unix_ms-stamp)/1000) if stamp is not None else 0.
            if stamp is not None:
                self.sensor_timestamps[name] = stamp
            if name == 'attitude':
                self.sample = sensor
            else:
                setattr(self, name, sensor)
            updates[name] = sensor
        if ('gps' in updates and self.gps_origin_altitude_m is None and self.gps.altitude_m is not None
                and self.sensor_source_age['gps'] < 5):
            self.gps_origin_altitude_m = self.gps.altitude_m
            self.gps_origin_reference = self.gps.altitude_reference
        if sample.vehicle is not None:
            held = self.groups.setdefault(sample.vehicle.group, {'count': 0, 'heard': deque(maxlen=64)})
            held['readings'] = dict(sample.vehicle.readings)
            held['received'] = now
            held['count'] += 1
            held['heard'].append(now)
            updates['vehicle'] = sample.vehicle
        self.last_message, self.received_at = sample, now
        self.count += 1
        return updates

    def vehicle(self, now):
        """The parts of the vehicle as last reported, and how fresh each message is.
        A reading whose message has gone quiet is not shown as current: it is None."""
        if not self.groups:
            return None
        fresh, groups = {}, {}
        for name, held in self.groups.items():
            age = max(0., now-held['received'])
            recent = [moment for moment in held['heard'] if now-moment < 2]
            groups[name] = {'status': 'stale' if age >= GROUP_STALE_SECONDS else 'receiving', 'age_seconds': age,
                            'count': held['count'],
                            'hz': (len(recent)-1)/(recent[-1]-recent[0]) if len(recent) > 1 and recent[-1] > recent[0] else 0.}
            if age < GROUP_STALE_SECONDS:
                fresh.update(held['readings'])
        outputs, rpm = fresh.get('output_us'), fresh.get('esc_rpm')
        voltage, current = fresh.get('esc_voltage_v'), fresh.get('esc_current_a')
        rotors = []
        for index, name in enumerate(ROTORS):
            pulse = output(outputs, index+1)
            rotors.append({'id': name, 'rpm': rpm[index] if rpm else None, 'output_us': pulse,
                           'command_pct': None if pulse is None else span((pulse-1000)/10, 0., 100.),
                           'voltage_v': voltage[index] if voltage else None,
                           'current_a': current[index] if current else None})

        def angle(channel, scale, zero, low, high):
            pulse = output(outputs, channel)
            return {'output_us': pulse, 'deg': None if pulse is None else span((pulse-zero)*scale, low, high)}
        tilt = [dict(angle(channel, .09, 1000, 0., 90.), id=name) for name, channel in TILTS]
        surfaces = [dict(angle(channel, SURFACE_LIMIT_DEG/500, 1500, -SURFACE_LIMIT_DEG, SURFACE_LIMIT_DEG), id=name)
                    for name, channel in SURFACES]

        def pick(*names):
            return {name: fresh.get(name) for name in names}
        return {'groups': groups, 'rotors': rotors, 'tilt': tilt, 'surfaces': surfaces,
                'rates_dps': fresh.get('rates_dps'),
                'air': pick('airspeed_mps', 'groundspeed_mps', 'climb_mps', 'altitude_m', 'heading_deg', 'throttle_pct',
                            'pressure_hpa', 'temperature_c'),
                'power': pick('battery_v', 'battery_a', 'battery_pct', 'battery_temperature_c'),
                'navigation': pick('gps_fix_type', 'gps_satellites', 'relative_altitude_m', 'velocity_ned_mps'),
                'system': pick('armed', 'vehicle_type', 'autopilot', 'system_status', 'custom_mode', 'vtol_state',
                               'landed_state', 'load_pct'),
                'actuator': fresh.get('actuator')}

    def calibrate(self, now):
        if self.sample is None or self.sensor_status('attitude', now)['status'] != 'receiving':
            raise ValueError('fresh_attitude_required')
        w, x, y, z = quaternion(self.sample)
        self.reference = (w, -x, -y, -z)

    def sensor_status(self, name, now):
        received = self.sensor_received.get(name)
        age = None if received is None else max(0., now-received)+self.sensor_source_age.get(name, 0.)
        return {'status': 'waiting' if age is None else 'stale' if age >= (5 if name == 'gps' else 2) else 'receiving',
                'age_seconds': age}

    def snapshot(self, now):
        age = None if self.received_at is None else max(0., now-self.received_at)
        q = multiply(self.reference, quaternion(self.sample)) if self.sample else (1., 0., 0., 0.)
        w, x, y, z = q
        rpy = tuple(map(math.degrees, (math.atan2(2*(w*x+y*z), 1-2*(x*x+y*y)),
                    math.asin(max(-1., min(1., 2*(w*y-z*x)))),
                    math.atan2(2*(w*z+x*y), 1-2*(y*y+z*z)))))
        attitude = None if self.sample is None else {
            'roll_deg': self.sample.roll_deg, 'pitch_deg': self.sample.pitch_deg, 'yaw_deg': self.sample.yaw_deg,
            'observed_at_unix_ms': self.sample.attitude_observed_at_unix_ms}
        relative_height = None
        if (self.gps is not None and self.gps.altitude_m is not None and self.gps_origin_altitude_m is not None
                and self.gps.altitude_reference == self.gps_origin_reference):
            relative_height = self.gps.altitude_m-self.gps_origin_altitude_m
        return TestPoseSnapshot('waiting' if age is None else 'stale' if age >= 2 else 'receiving',
                                age, self.last_message, q, rpy, self.count, self.session_id, attitude,
                                self.acceleration, self.gps,
                                {name:self.sensor_status(name, now) for name in ('attitude', 'acceleration', 'gps')},
                                relative_height, self.gps_origin_altitude_m, self.vehicle(now))
