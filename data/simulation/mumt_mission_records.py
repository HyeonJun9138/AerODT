"""Saved MUMT mission plans: one folder per plan holding its 0201, 0203 and TargetInfo documents,
named as DSS_KU named them (`0201_<name>.json`, ...), so a folder copied from DSS_KU's
`Logs/GeneratedScenario` opens here and one saved here opens there.

Plans the user saves live under the workspace; the examples shipped with the program are read
only. Package IDs count on from the highest one saved, as DSS_KU's planning screen did.
"""
import json
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

DOCUMENTS = ('0201', '0203', 'TargetInfo')
NAME_LIMIT = 80


def sanitize_name(value):
    """A folder name from what a person typed (DSS_KU's rule), or one made from the time."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', '_', str(value or '').strip())
    name = re.sub(r'\s+', '_', name).strip(' ._')[:NAME_LIMIT].strip(' ._')
    return name or time.strftime('%Y%m%d_%H%M%S')


def _read(path):
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _document(folder, prefix):
    exact = folder / f'{prefix}_{folder.name}.json'
    if exact.is_file():
        return exact
    found = [path for path in folder.glob(f'{prefix}_*.json') if path.is_file()]
    return max(found, key=lambda path: path.stat().st_mtime) if found else None


class MumtMissionRecords:
    def __init__(self, workspace, examples=None):
        self.root = Path(workspace) / 'mumt' / 'missions'
        self.examples = Path(examples) if examples else None

    def _stores(self):
        stores = [('saved', '저장', self.root, True)]
        if self.examples:
            stores.append(('example', '예제', self.examples, False))
        return stores

    def _folder(self, key):
        """The folder a key names ('saved:<name>' or 'example:<name>'), never outside its store."""
        store, _, name = str(key or '').partition(':')
        for store_key, _label, root, _writable in self._stores():
            if store_key != store or not name:
                continue
            base = root.resolve()
            folder = (base / name).resolve()
            if folder.parent != base:
                break
            if folder.is_dir():
                return folder
        raise ValueError('불러올 임무 계획이 없습니다.')

    def list(self):
        rows = []
        for store, label, root, writable in self._stores():
            if not root.is_dir():
                continue
            for folder in root.iterdir():
                paths = {prefix: _document(folder, prefix) for prefix in DOCUMENTS} if folder.is_dir() else {}
                if not paths.get('0201') or not paths.get('0203'):
                    continue
                plan, targets = _read(paths['0201']), _read(paths['TargetInfo']) if paths['TargetInfo'] else {}
                modified = max(path.stat().st_mtime for path in paths.values() if path)
                rows.append({
                    'key': f'{store}:{folder.name}', 'name': folder.name, 'store': store, 'storeLabel': label,
                    'writable': writable, 'modified': time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(modified)),
                    'packageID': plan.get('inputMissionPackageID', plan.get('InputMissionPackageID')),
                    'packageType': plan.get('inputMissionPackageType', plan.get('InputMissionPackageType')),
                    'missionCount': len(plan.get('inputMissionList', plan.get('InputMissionList')) or []),
                    'targetCount': len(targets.get('targetList', targets.get('TargetList')) or []),
                })
        # The person's own plans first, newest on top; then the examples by name.
        saved = sorted((row for row in rows if row['store'] == 'saved'), key=lambda row: row['modified'], reverse=True)
        return saved + sorted((row for row in rows if row['store'] != 'saved'), key=lambda row: row['name'])

    def read(self, key):
        folder = self._folder(key)
        documents = {}
        for prefix in DOCUMENTS:
            path = _document(folder, prefix)
            documents[prefix] = _read(path) if path else {}
        if not documents['0201'] or not documents['0203']:
            raise ValueError('0201/0203 저장 파일을 모두 읽을 수 없습니다.')
        return {'key': key, 'name': folder.name, 'documents': documents}

    def next_package_id(self):
        highest = 0
        for _store, _label, root, _writable in self._stores():
            for path in root.glob('*/0201_*.json') if root.is_dir() else ():
                plan = _read(path)
                try:
                    highest = max(highest, int(plan.get('inputMissionPackageID', plan.get('InputMissionPackageID')) or 0))
                except (TypeError, ValueError):
                    continue
        return highest + 1

    def save(self, name, documents):
        """Writes a plan's documents as one folder, all or nothing; an existing plan of the name is
        replaced. Returns the row the plan lists as."""
        name = sanitize_name(name)
        missing = [prefix for prefix in ('0201', '0203') if not isinstance(documents.get(prefix), dict)]
        if missing:
            raise ValueError(f'{", ".join(missing)} 문서가 없습니다.')
        self.root.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix='.saving_', dir=self.root))
        try:
            for prefix in DOCUMENTS:
                if isinstance(documents.get(prefix), dict):
                    (staging / f'{prefix}_{name}.json').write_text(
                        json.dumps(documents[prefix], ensure_ascii=False, indent=2), encoding='utf-8')
            target = self.root / name
            if target.exists():
                retired = self.root / f'.replaced_{name}_{os.getpid()}_{time.time_ns()}'
                target.replace(retired)
                staging.replace(target)
                shutil.rmtree(retired, ignore_errors=True)
            else:
                staging.replace(target)
        except BaseException:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        return next(row for row in self.list() if row['key'] == f'saved:{name}')

    def delete(self, key):
        store, _, _name = str(key or '').partition(':')
        if store != 'saved':
            raise ValueError('예제는 지울 수 없습니다.')
        folder = self._folder(key)
        shutil.rmtree(folder)
