"""The three lists the C++ build depends on agree: folders CMake enters, folders that hold C++, files the server image gets."""
import re
from fnmatch import fnmatch
from pathlib import Path

import pytest
from foundation import native
from server.simulation_host import provision
from tools import build_calculation

ROOT = Path(__file__).resolve().parents[2]
LEFT_OUT = {'.git', 'node_modules', 'workspace', 'tests', 'docs', 'tools', 'third_party', '__pycache__'}
CPP = {'.cpp', '.hpp', '.h', '.inc', '.cmake'}


def folders_of_the_build():
    text = (ROOT / 'CMakeLists.txt').read_text(encoding='utf-8')
    return re.search(r'foreach\(folder\s(.*?)\)', text, re.S).group(1).split()


def cpp_files():
    def walk(folder):
        for path in sorted(folder.iterdir()):
            if path.is_dir():
                if path.name not in LEFT_OUT and not path.name.startswith('.'):
                    yield from walk(path)
            elif path.suffix in CPP or path.name == 'CMakeLists.txt':
                yield path.relative_to(ROOT).as_posix()
    return list(walk(ROOT))


def test_every_folder_with_calculations_is_built():
    folders = set(folders_of_the_build())
    assert all((ROOT / folder / 'CMakeLists.txt').is_file() for folder in folders)
    for name in cpp_files():
        folder = re.match(r'(.*)/(?:bindings|src|include/aerodt)/', name)
        if folder:
            assert folder.group(1) in folders or any(folder.group(1).startswith(other + '/') for other in folders), name


def bindings():
    """(file, submodule) of every calculation Python can load; those called *_checks exist for the tests."""
    for name in cpp_files():
        for submodule in re.findall(r'^AERODT_PYTHON_BINDING\((\w+)', (ROOT / name).read_text(encoding='utf-8-sig'), re.M):
            yield name, submodule


def test_the_official_build_takes_every_binding():
    """tools/build_calculation.py finds a binding wherever it lies; CMake takes those of a folder that calls aerodt_calculations."""
    for name, submodule in bindings():
        lists = ((ROOT / name).parents[1] / 'CMakeLists.txt').read_text(encoding='utf-8')
        assert Path(name).parent.name == 'bindings', name
        assert 'aerodt_calculations(' in lists or Path(name).name in lists or submodule.endswith('_checks'), name


def test_the_library_holds_every_calculation():
    lacking = []
    for name, submodule in bindings():
        if not submodule.endswith('_checks'):
            try:
                native.load(submodule)
            except ImportError as error:
                lacking.append(f'{name}: {error}')
    assert not lacking, '\n'.join(lacking)


def test_the_server_image_gets_every_file_of_the_build():
    deployment = ROOT / 'tools/deployment/dashboard'
    allowed = [line[1:] for line in (deployment / 'Dockerfile.dockerignore').read_text(encoding='utf-8').splitlines() if line.startswith('!')]
    stage = re.search(r'find (.*?) -type f', (deployment / 'Dockerfile').read_text(encoding='utf-8'), re.S).group(1).split()
    needed = [*cpp_files(), *(path.relative_to(ROOT).as_posix() for path in (ROOT / 'third_party/pybind11/include').rglob('*.h'))]
    assert len(needed) > 100
    for name in needed:
        assert any(fnmatch(name, pattern) for pattern in allowed), f'{name} is not in Dockerfile.dockerignore'
        assert any(name == start or name.startswith(start + '/') for start in stage), f'{name} is not in the stage native_sources'


@pytest.mark.parametrize('text, names', [
    ('#include <format>\n', ['<format>']), ('  #  include <print>', ['<print>']), ('auto x = std::views::zip(a, b);', ['views::zip']),
    ('return y | std::ranges::to<std::vector>();', ['ranges::to']), ('int x;  // not with views::enumerate\n#include <map>\n', []),
    ('#include "aerodt/format.hpp"\nranges::to_do();', [])])
def test_what_the_compiler_of_the_image_lacks_is_found(text, names):
    assert build_calculation.missing_in_gcc_12(text) == names


def test_the_image_can_compile_every_file():
    lacking = {name: build_calculation.missing_in_gcc_12((ROOT / name).read_text(encoding='utf-8-sig')) for name in cpp_files()}
    assert not {name: names for name, names in lacking.items() if names}


def test_the_server_image_flies_its_own_libraries(tmp_path):
    """A volume keeps what the first image put into it, so nothing that was built may lie below one."""
    text = (ROOT / 'tools/deployment/dashboard/Dockerfile').read_text(encoding='utf-8')
    stage = text.split(' AS dashboard\n')[1].replace('\\\n', ' ')
    built = [f'{provision.APP}/{target}'.rstrip('/') for target in re.findall(r'^COPY --from=native \S+ (\S+)$', stage, re.M)]
    named = dict(re.findall(r'(AERODT_\w+)=(\S+)', stage))
    assert len(built) == 1 and set(named) == {'AERODT_NATIVE_LIBRARY', 'AERODT_NATIVE_MODEL_DIRECTORY'}
    assert all(f'{path}/'.startswith(f'{built[0]}/') for path in named.values())
    account = dict(id='w' + '0' * 16, salt='0' * 32, scrypt='0' * 64, profile='integrated')
    settings = dict(origin='http://127.0.0.1:8767', port=8767, project='aerodt_' + '0' * 12, idle_seconds=1800, login_hours=8)
    services = provision.compose(tmp_path, settings, {'pilot': account})['services'].values()
    mounts = [volume.split(':')[1] for service in services for volume in service['volumes']]
    assert f'{provision.APP}/data/workspace' in mounts
    assert not [mount for mount in mounts if f'{built[0]}/'.startswith(f'{mount}/') or f'{mount}/'.startswith(f'{built[0]}/')]
