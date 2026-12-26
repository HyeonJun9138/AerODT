"""Receive-only MAVLink over UDP for the isolated link test. No World or flight-control access.

Listens on one UDP port and never sends: no heartbeat, no command, no reply.
Each message it understands becomes one observation of the test entity, in
the same contract the JSON adapter fills, plus what the vehicle reports about
its own parts.
"""
import asyncio
import math
import time
from collections import deque

from communication.mavlink_wire import frames
from engine.contracts.device_observation import (AccelerationObservation, DeviceObservation, GpsObservation,
                                                 VehicleObservation)

# One vehicle is one MAVLink system id. The cap matches the JSON adapter's.
MAX_LINKS = 4
QUIET_SECONDS = 3.0
STANDARD_GRAVITY = 9.80665
ARMED = 0x80
DEGREES = 180 / math.pi


def finite(*values):
    return all(isinstance(value, (int, float)) and math.isfinite(value) for value in values)


def translate(frame, sequence, now_ms):
    """One understood message as one observation, or None when it says nothing usable."""
    f, device = frame.fields, 'mav-%d' % frame.system
    angles, acceleration, gps, readings = (None, None, None), None, None, ()
    if frame.name == 'ATTITUDE':
        if not finite(f['roll'], f['pitch'], f['yaw']) or max(abs(f['roll']), abs(f['pitch']), abs(f['yaw'])) > 2 * math.pi:
            return None
        angles = (f['roll'] * DEGREES, f['pitch'] * DEGREES, f['yaw'] * DEGREES)
        if finite(f['rollspeed'], f['pitchspeed'], f['yawspeed']):
            readings = (('rates_dps', (f['rollspeed'] * DEGREES, f['pitchspeed'] * DEGREES, f['yawspeed'] * DEGREES)),)
    elif frame.name == 'HIGHRES_IMU':
        if not finite(f['xacc'], f['yacc'], f['zacc']) or max(abs(f['xacc']), abs(f['yacc']), abs(f['zacc'])) > 10000:
            return None
        acceleration = AccelerationObservation(now_ms, f['xacc'], f['yacc'], f['zacc'], True, 'body_frd')
        if finite(f['abs_pressure'], f['temperature']) and f['abs_pressure'] > 0:
            readings = (('pressure_hpa', f['abs_pressure']), ('temperature_c', f['temperature']))
    elif frame.name == 'SCALED_IMU':
        # Thousandths of standard gravity, body FRD.
        acceleration = AccelerationObservation(now_ms, *(f[axis] * STANDARD_GRAVITY / 1000 for axis in ('xacc', 'yacc', 'zacc')),
                                               True, 'body_frd')
    elif frame.name == 'GLOBAL_POSITION_INT':
        latitude, longitude = f['lat'] / 1e7, f['lon'] / 1e7
        if not -90 <= latitude <= 90 or not -180 <= longitude <= 180 or (f['lat'] == 0 and f['lon'] == 0):
            return None
        gps = GpsObservation(now_ms, latitude, longitude, f['alt'] / 1000, 'msl', None, None)
        readings = (('relative_altitude_m', f['relative_alt'] / 1000),
                    ('velocity_ned_mps', (f['vx'] / 100, f['vy'] / 100, f['vz'] / 100)))
    elif frame.name == 'GPS_RAW_INT':
        latitude, longitude = f['lat'] / 1e7, f['lon'] / 1e7
        readings = (('gps_fix_type', f['fix_type']),
                    ('gps_satellites', None if f['satellites_visible'] == 255 else f['satellites_visible']))
        # Below a 2D fix the position is not one; the fix type and satellite count still are.
        if f['fix_type'] >= 2 and -90 <= latitude <= 90 and -180 <= longitude <= 180 and (f['lat'] or f['lon']):
            gps = GpsObservation(now_ms, latitude, longitude, f['alt'] / 1000, 'msl',
                                 f['h_acc'] / 1000 if f['h_acc'] else None, f['v_acc'] / 1000 if f['v_acc'] else None)
    elif frame.name == 'SERVO_OUTPUT_RAW':
        if f['port'] != 0:
            return None
        readings = (('output_us', tuple(f['servo%d_raw' % channel] for channel in range(1, 17))),)
    elif frame.name == 'ESC_STATUS':
        if f['index'] != 0:
            return None
        readings = (('esc_rpm', f['rpm']), ('esc_voltage_v', f['voltage']), ('esc_current_a', f['current']))
    elif frame.name == 'ACTUATOR_OUTPUT_STATUS':
        active = max(0, min(32, f['active']))
        readings = (('actuator', tuple(value if finite(value) else None for value in f['actuator'][:active])),)
    elif frame.name == 'VFR_HUD':
        if not finite(f['airspeed'], f['groundspeed'], f['alt'], f['climb']):
            return None
        readings = (('airspeed_mps', f['airspeed']), ('groundspeed_mps', f['groundspeed']), ('climb_mps', f['climb']),
                    ('altitude_m', f['alt']), ('heading_deg', f['heading']), ('throttle_pct', f['throttle']))
    elif frame.name == 'SCALED_PRESSURE':
        if not finite(f['press_abs']) or f['press_abs'] <= 0:
            return None
        readings = (('pressure_hpa', f['press_abs']), ('temperature_c', f['temperature'] / 100))
    elif frame.name == 'SYS_STATUS':
        readings = (('battery_v', None if f['voltage_battery'] == 0xFFFF else f['voltage_battery'] / 1000),
                    ('battery_a', None if f['current_battery'] < 0 else f['current_battery'] / 100),
                    ('battery_pct', None if f['battery_remaining'] < 0 else f['battery_remaining']),
                    ('load_pct', f['load'] / 10))
    elif frame.name == 'BATTERY_STATUS':
        cells = [value for value in f['voltages'] if value != 0xFFFF]
        readings = (('battery_v', sum(cells) / 1000 if cells else None),
                    ('battery_a', None if f['current_battery'] < 0 else f['current_battery'] / 100),
                    ('battery_pct', None if f['battery_remaining'] < 0 else f['battery_remaining']),
                    ('battery_temperature_c', None if f['temperature'] == 0x7FFF else f['temperature'] / 100))
    elif frame.name == 'HEARTBEAT':
        readings = (('armed', bool(f['base_mode'] & ARMED)), ('vehicle_type', f['type']), ('autopilot', f['autopilot']),
                    ('system_status', f['system_status']), ('custom_mode', f['custom_mode']))
    elif frame.name == 'EXTENDED_SYS_STATE':
        readings = (('vtol_state', f['vtol_state']), ('landed_state', f['landed_state']))
    else:
        return None
    return DeviceObservation(device, sequence, now_ms, *angles, now_ms if angles[0] is not None else None,
                             acceleration, gps, 2, VehicleObservation(now_ms, frame.name, readings))


class MavlinkUdpReceiver:
    """The same shape as the JSON adapter, so the session can hold either."""

    def __init__(self, observe, event=lambda text: None, connected=lambda device=None: None):
        self.observe, self.event, self.connected = observe, event, connected
        self.server = None
        self.port = None
        self.errors = 0
        self.systems = {}
        self.reset_statistics()

    # -- what the session reads
    @property
    def writer(self):
        """Something was heard recently. UDP has no connection to hold."""
        return self if self.devices else None

    @property
    def devices(self):
        now = time.monotonic()
        return [held['device'] for held in self.systems.values() if now - held['heard'] < QUIET_SECONDS]

    @property
    def peers(self):
        now = time.monotonic()
        return [held['peer'] for held in self.systems.values() if now - held['heard'] < QUIET_SECONDS]

    @property
    def peer(self):
        return next(iter(self.peers), None)

    def reset_statistics(self):
        self.errors = self.received_bytes = self.sequence_gaps = self.unknown = 0
        self.byte_samples = deque(maxlen=42)
        self.last_wire = None

    def record_bytes(self, count):
        self.received_bytes += count
        bucket = int(time.monotonic() * 20) / 20
        if self.byte_samples and self.byte_samples[-1][0] == bucket:
            moment, previous = self.byte_samples.pop()
            self.byte_samples.append((moment, previous + count))
        else:
            self.byte_samples.append((bucket, count))

    def bytes_per_second(self):
        now = time.monotonic()
        return sum(count for moment, count in self.byte_samples if now - moment < 2) / 2

    # -- the port
    async def start(self, host, port):
        if self.server is not None:
            raise ValueError('already_listening')
        receiver = self

        class Protocol(asyncio.DatagramProtocol):
            def datagram_received(self, data, address):
                receiver.datagram(data, address)

        self.server, _ = await asyncio.get_running_loop().create_datagram_endpoint(Protocol, local_addr=(host, port))
        self.port = self.server.get_extra_info('sockname')[1]
        self.event('UDP 수신 대기 시작')

    async def stop(self):
        self.last_wire = None
        if self.server is not None:
            self.server.close()
            self.server = None
        self.systems.clear()

    def datagram(self, data, address):
        if self.server is None:
            return
        self.record_bytes(len(data))
        counts = {}
        found = frames(data, counts)
        self.errors += counts.get('bad', 0)
        self.unknown += counts.get('unknown', 0)
        if counts.get('bad'):
            self.event('MAVLink 프레임 오류')
        now, now_ms = time.monotonic(), int(time.time() * 1000)
        for frame in found:
            held = self.systems.get(frame.system)
            if held is None:
                if len(self.systems) >= MAX_LINKS:
                    self.event(f'연결 한도 {MAX_LINKS}대 초과: 새 기체 무시')
                    continue
                held = self.systems[frame.system] = {'device': 'mav-%d' % frame.system, 'peer': '%s:%s' % address[:2],
                                                     'heard': now, 'last': {}, 'count': 0}
                self.event(f'MAVLink 기체 수신, system {frame.system}')
                self.connected(held['device'])
            elif now - held['heard'] >= QUIET_SECONDS:
                self.event(f'MAVLink 기체 다시 수신, system {frame.system}')
            held['heard'], held['peer'] = now, '%s:%s' % address[:2]
            # Each component numbers its own frames, 0 to 255 and round again.
            previous = held['last'].get(frame.component)
            if previous is not None:
                self.sequence_gaps += (frame.sequence - previous - 1) % 256
            held['last'][frame.component] = frame.sequence
            if frame.name is None:
                continue
            held['count'] += 1
            sample = translate(frame, held['count'], now_ms)
            if sample is None:
                continue
            self.last_wire = '%s %s' % (frame.name, frame.fields)
            self.observe(sample)
