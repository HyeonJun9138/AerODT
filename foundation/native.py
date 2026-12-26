"""Where the calculations written in C++ are loaded from.

They are one extension module, `aerodt_native`, with a submodule for each calculation. The Python
module beside its C++ files gives the rest of the program its names:

    from foundation.native import load
    _native = load('arrival_sequence')
    plan = _native.plan

A missing or outdated build says so here, once, instead of failing somewhere in a flight.

`AERODT_NATIVE_LIBRARY` names built files to look in first (`os.pathsep` between them). While a
calculation is being written it has a small build of its own; everything else still comes from
the complete one.

A build leaves a mark beside the extension: what its sources were. `state()` compares it with the
sources of today, so that a program whose C++ files have moved on (a pull, a merge), or whose build
was interrupted, does not fly with the calculations of yesterday. Every start of the server goes
through `prepare()` first.
"""
import hashlib
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import sysconfig
import threading

ROOT = Path(__file__).resolve().parents[1]
NAME = 'aerodt_native'
PYTHON = (3, 12)  # an extension belongs to one version of Python
PRESETS = ('windows-release', 'linux-release', 'windows-debug', 'linux-debug')
BUILD = 'python tools/build_calculation.py --all'
CPP = ('.cpp', '.hpp', '.h', '.inc')
AIR = 'models/packages/vehicles/air/'
# Compiled code comes from these too: the figures of the drones, what turns them into C++, and how the compiler is called.
# tools/build_calculation.py itself is not one of them: a new word in its help would let the next start build.
FIGURES = tuple(AIR + name for name in ('civil_fixed_wing/', 'multirotor/aerodt_quadrotor/', 'multirotor/hex_pro/',
                                        'multirotor/kp2_mini/', 'multirotor/vtol_pusher/'))
MAKERS = ('models/compiler/', 'tools/generated_sources.py', 'communication/python/native_module/compiler_options.json')
_lock = threading.RLock()
_libraries = {}


def complete_library(root=ROOT):
    """The extension with every calculation, or None before the first build."""
    name = NAME + sysconfig.get_config_var('EXT_SUFFIX')
    folders = (root / 'data/workspace/build/aerodt' / preset / 'bin/python' for preset in PRESETS)
    return next((folder / name for folder in folders if (folder / name).is_file()), None)


def library_paths():
    """The built extension files in the order they are searched."""
    first = [Path(path) for path in os.environ.get('AERODT_NATIVE_LIBRARY', '').split(os.pathsep) if path]
    return [path for path in (*first, complete_library()) if path is not None]


def _sources(root):
    """The files the extension can be made of. CMakeLists.txt is none: the build of a start does not read it."""
    for folder, names, files in os.walk(root):
        names[:] = [name for name in names if not name.startswith('.') and name not in
                    {'workspace', 'node_modules', 'docs', 'tests', 'visual_assets', '__pycache__'}]
        for name in files:
            path = (Path(folder) / name).relative_to(root).as_posix()
            if (name.endswith(CPP) or path.startswith(FIGURES) and name.endswith(('.json', '.jsonc'))
                    or path.startswith(MAKERS) and name.endswith(('.json', '.py'))):
                yield path


def digests(root=ROOT):
    """What stands in each of them. The line ends of a checkout do not count."""
    return {name: hashlib.sha256((root / name).read_bytes().replace(b'\r\n', b'\n')).hexdigest()[:32] for name in sorted(_sources(root))}


def _mark(library):
    return library.with_name(library.name + '.sources')


def take_mark_away(library):
    """Before `library` is replaced: the mark of the old one could have the size of the new one."""
    _mark(library).unlink(missing_ok=True)


def leave_mark(library, sources, compiled=None):
    """For the build tools: `library` was made when the sources had these digests.

    `compiled` names the C++ files that went into it. The others (the flight libraries, unused headers) are noted without
    a digest, so that a change in them does not let the next start build.
    """
    made_of = {name: digest if compiled is None or name in compiled or not name.endswith(CPP) else None for name, digest in sources.items()}
    _mark(library).write_text(json.dumps({'size': library.stat().st_size, 'sources': made_of}), encoding='utf-8')


def _fits(library, root):
    """Whether the mark is that of this library, and the sources are still those of the mark."""
    try:
        mark = json.loads(_mark(library).read_text(encoding='utf-8'))
        size, then = mark['size'], dict(mark['sources'])
    except (OSError, ValueError, KeyError, TypeError):
        return False
    now = digests(root)
    if size != library.stat().st_size or any(digest is not None and now.get(name) != digest for name, digest in then.items()):
        return False
    compiled = {name for name, digest in then.items() if digest is not None}
    return not any(_would_be_compiled(name, compiled) for name in now.keys() - then.keys())


def _would_be_compiled(name, compiled):
    """Whether a build takes this new file although no file of the last build has changed: a binding, the source of a header it
    has read already, a header of the same name in a nearer folder. Any other new file waits until one of the build includes it."""
    path = PurePosixPath(name)
    if not name.endswith(CPP) or path.parent.name == 'bindings':
        return True
    known = {PurePosixPath(other) for other in compiled if other.endswith(CPP)}
    return path.name in {other.name for other in known} or any(
        f'{path.stem}_'.startswith(f'{other.stem}_') for other in known if other.suffix == '.hpp')


def state(root=ROOT):
    """'current', 'missing' (never built) or 'changed': the extension is not known to belong to the sources of today.

    A copy that was interrupted and a build that left no mark are 'changed' as well.
    None where it is not ours to say: a program sent without its sources or without the tool that builds them, and somebody
    who names another extension with AERODT_NATIVE_LIBRARY.
    """
    needed = ('communication/python/native_module', 'tools/build_calculation.py')
    if os.environ.get('AERODT_NATIVE_LIBRARY') or not all((root / name).exists() for name in needed):
        return None
    library = complete_library(root)
    if library is None:
        return 'missing'
    return 'current' if _fits(library, root) else 'changed'


def prepare(root=ROOT):
    """Before the server starts: build again what no longer belongs to its sources. False when there is nothing to start with.

    A server that is running still answers meanwhile. Without a compiler the program starts with the build it has and says so.
    """
    if sys.version_info[:2] != PYTHON:
        print(f'AerODT는 Python {PYTHON[0]}.{PYTHON[1]}에서 실행됩니다. 지금은 {sys.version_info[0]}.{sys.version_info[1]}입니다. '
              'README.md의 "새 PC에서 준비하기"대로 가상환경을 다시 만들어 주세요.', flush=True)
        return False
    condition = state(root)
    if condition in ('missing', 'changed') and not _build(root, condition):
        return False
    _say_what_is_slow_or_missing(root)
    return True


def _build(root, condition):
    print('C++ 계산을 빌드합니다. 처음에는 몇 분 걸립니다.' if condition == 'missing' else
          'C++ 계산이 지금 소스와 달라 다시 빌드합니다.', flush=True)
    jobs = max(1, (os.cpu_count() or 2) // 2)
    if not subprocess.call([sys.executable, str(root / 'tools/build_calculation.py'), '--all', '--jobs', str(jobs)], cwd=root):
        return True
    if condition == 'missing':
        print('C++ 계산이 없어 시작하지 못했습니다. README.md의 "새 PC에서 준비하기"를 확인해 주세요.', flush=True)
        return False
    print('다시 빌드하지 못했습니다. 이전에 빌드한 계산으로 시작하므로 바뀐 내용이 반영되지 않습니다.', flush=True)
    return True


def _say_what_is_slow_or_missing(root):
    library = None if os.environ.get('AERODT_NATIVE_LIBRARY') else complete_library(root)
    if library and library.parents[2].name.endswith('-debug'):
        print(f'디버그 빌드로 계산하므로 많이 느립니다. {BUILD} 로 빌드하세요.', flush=True)
    # The one folder of communication/python/native_model_artifacts.py, which cannot be asked before the extension is there.
    models = root / 'data/workspace/build/aerodt' / f'{"windows" if os.name == "nt" else "linux"}-release/bin/vehicle_models'
    if (not os.environ.get('AERODT_NATIVE_MODEL_DIRECTORY') and (root / 'tools/build_native.py').is_file()
            and not next(models.glob('*aerodt_uam_pilot_*'), None)):
        print('기체 비행 모델이 없어 AAM 비행을 시작할 수 없습니다. python tools/build_native.py 로 빌드하세요.', flush=True)


def _library(path):
    if path not in _libraries:
        if not path.is_file():
            raise ImportError(f'C++ 계산 모듈이 없습니다: {path}', name=NAME)
        loader = importlib.machinery.ExtensionFileLoader(NAME, str(path))
        try:
            module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(NAME, path, loader=loader))
            loader.exec_module(module)
        except ImportError as error:  # the system does not say which file it means
            raise ImportError(f'C++ 계산을 불러오지 못했습니다: {path} ({error})', name=NAME, path=str(path)) from error
        if not _libraries:
            from foundation.plain import let_json_write_records
            let_json_write_records(NAME)
        _libraries[path] = module, frozenset(module.names())
    return _libraries[path]


def load(name):
    """The submodule `name` of the extension, defined on first use."""
    full = f'{NAME}.{name}'
    with _lock:
        if full in sys.modules:
            return sys.modules[full]
        paths = library_paths()
        if not paths and sys.version_info[:2] != PYTHON:
            raise ImportError(f'C++ 계산은 Python {PYTHON[0]}.{PYTHON[1]}에서 불러옵니다. 지금은 {sys.version_info[0]}.{sys.version_info[1]}입니다. '
                              'data/workspace/environment/web_venv 의 Python으로 실행하세요.', name=NAME)
        if not paths:
            raise ImportError(f'C++ 계산 모듈이 없습니다. 저장소 루트에서 {BUILD} 을 실행하세요.', name=NAME)
        for path in paths:
            library, names = _library(path)
            if name not in names:
                continue
            for other in library.requires(name):
                load(other)
            sys.modules[full] = library.define(name)
            return sys.modules[full]
        raise ImportError(f'{paths[-1]} 에 {name} 계산이 없습니다. {BUILD} 로 다시 빌드하세요.', name=full)
