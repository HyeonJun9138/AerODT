"""The link test hearing a vehicle over MAVLink: frames, what each message says,
and the parts the test reads them as. Receive only: nothing is ever sent back."""
import asyncio
import socket

import pytest

from communication.mavlink_udp import MavlinkUdpReceiver, translate
from communication.mavlink_wire import BY_NAME, MESSAGES, frames, pack
from digital_twin.runtime.twinning_test import TwinningTestRuntime
from user_application.apps.web_dashboard.twinning_test import TwinningTestSession

# CRC_EXTRA as published for the common dialect. A layout written wrongly here hashes to something else.
PUBLISHED = {'HEARTBEAT': 50, 'SYS_STATUS': 124, 'GPS_RAW_INT': 24, 'SCALED_IMU': 170, 'SCALED_PRESSURE': 115,
             'ATTITUDE': 39, 'GLOBAL_POSITION_INT': 104, 'SERVO_OUTPUT_RAW': 222, 'VFR_HUD': 20, 'HIGHRES_IMU': 93,
             'BATTERY_STATUS': 154, 'EXTENDED_SYS_STATE': 130, 'ESC_STATUS': 10, 'ACTUATOR_OUTPUT_STATUS': 251}


def test_every_layout_hashes_to_its_published_checksum_seed():
    assert {message.name: message.crc_extra for message in MESSAGES.values()} == PUBLISHED
    # Base payload sizes as published; the two with extensions read further when they are sent.
    assert {name: BY_NAME[name].size for name in ('HEARTBEAT', 'ATTITUDE', 'GLOBAL_POSITION_INT', 'VFR_HUD', 'ESC_STATUS')} == {
        'HEARTBEAT': 9, 'ATTITUDE': 28, 'GLOBAL_POSITION_INT': 28, 'VFR_HUD': 20, 'ESC_STATUS': 57}
    assert BY_NAME['SERVO_OUTPUT_RAW'].size == 21 + 16 and BY_NAME['GPS_RAW_INT'].size == 30 + 22


def test_frames_of_both_versions_are_read_and_a_damaged_one_is_not():
    both = pack('ATTITUDE', sequence=7, roll=.5, pitch=-.25, yaw=1.) + pack('ATTITUDE', version=1, sequence=8, system=3, roll=.1)
    first, second = frames(both)
    assert (first.name, first.sequence, first.system) == ('ATTITUDE', 7, 1)
    assert first.fields['roll'] == pytest.approx(.5) and first.fields['pitch'] == pytest.approx(-.25)
    assert (second.sequence, second.system) == (8, 3) and second.fields['roll'] == pytest.approx(.1)
    damaged = bytearray(pack('ATTITUDE', roll=.5))
    damaged[12] ^= 0xFF
    counts = {}
    assert frames(bytes(damaged), counts) == [] and counts == {'bad': 1}
    # Noise before a frame, and a frame cut off by the end of the datagram.
    counts = {}
    found = frames(b'\x00\x17' + pack('HEARTBEAT', base_mode=0x80) + pack('ATTITUDE')[:9], counts)
    assert [frame.name for frame in found] == ['HEARTBEAT'] and counts.get('bad') == 1


def test_trailing_zeros_extensions_signatures_and_other_messages():
    # v2 drops trailing zero bytes; the reader puts them back.
    short = pack('GLOBAL_POSITION_INT', lat=375_000_000, lon=1_270_000_000)
    assert short[1] < BY_NAME['GLOBAL_POSITION_INT'].size
    assert frames(short)[0].fields['hdg'] == 0
    outputs = frames(pack('SERVO_OUTPUT_RAW', servo1_raw=1100, servo10_raw=1700))[0].fields
    assert outputs['servo1_raw'] == 1100 and outputs['servo10_raw'] == 1700 and outputs['servo16_raw'] == 0
    old = frames(pack('SERVO_OUTPUT_RAW', version=1, servo8_raw=1500)[:6 + 21] + b'')  # a v1 sender has no extensions
    assert old == []  # cut frame: its checksum bytes are gone
    whole_v1 = pack('SERVO_OUTPUT_RAW', version=1, servo8_raw=1500)
    assert frames(whole_v1)[0].fields['servo8_raw'] == 1500
    # A signed frame carries 13 more bytes, which are stepped over, not trusted.
    signed = bytearray(pack('HEARTBEAT', sequence=4))
    signed[2] = 0x01
    from communication.mavlink_wire import x25
    crc = x25(bytes((BY_NAME['HEARTBEAT'].crc_extra,)), x25(bytes(signed[1:-2])))
    signed[-2:] = crc.to_bytes(2, 'little')
    follow = frames(bytes(signed) + bytes(13) + pack('ATTITUDE', sequence=5))
    assert [frame.name for frame in follow] == ['HEARTBEAT', 'ATTITUDE']
    # A message outside the list is counted and keeps its place in the sequence, with nothing read from it.
    counts = {}
    other = frames(b'\xfd\x02\x00\x00\x09\x01\x01\x10\x27\x00ab\x00\x00', counts)
    assert counts == {'unknown': 1} and (other[0].name, other[0].fields, other[0].sequence) == (None, None, 9)
    # An incompatibility flag this reader does not know makes the frame unreadable.
    flagged = bytearray(pack('HEARTBEAT'))
    flagged[2] = 0x02
    assert frames(bytes(flagged)) == []


def one(name, at_ms=1_800_000_000_000, **values):
    return translate(frames(pack(name, **values))[0], 1, at_ms)


def test_each_message_becomes_an_observation_in_the_tests_own_units():
    attitude = one('ATTITUDE', roll=.5235988, pitch=-.1745329, yaw=3.1415927, rollspeed=.1)
    assert (attitude.roll_deg, attitude.pitch_deg, attitude.yaw_deg) == pytest.approx((30, -10, 180), abs=1e-3)
    assert attitude.device_id == 'mav-1' and attitude.vehicle.group == 'ATTITUDE'
    assert dict(attitude.vehicle.readings)['rates_dps'][0] == pytest.approx(5.7296, abs=1e-3)
    assert one('ATTITUDE', roll=float('nan')) is None and one('ATTITUDE', roll=50.) is None
    imu = one('HIGHRES_IMU', xacc=.2, yacc=-.1, zacc=-9.8, abs_pressure=1003.2, temperature=21.5)
    assert (imu.acceleration.z_mps2, imu.acceleration.includes_gravity, imu.acceleration.frame) == (pytest.approx(-9.8), True, 'body_frd')
    assert imu.roll_deg is None and dict(imu.vehicle.readings)['pressure_hpa'] == pytest.approx(1003.2)
    assert one('SCALED_IMU', zacc=-1000).acceleration.z_mps2 == pytest.approx(-9.80665)
    position = one('GLOBAL_POSITION_INT', lat=375_435_000, lon=1_270_770_000, alt=123_400, relative_alt=45_000, vx=1234)
    assert (position.gps.latitude_deg, position.gps.longitude_deg) == pytest.approx((37.5435, 127.077))
    assert (position.gps.altitude_m, position.gps.altitude_reference, position.gps.horizontal_accuracy_m) == (pytest.approx(123.4), 'msl', None)
    assert dict(position.vehicle.readings)['relative_altitude_m'] == pytest.approx(45)
    assert one('GLOBAL_POSITION_INT') is None, 'zero latitude and longitude is no position'
    searching = one('GPS_RAW_INT', fix_type=1, satellites_visible=4, lat=375_000_000, lon=1_270_000_000)
    assert searching.gps is None and dict(searching.vehicle.readings) == {'gps_fix_type': 1, 'gps_satellites': 4}
    fixed = one('GPS_RAW_INT', fix_type=3, satellites_visible=14, lat=375_000_000, lon=1_270_000_000, alt=80_000, h_acc=1500, v_acc=2500)
    assert (fixed.gps.horizontal_accuracy_m, fixed.gps.vertical_accuracy_m) == (1.5, 2.5)


def test_what_the_vehicle_says_about_its_parts_is_carried_raw():
    outputs = dict(one('SERVO_OUTPUT_RAW', servo1_raw=1400, servo5_raw=1500, servo7_raw=1750).vehicle.readings)['output_us']
    assert len(outputs) == 16 and (outputs[0], outputs[4], outputs[6]) == (1400, 1500, 1750)
    assert one('SERVO_OUTPUT_RAW', port=1, servo1_raw=1400) is None, 'only the main outputs are the airframe'
    esc = dict(one('ESC_STATUS', rpm=(2100, 2110, 1800, 1790), voltage=(48., 48., 47.9, 47.9), current=(30., 31., 20., 21.)).vehicle.readings)
    assert esc['esc_rpm'] == (2100, 2110, 1800, 1790) and esc['esc_current_a'][1] == pytest.approx(31)
    assert one('ESC_STATUS', index=4) is None
    hud = dict(one('VFR_HUD', airspeed=31.5, groundspeed=30., alt=310., climb=-1.5, heading=270, throttle=62).vehicle.readings)
    assert (hud['airspeed_mps'], hud['climb_mps'], hud['heading_deg'], hud['throttle_pct']) == (pytest.approx(31.5), pytest.approx(-1.5), 270, 62)
    battery = dict(one('SYS_STATUS', voltage_battery=47_800, current_battery=5250, battery_remaining=81, load=350).vehicle.readings)
    assert battery == {'battery_v': pytest.approx(47.8), 'battery_a': pytest.approx(52.5), 'battery_pct': 81, 'load_pct': 35.0}
    unknown = dict(one('SYS_STATUS', voltage_battery=0xFFFF, current_battery=-1, battery_remaining=-1).vehicle.readings)
    assert (unknown['battery_v'], unknown['battery_a'], unknown['battery_pct']) == (None, None, None), 'not known is not zero'
    heartbeat = dict(one('HEARTBEAT', base_mode=0x80 | 0x01, type=21, system_status=4).vehicle.readings)
    assert heartbeat['armed'] is True and heartbeat['vehicle_type'] == 21
    assert dict(one('EXTENDED_SYS_STATE', vtol_state=3, landed_state=2).vehicle.readings) == {'vtol_state': 3, 'landed_state': 2}
    assert dict(one('ACTUATOR_OUTPUT_STATUS', active=3, actuator=(.5, -.25, 1.) + (0.,) * 29).vehicle.readings)['actuator'] == (.5, -.25, 1.)


def test_the_test_reads_outputs_as_rotors_tilt_and_surfaces():
    runtime = TwinningTestRuntime()
    assert runtime.snapshot(0).vehicle is None, 'a sender that reports no parts has none'
    runtime.observe(one('SERVO_OUTPUT_RAW', servo1_raw=1400, servo2_raw=1400, servo3_raw=1900, servo4_raw=2100,
                        servo5_raw=1000, servo6_raw=2000, servo7_raw=1500, servo8_raw=1750, servo9_raw=1000, servo10_raw=2400), 10.)
    runtime.observe(one('ESC_STATUS', rpm=(2100, 2110, 1800, 1790)), 10.)
    runtime.observe(one('VFR_HUD', airspeed=31.5, groundspeed=30., alt=310., climb=1.), 10.)
    vehicle = runtime.snapshot(10.5).vehicle
    assert [(r['id'], r['rpm'], r['command_pct']) for r in vehicle['rotors']] == [
        ('FL', 2100, 40.0), ('FR', 2110, 40.0), ('RL', 1800, 90.0), ('RR', 1790, 100.0)]
    assert [(t['id'], t['deg']) for t in vehicle['tilt']] == [('L', 0.0), ('R', 90.0)]
    assert [(s['id'], s['deg']) for s in vehicle['surfaces']] == [
        ('aileron_l', 0.0), ('aileron_r', 10.0), ('ruddervator_l', -20.0), ('ruddervator_r', 20.0)]
    assert vehicle['air']['airspeed_mps'] == pytest.approx(31.5) and vehicle['power']['battery_v'] is None
    assert vehicle['groups']['SERVO_OUTPUT_RAW'] == {'status': 'receiving', 'age_seconds': .5, 'count': 1, 'hz': 0.}
    # A message that goes quiet stops being the present: its readings are no longer shown as current.
    runtime.observe(one('ESC_STATUS', rpm=(2200, 2200, 1900, 1900)), 13.4)
    later = runtime.snapshot(13.5).vehicle
    assert later['groups']['SERVO_OUTPUT_RAW']['status'] == 'stale' and later['groups']['ESC_STATUS']['status'] == 'receiving'
    assert [r['rpm'] for r in later['rotors']] == [2200, 2200, 1900, 1900]
    assert all(r['command_pct'] is None for r in later['rotors']) and later['tilt'][0]['deg'] is None
    # An unused channel (0) is not an angle.
    spare = TwinningTestRuntime()
    spare.observe(one('SERVO_OUTPUT_RAW', servo1_raw=1500), 1.)
    assert spare.snapshot(1.).vehicle['tilt'][0] == {'output_us': None, 'deg': None, 'id': 'L'}
    # How often a message arrives is counted over the last two seconds.
    paced = TwinningTestRuntime()
    for step in range(21):
        paced.observe(one('ATTITUDE', at_ms=1_800_000_000_000 + step * 50, roll=.01 * step), 100 + step * .05)
    assert paced.snapshot(101.).vehicle['groups']['ATTITUDE']['hz'] == pytest.approx(20)
    assert paced.snapshot(101.).attitude['roll_deg'] == pytest.approx(.2 * 57.29578, abs=1e-3)


def free_udp_port():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def test_the_session_listens_on_udp_hears_a_vehicle_and_never_answers():
    catalog = lambda: {'assets': [{'asset_id': 'kp2a', 'kind': 'aircraft', 'uri': '/visual-assets/kp2a/model.glb'}]}

    async def run():
        session = TwinningTestSession(catalog)
        port = free_udp_port()
        with pytest.raises(ValueError, match='unknown_transport'):
            await session.start({'host': '127.0.0.1', 'port': port, 'asset_id': 'kp2a', 'transport': 'serial'})
        status = await session.start({'host': '127.0.0.1', 'port': port, 'asset_id': 'kp2a', 'transport': 'mavlink_udp'})
        assert (status['enabled'], status['connected'], status['transport'], status['port']) == (True, False, 'mavlink_udp', port)
        assert isinstance(session.receiver, MavlinkUdpReceiver)
        sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sender.bind(('127.0.0.1', 0))
        sender.settimeout(.2)
        try:
            for sequence in range(12):
                sender.sendto(pack('HEARTBEAT', sequence=sequence * 4, base_mode=0x80, type=21)
                              + pack('ATTITUDE', sequence=sequence * 4 + 1, roll=.2, pitch=.1, yaw=-1.)
                              + pack('SERVO_OUTPUT_RAW', sequence=sequence * 4 + 2, servo1_raw=1600, servo5_raw=1500)
                              + pack('ESC_STATUS', sequence=sequence * 4 + 3, rpm=(2000, 2000, 1500, 1500)), ('127.0.0.1', port))
                await asyncio.sleep(.02)
            status = session.status()
            assert status['connected'] and status['status'] == 'receiving' and status['selected_device'] == 'mav-1'
            assert status['attitude']['roll_deg'] == pytest.approx(11.459, abs=1e-2)
            assert status['sensors']['attitude']['status'] == 'receiving' and status['sensors']['gps']['status'] == 'waiting'
            assert status['vehicle']['rotors'][0] == {'id': 'FL', 'rpm': 2000, 'output_us': 1600, 'command_pct': 60.0,
                                                      'voltage_v': 0.0, 'current_a': 0.0}
            assert status['vehicle']['tilt'][0]['deg'] == pytest.approx(45) and status['vehicle']['system']['armed'] is True
            assert set(status['vehicle']['groups']) == {'HEARTBEAT', 'ATTITUDE', 'SERVO_OUTPUT_RAW', 'ESC_STATUS'}
            assert status['count'] == 48 and status['errors'] == 0 and status['sequence_gaps'] == 0
            assert status['received_bytes'] > 0 and status['peer'].startswith('127.0.0.1:')
            # A missing frame is noticed by its sequence number; a damaged one is counted and nothing is taken from it.
            sender.sendto(pack('ATTITUDE', sequence=50, roll=.3), ('127.0.0.1', port))
            sender.sendto(pack('ATTITUDE', sequence=51, roll=.9)[:-1] + b'\x00', ('127.0.0.1', port))
            await asyncio.sleep(.05)
            status = session.status()
            assert status['sequence_gaps'] == 2 and status['errors'] == 1
            assert status['attitude']['roll_deg'] == pytest.approx(17.189, abs=1e-2)
            with pytest.raises(socket.timeout):
                sender.recvfrom(64)  # receive only: the vehicle is never sent anything
            status = await asyncio.wait_for(session.stop(), 2)
            assert status['enabled'] is False and status['vehicle'] is None
            # The JSON adapter is still there to go back to.
            status = await session.start({'host': '127.0.0.1', 'port': port, 'asset_id': 'kp2a'})
            assert status['transport'] == 'jsonl_tcp' and not isinstance(session.receiver, MavlinkUdpReceiver)
            await asyncio.wait_for(session.stop(), 2)
        finally:
            sender.close()
    asyncio.run(run())
