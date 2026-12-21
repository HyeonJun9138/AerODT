"""Freeze a historical Seoul run and retain the earlier Word design authority."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, shutil, sys, zipfile

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / 'data/workspace/documents/20261009_seoul_run_report'
SCENARIO = 'f7b650d57a75de67-525e41'
sys.path.insert(0, str(ROOT))
from data.python.aerodt.data.run_logger import RunLogger

def main():
    inputs = OUT / 'inputs'
    if (inputs / 'manifest.json').exists():
        raise FileExistsError('Frozen evidence already exists; do not replace it.')
    for folder in ['inputs/recording', 'inputs/proximity', 'tables', 'figures', 'qa/template']:
        (OUT / folder).mkdir(parents=True, exist_ok=True)
    logger = RunLogger(ROOT / 'data/workspace', 'seoul_report_collection',
        {'scenario_id': SCENARIO, 'mode': 'historical_read_only'})
    records = []
    def copy(src, name):
        dst = inputs / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256()
        with src.open('rb') as a, dst.open('wb') as b:
            while chunk := a.read(4 * 1024 * 1024):
                b.write(chunk); digest.update(chunk)
        records.append({'source': src.relative_to(ROOT).as_posix(), 'file': name,
            'bytes': dst.stat().st_size, 'sha256': digest.hexdigest()})
    for src in (ROOT / 'data/workspace/simulation/scenarios' / SCENARIO).iterdir():
        if src.is_file(): copy(src, 'recording/' + src.name)
    for src in (ROOT / 'data/workspace/logs/runs/20260928T160128Z-ae4a0886').iterdir():
        if src.is_file(): copy(src, 'proximity/' + src.name)
    for name in ['vertiports.json', 'routes.json']:
        copy(ROOT / 'data/workspace/simulation' / name, 'current_' + name)
    archive = ROOT / 'data/workspace/design_report_review/reports/design/644382b2508b42f68d1f9efb5fbe02a2/figures_and_data.zip'
    with zipfile.ZipFile(archive) as z:
        for member in ['data/snapshot.json', 'data/vertiports.csv', 'data/waypoints.csv',
                       'data/fato_endpoints.csv', 'data/links.csv', 'data/facility_coordinates.csv']:
            dst = inputs / 'design' / Path(member).name
            dst.parent.mkdir(exist_ok=True)
            raw = z.read(member); dst.write_bytes(raw)
            records.append({'source': archive.relative_to(ROOT).as_posix() + '::' + member,
                'file': dst.relative_to(inputs).as_posix(), 'bytes': len(raw),
                'sha256': hashlib.sha256(raw).hexdigest()})
        snap = json.loads(z.read('data/snapshot.json'))
        for i, port in enumerate(snap['ports'][:18], 1):
            assert port['id'] == f'VP{i:03}'
            for suffix, ext in [('', 'png'), ('_3d', 'png'), ('_layout', 'png'), ('_layout', 'svg')]:
                member = f'figures/figure_{i:03}{suffix}.{ext}'
                raw = z.read(member); dst = OUT / 'figures' / (port['id'].lower() + suffix + '.' + ext)
                dst.write_bytes(raw)
                records.append({'source': archive.relative_to(ROOT).as_posix() + '::' + member,
                    'file': '../figures/' + dst.name, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()})
    ref = ROOT / 'data/workspace/documents/20261008_ulsan_run_report/ulsan_operation_evaluation_report_20261008.docx'
    shutil.copy2(ref, OUT / 'qa/template/reference.docx')
    manifest = {'scenario_id': SCENARIO, 'captured_utc': datetime.now(timezone.utc).isoformat(),
        'collection_run_id': logger.run_id, 'source_run_state': 'historical_saved_files',
        'no_simulation_controls': True, 'files': records,
        'template': {'source': str(ref), 'sha256': hashlib.sha256(ref.read_bytes()).hexdigest()}}
    (inputs / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    logger.log('snapshot', 'Historical Seoul inputs frozen', data={'files': len(records), 'output': str(OUT)})
    logger.finish('completed')
    print(json.dumps({'files': len(records), 'run_id': logger.run_id, 'output': str(OUT)}))

if __name__ == '__main__': main()
