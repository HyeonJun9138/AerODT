"""Preserve a paused fleet failure and its inputs without resetting the server."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger
from data.simulation.storage_layout import operator_workspace


def read(path):
    with urlopen('http://127.0.0.1:8766/api/simulation/scenario/' + path, timeout=20) as response:
        return json.load(response)


def main():
    status, pilots = read('status'), read('pilots')
    failed = [a for a in pilots['aircraft'] if a.get('pilot_failed')]
    logger = RunLogger(ROOT / 'data/workspace', 'pilot_failure_diagnosis', {
        'status': status, 'aircraft_ids': [a['aircraft_id'] for a in failed],
        'scope': 'Read-only failure preservation; no reset, replay or restart of the active scenario.'})
    try:
        records = {'status': status, 'pilots': pilots}
        for aircraft in failed:
            aid, fid = aircraft['aircraft_id'], aircraft['flight_id']
            records[aid] = read('aircraft/' + aid)
            records[aid + '_track'] = read('aircraft/' + aid + '/track')
            records[fid] = read('flights/' + fid)
        for name, data in records.items():
            (logger.run_dir / (name + '.json')).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        source = operator_workspace(ROOT) / 'simulation'
        inputs = logger.run_dir / 'simulation_inputs'
        inputs.mkdir()
        hashes = {}
        for name in ('vertiports.json', 'routes.json', 'decision_policy.json'):
            file = source / name
            if file.is_file():
                shutil.copy2(file, inputs / name)
                hashes[name] = hashlib.sha256(file.read_bytes()).hexdigest()
        recording = source / 'scenarios' / status['date'] / status['scenario_id']
        saved = logger.run_dir / 'recording'
        saved.mkdir()
        for file in recording.iterdir():
            if file.is_file():
                shutil.copy2(file, saved / file.name)
        events = [json.loads(line) for line in (saved / 'events.jsonl').read_text(encoding='utf-8').splitlines()]
        failed_ids = {a['aircraft_id'] for a in failed}
        selected = [event for event in events if event.get('aircraft_id') in failed_ids]
        (logger.run_dir / 'failure_events.json').write_text(json.dumps(selected, ensure_ascii=False, indent=2), encoding='utf-8')
        logger.log('snapshot', 'Failed flights and inputs retained', data={'input_hashes': hashes})
        logger.finish('captured')
        print('FAILURE_RUN=' + str(logger.run_dir))
        for event in selected:
            if event['kind'] not in ('battery_sample', 'arrival_prediction_updated', 'arrival_eta_updated'):
                print(json.dumps(event, ensure_ascii=False))
    except BaseException as exc:
        logger.finish('failed', str(exc))
        raise


if __name__ == '__main__':
    main()
