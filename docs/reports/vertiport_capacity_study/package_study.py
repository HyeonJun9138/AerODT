"""Package reviewed research outputs without unrelated repository data."""
from pathlib import Path
import hashlib
import json
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / 'data/workspace/documents/20261007_vertiport_capacity'
SOURCE = Path(__file__).resolve().parent
QA = OUT / 'qa'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    review = json.loads((QA / 'visual_review.json').read_text(encoding='utf-8'))
    content = json.loads((QA / 'content_validation.json').read_text(encoding='utf-8'))
    assert review['status'] == 'passed'
    assert review['pages_reviewed'] == list(range(1, 27))
    for fmt in ('docx', 'pdf'):
        digest = sha((OUT / f'vertiport_capacity_report_20261007.{fmt}').read_bytes())
        assert digest == review[f'{fmt}_sha256'] == content[f'{fmt}_sha256']
    content['visual_review'] = 'passed; see visual_review.json'
    (QA / 'content_validation.json').write_text(
        json.dumps(content, ensure_ascii=False, indent=2), encoding='utf-8')

    files = [OUT / f'vertiport_capacity_report_20261007.{fmt}' for fmt in ('docx', 'pdf')]
    files += sorted((OUT / 'figures').glob('*.png'))
    files += sorted((OUT / 'figures').glob('*.svg'))
    files += sorted((OUT / 'data').glob('*.csv'))
    files += [OUT / n for n in ('experiment.json', 'summary.json', 'model_validation.json', 'sources.json')]
    files += [QA / n for n in ('content_validation.json', 'visual_review.json')]
    files += [SOURCE / n for n in ('capacity_model.py', 'plot_study.py', 'build_report.py', 'package_study.py', 'readme.txt')]
    assert len(set(files)) == len(files)
    entries = [(p.relative_to(ROOT).as_posix(), p.read_bytes()) for p in files]
    entries.append(('readme.txt', (SOURCE / 'readme.txt').read_bytes()))
    manifest = {
        'date': '2026-10-07',
        'classification': 'analyst_assumption_reservation_model_not_flight_validation',
        'files': [{'path': n, 'bytes': len(b), 'sha256': sha(b)} for n, b in entries],
    }
    archive = OUT / 'vertiport_capacity_figures_data_code.zip'
    with ZipFile(archive, 'w', compression=ZIP_DEFLATED, compresslevel=6) as z:
        for name, data in entries:
            z.writestr(name, data)
        z.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2))
    with ZipFile(archive) as z:
        assert z.testzip() is None
        reread = json.loads(z.read('manifest.json'))
        assert len(z.namelist()) == len(entries) + 1
        for row in reread['files']:
            data = z.read(row['path'])
            assert len(data) == row['bytes'] and sha(data) == row['sha256']
    result = {
        'status': 'passed', 'archive': archive.name,
        'archive_bytes': archive.stat().st_size,
        'archive_sha256': sha(archive.read_bytes()),
        'payload_files': len(entries), 'manifest_files': len(manifest['files']),
        'crc_and_every_manifest_hash_verified': True,
    }
    (QA / 'package_validation.json').write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
