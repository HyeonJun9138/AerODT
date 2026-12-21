"""AeroDT P2D reference sender, protocol v1. Python 3.9+, standard library only.

A small server that the Digital Twin can be pointed at. It answers the two
requests the Twin makes of an operations source and reports a handful of
aircraft shuttling between two points over Seoul, so that a new source can be
written against a working one:

    python reference_sender.py --host 0.0.0.0 --port 8770 --aircraft 6

Then enter this computer's address and the port in OperationalTwin. The Twin
asks; this server never calls the Twin. Replace `Fleet.state` with real
observations to report a real aircraft. See p2d_sender_api_v1.md.
"""
import argparse
import json
import math
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

ENDS = (('YEOUIDO', 37.5259, 126.9270), ('JAMSIL', 37.5126, 127.1026))
CRUISE_ALTITUDE_M = 450.0
SPEED_MPS = 45.0
EARTH_M_PER_DEG = 111320.0


def _leg_length_m():
    (_, lat0, lon0), (_, lat1, lon1) = ENDS
    north = (lat1 - lat0) * EARTH_M_PER_DEG
    east = (lon1 - lon0) * EARTH_M_PER_DEG * math.cos(math.radians((lat0 + lat1) / 2))
    return math.hypot(north, east), math.degrees(math.atan2(east, north)) % 360


LEG_M, BEARING_DEG = _leg_length_m()
LEG_SECONDS = LEG_M / SPEED_MPS


class Fleet:
    """What is reported. Holds no history: every answer is the present moment."""

    def __init__(self, count=6, started=None):
        self.count = max(1, min(64, int(count)))
        self.started = time.time() if started is None else float(started)
        # A new process id tells the Twin this is a new run: it starts its records over.
        self.process_id = 'refsender-%d' % int(self.started)
        self.sequence = 0
        self.lock = threading.Lock()

    def state(self, index, now):
        """Where aircraft `index` is at `now`. The only part a real source replaces."""
        along = (now - self.started) + index * LEG_SECONDS * 2 / self.count
        leg = int(along // LEG_SECONDS)
        fraction = (along % LEG_SECONDS) / LEG_SECONDS
        outbound = leg % 2 == 0
        origin, destination = (ENDS[0], ENDS[1]) if outbound else (ENDS[1], ENDS[0])
        heading = BEARING_DEG if outbound else (BEARING_DEG + 180) % 360
        return {
            'leg': leg, 'leg_started_at': max(self.started, self.started + leg * LEG_SECONDS - index * LEG_SECONDS * 2 / self.count),
            'origin': origin, 'destination': destination, 'heading_deg': heading,
            'latitude_deg': origin[1] + (destination[1] - origin[1]) * fraction,
            'longitude_deg': origin[2] + (destination[2] - origin[2]) * fraction,
            'altitude_m': CRUISE_ALTITUDE_M + 20.0 * index,
            'velocity_ned_mps': [SPEED_MPS * math.cos(math.radians(heading)), SPEED_MPS * math.sin(math.radians(heading)), 0.0],
        }

    def packet(self, index, now, sequence):
        state = self.state(index, now)
        aircraft_id = 'REF%03d' % (index + 1)

        def sensor(name, hz, frame, values, uncertainty):
            return {'sensor_id': name, 'sample_time': now, 'sequence': sequence, 'nominal_hz': hz,
                    'frame': frame, 'values': values, 'uncertainty': uncertainty}

        start = [state['origin'][1], state['origin'][2], state['altitude_m']]
        end = [state['destination'][1], state['destination'][2], state['altitude_m']]
        return {
            'schema_version': 1, 'message_type': 'aerodt.uam.sensor_packet', 'provenance': 'physical_emulation',
            'process_id': self.process_id, 'source_started_at': self.started,
            'aircraft_id': aircraft_id, 'name': aircraft_id,
            'mission_id': '%s-L%04d' % (aircraft_id, state['leg']), 'mission_started_at': state['leg_started_at'],
            'sequence': sequence, 'sent_time': now,
            'sensors': {
                'gnss': sensor('gnss', 10, 'WGS84_ellipsoid/NED', {
                    'latitude_deg': state['latitude_deg'], 'longitude_deg': state['longitude_deg'],
                    'altitude_ellipsoid_m': state['altitude_m'], 'velocity_ned_mps': state['velocity_ned_mps'],
                    'fix_type': 3, 'satellites': 18,
                }, {'position_variance_ned_m2': [1.0, 1.0, 2.25], 'velocity_variance_m2ps2': [0.04, 0.04, 0.04]}),
                'ahrs': sensor('ahrs', 10, 'body_FRD_to_NED', {
                    'heading_deg': state['heading_deg'], 'pitch_deg': 0.0, 'roll_deg': 0.0,
                }, {'attitude_variance_deg2': [0.25, 0.25, 0.25]}),
                'barometer': sensor('barometer', 10, 'WGS84_ellipsoid_calibrated', {
                    'altitude_ellipsoid_m': state['altitude_m'],
                    'pressure_pa': 101325 * (1 - state['altitude_m'] / 44330) ** 5.255,
                }, {'altitude_variance_m2': 1.0}),
                'vehicle': sensor('vehicle', 10, 'vehicle_report', {
                    'flight_phase': 'cruise', 'tilt_deg': 0.0, 'rotor_radps': 220.0, 'grounded': False,
                }, {}),
            },
            'samples': [],
            'intent': {'phase': 'cruise', 'target_index': 0, 'policy': {},
                       'waypoints': [{'start': start, 'end': end, 'speed_mps': SPEED_MPS, 'phase': 'cruise'}]},
            'route': {'origin': state['origin'][0], 'destination': state['destination'][0]},
        }

    def status(self, now=None):
        return {'schema_version': 1, 'process_id': self.process_id, 'server_time': time.time() if now is None else now,
                'status': 'running', 'telemetry_shards': 1}

    def telemetry(self, after=0, process='', now=None):
        """The newest packet of every aircraft. `after` is honoured only for this run's own process id."""
        now = time.time() if now is None else now
        with self.lock:
            oldest = self.sequence + 1
            packets = []
            for index in range(self.count):
                self.sequence += 1
                packets.append(self.packet(index, now, self.sequence))
            return {'schema_version': 1, 'packets': packets, 'shard': 0, 'shards': 1, 'coalesced_packets': 0,
                    'delivery': 'latest', 'has_more': False, 'oldest_sequence': oldest, 'latest_sequence': self.sequence,
                    'process_id': self.process_id, 'server_time': now}


def make_handler(fleet):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def answer(self, code, body):
            raw = json.dumps(body, allow_nan=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(raw)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            url = urlsplit(self.path)
            query = {key: values[-1] for key, values in parse_qs(url.query).items()}
            try:
                if url.path == '/api/v1/status':
                    self.answer(200, fleet.status())
                elif url.path == '/api/v1/telemetry':
                    if query.get('shards', '1') != '1':
                        self.answer(422, {'error': 'invalid telemetry shard'})
                    else:
                        self.answer(200, fleet.telemetry(int(query.get('after', 0)), query.get('process', '')))
                elif url.path == '/api/v1/operations':
                    self.answer(200, {'schema_version': 1, 'available': False})
                else:
                    self.answer(404, {'error': 'not_found'})
            except ValueError:
                self.answer(422, {'error': 'invalid request'})

        def log_message(self, *_):
            pass

    return Handler


def main():
    parser = argparse.ArgumentParser(description='AeroDT P2D reference sender (protocol v1)')
    parser.add_argument('--host', default='127.0.0.1', help='address to listen on; 0.0.0.0 for every interface')
    parser.add_argument('--port', type=int, default=8770)
    parser.add_argument('--aircraft', type=int, default=6)
    args = parser.parse_args()
    fleet = Fleet(args.aircraft)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(fleet))
    print('P2D reference sender %s · %d aircraft · http://%s:%d' % (fleet.process_id, fleet.count, args.host, args.port))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
