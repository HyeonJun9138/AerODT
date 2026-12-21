"""The kit handed to whoever writes an operations source: its example packet and its
reference sender have to be accepted by the same code the Twin receives with."""
import asyncio
import importlib.util
import json
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

import httpx

from communication.external.physical_uam import fetch_packets, sample_clock, validate_packet
from data.ingestion.uam_sensor_records import UamSensorRecords
from digital_twin.live_twin.domains.uam.sensor_fusion import estimate

KIT = Path(__file__).resolve().parents[3] / 'user_application/web/domains/uam/operational_twin/sender_kit'


def reference_sender():
    spec = importlib.util.spec_from_file_location('p2d_reference_sender', KIT / 'reference_sender.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_example_packet_is_one_the_twin_accepts():
    packet = json.loads((KIT / 'sensor_packet_example_v1.json').read_text(encoding='utf-8'))
    assert validate_packet(packet, packet['sent_time']) is packet
    assert set(packet['sensors']) == {'gnss', 'ahrs', 'barometer', 'vehicle'}
    # The example is what the reference sender reports, so the two cannot drift apart.
    fleet = reference_sender().Fleet(1, started=packet['source_started_at'])
    assert fleet.telemetry(now=packet['sent_time'])['packets'][0] == packet


def test_the_reference_sender_is_received_and_estimated_like_any_source():
    sender = reference_sender()
    fleet = sender.Fleet(4, started=1_800_000_000.0)
    records = UamSensorRecords()
    entities = {}
    for step in range(1, 40):
        now = fleet.started + step * 0.1
        batch = fleet.telemetry(after=records.sequence, process=records.process, now=now)
        assert batch['schema_version'] == 1 and batch['latest_sequence'] == batch['packets'][-1]['sequence']
        for packet in batch['packets']:
            validate_packet(packet, now)
            assert records.register(packet, now), 'every packet is new'
        for key, record in records.read():
            entity = estimate(record, now, entities.get(key))
            assert entity is not None
            entities[key] = entity
    assert records.counters()['accepted'] == 39 * 4
    assert records.counters()['missing_packets'] == 0 and records.counters()['rejected'] == 0
    assert sorted(entities) == ['physical:REF001', 'physical:REF002', 'physical:REF003', 'physical:REF004']
    first = entities['physical:REF001']
    assert 37.4 < first.latitude_deg < 37.6 and 126.8 < first.longitude_deg < 127.2 and first.flight_phase == 'cruise'


def test_a_leg_that_ends_begins_a_new_mission_inside_the_same_run():
    sender = reference_sender()
    fleet = sender.Fleet(1, started=1_800_000_000.0)
    before = fleet.telemetry(now=fleet.started + sender.LEG_SECONDS - 1)['packets'][0]
    after = fleet.telemetry(now=fleet.started + sender.LEG_SECONDS + 1)['packets'][0]
    assert before['mission_id'] != after['mission_id'] and before['process_id'] == after['process_id']
    assert before['route'] == {'origin': 'YEOUIDO', 'destination': 'JAMSIL'}
    assert after['route'] == {'origin': 'JAMSIL', 'destination': 'YEOUIDO'}
    for packet in (before, after):
        validate_packet(packet, packet['sent_time'])
        assert packet['source_started_at'] <= packet['mission_started_at'] <= packet['sent_time']


def test_it_answers_over_http_the_two_requests_the_twin_makes():
    sender = reference_sender()
    fleet = sender.Fleet(3)
    server = ThreadingHTTPServer(('127.0.0.1', 0), sender.make_handler(fleet))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = 'http://127.0.0.1:%d' % server.server_address[1]

    async def run():
        async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
            body = await fetch_packets(client, url)
            assert len(body['packets']) == 3 and body['process_id'] == fleet.process_id
            clock = await sample_clock(client, url, fleet.process_id)
            assert abs(clock['received'] - clock['source_time']) < 5 and clock['telemetry_shards'] == 1
            assert (await client.get(url + '/api/v1/operations')).json() == {'schema_version': 1, 'available': False}
            assert (await client.get(url + '/api/v1/telemetry', params={'shards': 4, 'shard': 0})).status_code == 422
            assert (await client.get(url + '/nothing')).status_code == 404
    try:
        asyncio.run(run())
    finally:
        server.shutdown()
        server.server_close()
        thread.join(2)
