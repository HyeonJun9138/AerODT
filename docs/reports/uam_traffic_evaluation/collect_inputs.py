"""Freeze local design evidence for the Korean traffic evaluation study."""
from pathlib import Path
import hashlib
import json
import shutil
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from digital_twin.model_library.vertiport_layout import generate_layout
from digital_twin.model_library.route_network import network
from data.python.aerodt.data.run_logger import RunLogger

OUT = ROOT / 'data/workspace/documents/20261007_uam_traffic_evaluation'

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    inputs = OUT / 'inputs'
    inputs.mkdir(exist_ok=True)
    records = []
    for relative in ('data/workspace/simulation/vertiports.json',
                     'data/workspace/simulation/routes.json',
                     'data/workspace/logs/runs/20261007T083100Z-338f55fb/manifest.json'):
        p = ROOT / relative
        name = 'operating_snapshot.json' if p.name == 'manifest.json' else p.name
        raw = p.read_bytes()
        (inputs / name).write_bytes(raw)
        records.append({'source': relative, 'file': name, 'bytes': len(raw),
                        'sha256': hashlib.sha256(raw).hexdigest()})
    ports = json.loads((inputs/'vertiports.json').read_text(encoding='utf-8'))['vertiports']
    ports = [dict(p, layout=generate_layout(p)) for p in ports]
    source = json.loads((inputs/'routes.json').read_text(encoding='utf-8'))
    net = network(source['nodes'], source['links'], ports)
    saved = json.loads((inputs/'operating_snapshot.json').read_text(encoding='utf-8'))['metadata']
    frozen = {'ports': ports, 'network': net, 'profile': saved['profile'], 'policy': saved['policy']}
    (inputs/'frozen.json').write_text(json.dumps(frozen, ensure_ascii=False, indent=2), encoding='utf-8')
    (inputs/'saved_ulsan_schedule.csv').write_text(saved['schedule_csv'], encoding='utf-8-sig')
    code = []
    for folder in ('digital_twin/simulation', 'digital_twin/model_library', 'user_application/uam_mission', 'communication/python'):
        for p in (ROOT/folder).rglob('*.py'):
            code.append({'path': p.relative_to(ROOT).as_posix(), 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()})
    native = []
    for p in (ROOT/'project_support/build/aerodt/windows-release/bin/vehicle_models').glob('*'):
        if p.suffix in ('.dll', '.exe'):
            native.append({'path': p.relative_to(ROOT).as_posix(), 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()})
    evidence = {'sources': records, 'code': code, 'native': native, 'ports': len(ports),
                'nodes': len(net['nodes']), 'links': len(net['links'])}
    (inputs/'manifest.json').write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf-8')
    logger = RunLogger(ROOT/'data/workspace', 'uam_traffic_evaluation_inputs', evidence)
    logger.log('snapshot', 'local inputs frozen', data={'output': str(OUT), 'ports': len(ports), 'nodes': len(net['nodes'])})
    logger.finish('completed')
    print(json.dumps({'output': str(OUT), 'run': logger.run_id, 'ports': len(ports), 'nodes': len(net['nodes'])}))

if __name__ == '__main__':
    main()
