"""A program whose C++ files have moved on builds them again before it starts, and says what it does."""
import ast
import json
import os
from pathlib import Path
import subprocess
import sys
import sysconfig

import pytest

from communication.python.native_model_artifacts import model_folder
from foundation import native

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools'))
import build_calculation  # noqa: E402
import build_native  # noqa: E402


HEX = 'models/packages/vehicles/air/multirotor/hex_pro'


@pytest.fixture
def program(tmp_path, monkeypatch):
    monkeypatch.delenv('AERODT_NATIVE_LIBRARY', raising=False)
    for name, text in {'communication/python/native_module/src/module.cpp': 'int main;\n',
                       'communication/python/native_module/compiler_options.json': '{}', 'engine/simulation/src/x.cpp': 'one\ntwo\n',
                       'engine/simulation/include/x.hpp': 'one\n', 'engine/CMakeLists.txt': 'add()\n', f'{HEX}/model.json': '{}', f'{HEX}/README.md': 'text',
                       'models/packages/vehicles/air/flight_model_bindings.json': '{}', 'models/compiler/compile_x.py': 'one\n',
                       'tools/generated_sources.py': 'one\n', 'tools/build_calculation.py': 'one\n',
                       'tests/native/test_x.cpp': 'test\n', 'data/workspace/build/y.cpp': 'built\n'}.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode())
    return tmp_path


def built(root, text=b'library', preset='release'):
    library = root / 'data/workspace/build/aerodt' / f'{"windows" if os.name == "nt" else "linux"}-{preset}' / 'bin/python' / (
        native.NAME + sysconfig.get_config_var('EXT_SUFFIX'))
    library.parent.mkdir(parents=True, exist_ok=True)
    library.write_bytes(text)
    return library


def test_only_what_goes_into_the_extension_counts(program):
    before = native.digests(program)
    (program / 'engine/simulation/src/x.cpp').write_bytes(b'one\r\ntwo\r\n')  # another checkout, other line ends
    for name in ('tests/native/test_x.cpp', 'data/workspace/build/y.cpp', f'{HEX}/README.md', 'engine/simulation/x.py',
                 'engine/CMakeLists.txt', 'models/packages/vehicles/air/flight_model_bindings.json', 'tools/build_calculation.py'):
        (program / name).write_text('something else', encoding='utf-8')
    assert native.digests(program) == before


@pytest.mark.parametrize('name', ['engine/simulation/src/x.cpp', 'engine/simulation/src/x_new.cpp', 'engine/simulation/include/x.hpp',
                                  'engine/simulation/bindings/new.cpp', 'engine/simulation/src/x.hpp', f'{HEX}/new.json',
                                  f'{HEX}/model.json', 'models/compiler/compile_x.py', 'tools/generated_sources.py',
                                  'communication/python/native_module/compiler_options.json'])
def test_a_changed_or_new_source_is_noticed(program, name):
    native.leave_mark(built(program), native.digests(program))
    assert native.state(program) == 'current'
    path = program / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('changed', encoding='utf-8')
    assert native.state(program) == 'changed'


def test_a_source_that_went_is_noticed(program):
    native.leave_mark(built(program), native.digests(program))
    (program / 'engine/simulation/src/x.cpp').unlink()
    assert native.state(program) == 'changed'


def test_a_file_that_was_not_compiled_starts_no_build(program):
    for name in ('platform/server/runner/main.cpp', 'engine/simulation/include/unused.hpp'):
        (program / name).parent.mkdir(parents=True, exist_ok=True)
        (program / name).write_text('one', encoding='utf-8')
    native.leave_mark(built(program), native.digests(program), {'engine/simulation/src/x.cpp'})
    (program / 'platform/server/runner/main.cpp').write_text('two', encoding='utf-8')
    (program / 'engine/simulation/include/unused.hpp').unlink()
    for name in ('platform/server/runner/new.cpp', 'engine/simulation/include/new.hpp'):  # no file of the build includes it yet
        (program / name).write_text('new', encoding='utf-8')
    assert native.state(program) == 'current'
    (program / 'engine/simulation/src/x.cpp').write_text('three', encoding='utf-8')
    assert native.state(program) == 'changed'


def test_everything_that_is_compiled_counts():
    """What the build of all calculations reads, and what it is made from, is among the files the start looks at."""
    counted = set(native.digests())
    compiled = {name for name in build_calculation.files_of_the_extension() if not name.startswith('data/workspace/')}
    assert len(compiled) > 500 and not compiled - counted
    packages = {package for symbol, package in build_calculation.generated_sources.PACKAGES.items()
                if any(symbol in (ROOT / name).read_text(encoding='utf-8-sig') for name in compiled if name.endswith('.cpp'))}
    assert packages and all(f'{native.AIR}{package}/' in native.FIGURES for package in packages)
    tables = build_calculation.generated_sources.compile_civil_profiles
    assert {path.relative_to(ROOT).as_posix() for path in (tables.QUADROTORS, tables.RUNWAY)} <= counted


def test_a_build_that_is_not_known_is_made_again(program):
    assert native.state(program) == 'missing'
    library = built(program)
    assert native.state(program) == 'changed', 'a build that left no mark'
    native.leave_mark(library, native.digests(program))
    built(program, b'half a copy')
    assert native.state(program) == 'changed', 'the copy of a new build was interrupted'
    for text in ('', '[]', '{"size": 7}', json.dumps({'size': 11, 'sources': 'one number for all'})):
        native._mark(library).write_text(text, encoding='utf-8')
        assert native.state(program) == 'changed', text


class SmallProgram:
    """A binding, a header, its source and the module, built by the real tool with a compiler that only writes its target."""

    def __init__(self, root, monkeypatch):
        self.root, self.patch, self.calls, self.stop_at = root, monkeypatch, 0, None
        for name, text in {'communication/python/native_module/src/module.cpp': '', 'engine/include/aerodt/x.hpp': '', 'engine/src/x.cpp': self.source(''),
                           'engine/bindings/x.cpp': self.source(''), 'tools/build_calculation.py': '',
                           'communication/python/native_module/compiler_options.json': build_calculation.OPTIONS.read_text(encoding='utf-8')}.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text, encoding='utf-8')
        for name in ('AERODT_NATIVE_LIBRARY', 'AERODT_OBJECT_CACHE', 'AERODT_COMPILER_LAUNCHER'):
            monkeypatch.delenv(name, raising=False)
        monkeypatch.setattr(build_native, 'tools', lambda: ('cmake', 'ninja', {}))
        monkeypatch.setattr(build_native, 'base_python', lambda: sys.base_prefix)
        monkeypatch.setattr(sys, 'argv', ['build_calculation.py', '--all', '--jobs', '1'])

    @staticmethod
    def source(text):
        return f'#include "aerodt/x.hpp"\n{text}'

    def compiler(self, command, **options):
        self.calls += 1
        if self.calls == self.stop_at:
            raise KeyboardInterrupt
        target = next((word.partition(':')[2] if word.startswith('/OUT:') else word[3:] for word in command if word.startswith(('/OUT:', '/Fo'))), None)
        Path(target or command[command.index('-o') + 1]).write_bytes(b'built %d' % self.calls)
        return subprocess.CompletedProcess(command, 0, '', '')

    def build(self, stop_at=None):
        """How often the compiler and the linker were called."""
        self.calls, self.stop_at, module = 0, stop_at, self.root / 'communication/python/native_module'
        with self.patch.context() as patch:
            for name, value in {'ROOT': self.root, 'MODULE': module, 'OPTIONS': module / 'compiler_options.json'}.items():
                patch.setattr(build_calculation, name, value)
            digests = native.digests
            patch.setattr(native, 'digests', lambda root=self.root: digests(root))
            patch.setattr(build_calculation.subprocess, 'run', self.compiler)
            if stop_at is None:
                assert build_calculation.main() == 0 and native.state(self.root) == 'current'
            else:
                with pytest.raises(KeyboardInterrupt):
                    build_calculation.main()
                assert native.state(self.root) != 'current'
        return self.calls


def test_a_program_under_another_folder_name_is_not_built_again(tmp_path, monkeypatch):
    program = SmallProgram(tmp_path / 'old', monkeypatch)
    assert [program.build() for _ in range(3)] == [4, 0, 0]
    program.root = (tmp_path / 'old').rename(tmp_path / 'new')
    assert native.state(program.root) == 'current' and program.build() == 0


def test_a_stopped_build_goes_on_where_it_was(tmp_path, monkeypatch):
    program = SmallProgram(tmp_path, monkeypatch)
    assert program.build(stop_at=3) == 3 and program.build() == 2, 'the third file and the library'
    (tmp_path / 'engine/src/x.cpp').write_text(program.source('int x;'), encoding='utf-8')
    assert program.build(stop_at=2) == 2 and program.build() == 1, 'the library'


def test_the_mark_of_the_old_library_does_not_stay_beside_the_new_one(tmp_path, monkeypatch):
    program = SmallProgram(tmp_path, monkeypatch)
    program.build()
    (tmp_path / 'engine/src/x.cpp').write_text(program.source('int x;'), encoding='utf-8')
    with monkeypatch.context() as patch:
        patch.setattr(native, 'leave_mark', lambda *arguments: 1 / 0)  # the build ends between the library and its mark
        with pytest.raises(ZeroDivisionError):
            program.build()
    (tmp_path / 'engine/src/x.cpp').write_text(program.source(''), encoding='utf-8')
    assert native.state(tmp_path) == 'changed'


def test_cmake_starts_afresh_in_a_folder_with_another_name(tmp_path):
    assert not build_native.of_another_folder(tmp_path), 'never configured'
    for home, other in ((ROOT.as_posix(), False), (f'{ROOT.as_posix()}_before', True)):
        (tmp_path / 'CMakeCache.txt').write_text(f'CMAKE_GENERATOR:INTERNAL=Ninja\nCMAKE_HOME_DIRECTORY:INTERNAL={home}\nX:BOOL=ON\n', encoding='utf-8')
        assert build_native.of_another_folder(tmp_path) is other


def test_the_extension_is_found_whichever_python_runs_the_tool(tmp_path):
    wanted = 'aerodt_native.cp312-win_amd64.pyd' if os.name == 'nt' else 'aerodt_native.cpython-312-x86_64-linux-gnu.so'
    for name in (wanted.replace('312', '313'), f'{wanted}.17.replaced', f'{wanted}.sources', 'aerodt_native.cp312-win_amd64.lib'):
        (tmp_path / name).write_text('', encoding='utf-8')
    assert build_native.built_extension(tmp_path) is None
    (tmp_path / wanted).write_text('', encoding='utf-8')
    assert build_native.built_extension(tmp_path) == tmp_path / wanted


def test_nothing_is_said_where_it_cannot_be_told(program, monkeypatch):
    built(program)
    (program / 'tools/build_calculation.py').unlink()
    assert native.state(program) is None, 'a part of the program, sent with its library but without the tool'
    (program / 'tools/build_calculation.py').write_text('one', encoding='utf-8')
    monkeypatch.setenv('AERODT_NATIVE_LIBRARY', 'another')
    assert native.state(program) is None, 'somebody writes a calculation and names a build of their own'


def test_a_copy_is_whole_or_not_there(program, monkeypatch):
    library, new = built(program, b'old'), program / 'new'
    new.write_bytes(b'new library')
    monkeypatch.setattr(build_native.shutil, 'copy2', lambda source, target: Path(target).write_bytes(b'new') and 1 / 0)
    with pytest.raises(ZeroDivisionError):
        build_native.put(new, library)
    assert library.read_bytes() == b'old'
    monkeypatch.undo()
    build_native.put(new, library)
    assert library.read_bytes() == b'new library'


@pytest.mark.skipif(os.name != 'nt', reason='only Windows refuses to write a file in use')
def test_a_library_in_use_is_moved_aside(tmp_path):
    source = Path(sys.executable)
    library = tmp_path / 'used.exe'
    build_native.put(source, library)
    (tmp_path / 'pyvenv.cfg').write_bytes((source.parent.parent / 'pyvenv.cfg').read_bytes())
    running = subprocess.Popen([library, '-c', 'input()'], stdin=subprocess.PIPE)
    try:
        (tmp_path / 'new').write_bytes(b'new')
        build_native.put(tmp_path / 'new', library)
        assert library.read_bytes() == b'new' and len(list(tmp_path.glob('used.exe.*.replaced'))) == 1
    finally:
        running.communicate(b'\n')
    build_native.put(tmp_path / 'new', library)
    assert not list(tmp_path.glob('used.exe.*'))


def test_a_full_build_fills_the_folder_of_the_flight_models(tmp_path):
    before = {'aerodt_uam_pilot_v9.dll': b'new', 'libaerodt_uam_manual_x.so': b'new', 'aerodt_uam_flight_runner_v2': b'new',
              'aerodt_uam_pilot_v9.lib': b'for the linker', 'aerodt_vdt_control.dll': b'no flight model',
              'vehicle_models/aerodt_uam_pilot_v9.dll': b'old', 'vehicle_models/aerodt_uam_pilot_v8.dll': b'no longer built'}
    for name, content in before.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_bytes(content)
    assert build_native.fill_model_folder(tmp_path) == 3 and build_native.fill_model_folder(tmp_path) == 0
    now = {path.name: path.read_bytes() for path in (tmp_path / 'vehicle_models').iterdir()}
    assert now == {'aerodt_uam_pilot_v9.dll': b'new', 'libaerodt_uam_manual_x.so': b'new', 'aerodt_uam_flight_runner_v2': b'new',
                   'aerodt_uam_pilot_v8.dll': b'no longer built'}


def test_another_python_is_refused_in_words(program, monkeypatch, capsys):
    monkeypatch.setattr(native, 'PYTHON', (3, 1))
    monkeypatch.setattr(native.subprocess, 'call', lambda *args, **options: pytest.fail('nothing to build'))
    assert not native.prepare(program)
    assert '3.1에서' in capsys.readouterr().out
    monkeypatch.setattr(build_native.native, 'PYTHON', (3, 1))
    with pytest.raises(SystemExit, match='3.1용'):
        build_native.base_python()


def test_a_tool_started_with_another_python_says_which_one_it_needs(monkeypatch):
    """Tools of the model files run with the Python 3.10 of open3d, others need a calculation: building again would not help them."""
    monkeypatch.setattr(native, 'library_paths', lambda: [])
    monkeypatch.setattr(native.sys, 'version_info', (3, 10, 9))
    with pytest.raises(ImportError, match='Python 3.12에서 불러옵니다. 지금은 3.10입니다.*web_venv'):
        native.load('no_such_calculation')
    monkeypatch.setattr(native.sys, 'version_info', native.PYTHON)
    with pytest.raises(ImportError, match='build_calculation'):
        native.load('no_such_calculation')


def test_a_library_that_cannot_be_loaded_is_named(tmp_path):
    broken = tmp_path / f'broken{sysconfig.get_config_var("EXT_SUFFIX")}'
    broken.write_bytes(b'no library')
    with pytest.raises(ImportError, match='불러오지 못했습니다.*broken'):
        native._library(broken)


@pytest.mark.parametrize('preset, model, said', [('release', True, ''), ('debug', True, '디버그 빌드'), ('release', False, 'tools/build_native.py')])
def test_the_start_says_what_is_slow_or_missing(program, monkeypatch, capsys, preset, model, said):
    monkeypatch.delenv('AERODT_NATIVE_MODEL_DIRECTORY', raising=False)
    (program / 'tools/build_native.py').write_text('one', encoding='utf-8')
    library = built(program, preset=preset)
    if model:
        folder = model_folder(program)
        folder.mkdir(parents=True)
        (folder / 'aerodt_uam_pilot_v9.dll').write_bytes(b'model')
    else:  # what was built lies beside the folder that is read
        (library.parents[1] / 'aerodt_uam_pilot_v9.dll').write_bytes(b'model')
    native.leave_mark(library, native.digests(program))
    assert native.prepare(program)
    out = capsys.readouterr().out
    assert said in out and out.count('\n') == bool(said)


def test_a_program_without_sources_starts_with_what_it_has(tmp_path, monkeypatch):
    monkeypatch.delenv('AERODT_NATIVE_LIBRARY', raising=False)
    monkeypatch.setattr(native.subprocess, 'call', lambda *args, **options: pytest.fail('nothing to build'))
    assert native.state(tmp_path) is None and native.prepare(tmp_path)


@pytest.mark.parametrize('there, code, starts, said', [(False, 0, True, '처음에는'), (False, 1, False, '시작하지 못했습니다'),
                                                       (True, 0, True, '다시 빌드합니다'), (True, 1, True, '이전에 빌드한 계산으로')])
def test_the_start_builds_what_is_missing_or_old(program, monkeypatch, capsys, there, code, starts, said):
    if there:
        native.leave_mark(built(program), {'engine/simulation/src/x.cpp': 'of yesterday'})
    calls = []
    monkeypatch.setattr(native.subprocess, 'call', lambda command, **options: calls.append((command, options)) or code)
    assert native.prepare(program) is starts
    assert said in capsys.readouterr().out
    (command, options), = calls
    assert command[1:3] == [str(program / 'tools/build_calculation.py'), '--all'] and options['cwd'] == program


@pytest.mark.parametrize('name', ['launcher.py', '__main__.py'])
def test_the_server_asks_before_it_loads_a_calculation(name):
    body = ast.parse((ROOT / 'platform/server/web_dashboard' / name).read_text(encoding='utf-8')).body
    asks = next(place for place, item in enumerate(body) if isinstance(item, ast.If) and 'prepare' in ast.unparse(item.test))
    before = {alias.name.split('.')[0] if isinstance(item, ast.Import) else item.module.split('.')[0]
              for item in body[:asks] if isinstance(item, (ast.Import, ast.ImportFrom)) for alias in item.names}
    assert not before & {'server', 'communication', 'data', 'engine', 'models', 'solutions', 'intelligence'}
