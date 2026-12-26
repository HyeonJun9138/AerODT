"""communication/python/native_model_artifacts.py: which file is the compiled model of an aircraft.

Every case is a folder of its own with some built files in it; the answer is the file relative to that folder.
The old program looked in several folders; the files of these cases lie in the one that is left.
The record for test_recorded.py leaves out the program's own folder: which models are built there differs from computer to computer.
"""
import os

FOR_THE_RECORD = os.environ.get('PARITY_REAL') == 'off'
VARIANTS = ('conventional1600', 'kp2a_tiltrotor', 'v12', 'a', '', 'Upper', 'has space', 'dots.dll', '../up', 'under_', 'x\n', '한글', None, 5, b'bytes')
KINDS = ('pilot', 'pilot', 'pilot', 'manual', 'manual', 'flight_runner', 'flight_runner', 'Pilot', '', None, 5, ('pilot',))
FOLDER = 'data/workspace/build/aerodt/windows-release/bin/vehicle_models'

def names(kind, variant):
    stem = f'aerodt_uam_{kind}_{variant}'
    return f'{stem}.dll', f'{stem}.exe', f'lib{stem}.so', stem


def told(error):
    """What a caller gets to know. The words of a TypeError are the interpreter's own."""
    return type(error).__name__, '' if isinstance(error, TypeError) else str(error)


def cases(rng, count):
    for kind in ('pilot', 'manual', 'flight_runner'):
        for name in (*names(kind, 'conventional1600'), None):
            yield dict(files=[f'{FOLDER}/{name}'] if name else [], folders=[], kind=kind, variant='conventional1600', explicit=None)
    while True:
        kind = rng.choice(KINDS)
        variant = rng.choice(VARIANTS) if rng.random() < .3 else rng.choice(VARIANTS[:3])
        # One fault at a time: which of two is told first is nobody's concern.
        if kind not in KINDS[:7] and not isinstance(variant, str):
            variant = VARIANTS[0]
        # A file is made for some places; sometimes a folder of that name stands there instead, or another variant.
        files, folders = [], []
        if rng.random() < .7 and isinstance(kind, str) and isinstance(variant, str) and variant.replace('_', '').isascii() and variant.replace('_', '').isalnum():
            (folders if rng.random() < .15 else files).append(f'{FOLDER}/{rng.choice(names(kind, variant)[:3])}')
        explicit = None
        if rng.random() < .3:
            explicit = rng.choice(('', 'elsewhere', 'elsewhere/', 'missing', FOLDER))
            if isinstance(kind, str) and isinstance(variant, str) and variant in VARIANTS[:4] and rng.random() < .6:
                files.append(f'elsewhere/{rng.choice(names(kind, variant)[:2])}')
        yield dict(files=files, folders=folders, kind=kind, variant=variant, explicit=explicit)


def run(case):
    from pathlib import Path
    import tempfile
    from communication.python.native_model_artifacts import artifact_path
    before = os.environ.pop('AERODT_NATIVE_MODEL_DIRECTORY', None)
    try:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            for name in case['files']:
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_bytes(b'')
            for name in case['folders']:
                (root / name).mkdir(parents=True, exist_ok=True)
            if case['explicit'] is not None:
                os.environ['AERODT_NATIVE_MODEL_DIRECTORY'] = str(root / case['explicit']) if case['explicit'] else ''
            answers = []
            for given in (root, str(root)):  # a Path and a text
                try:
                    found = artifact_path(case['kind'], case['variant'], given)
                    answers.append((type(found).__mro__[1].__name__, found.relative_to(root).as_posix(), str(found) == str(root / found.relative_to(root))))
                except Exception as error:  # noqa: BLE001 - an error is an answer too
                    answers.append(told(error))
            os.environ.pop('AERODT_NATIVE_MODEL_DIRECTORY', None)
            # Without a folder it is the program's own: the installed models are the same in both.
            for given in () if FOR_THE_RECORD else (None, ''):
                try:
                    found = artifact_path(case['kind'], case['variant'], given)
                    answers.append(found.relative_to(Path.cwd()).as_posix())
                except Exception as error:  # noqa: BLE001
                    answers.append(told(error))
            return answers
    finally:
        os.environ.pop('AERODT_NATIVE_MODEL_DIRECTORY', None)
        if before is not None:
            os.environ['AERODT_NATIVE_MODEL_DIRECTORY'] = before
