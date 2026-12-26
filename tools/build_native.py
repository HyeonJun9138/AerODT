"""Build the C++ part of AerODT and say what came out.

python tools/build_native.py                     everything: flight models, the extension Python loads, C++ tests
python tools/build_native.py --python-only       only the extension module
python tools/build_native.py --debug --test      a build with run-time checks, then the C++ tests

Whoever writes one calculation builds it alone with tools/build_calculation.py, in seconds.

Windows needs Visual Studio 2022 with the C++ and CMake parts, Linux g++, cmake and ninja.
A running server keeps the extension open; the build moves that file aside and writes a new one. It loads the flight models
from bin/vehicle_models, which a build of everything fills at its end.
"""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
BUILDS = ROOT / 'data/workspace/build/aerodt'
sys.path.insert(0, str(ROOT))
from foundation import native  # noqa: E402


def installed_elsewhere():
    """Visual Studio 2022 in a folder of its own, for example on another drive: its installer knows where."""
    vswhere = Path(os.environ.get('ProgramFiles(x86)', 'C:/Program Files (x86)')) / 'Microsoft Visual Studio/Installer/vswhere.exe'
    if not vswhere.is_file():
        return None
    found = subprocess.run([str(vswhere), '-latest', '-prerelease', '-products', '*', '-version', '[17.0,18.0)', '-utf8', '-requires',
                            'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'],
                           capture_output=True, text=True, encoding='utf-8', errors='replace').stdout.strip()
    return Path(found) if found and (Path(found) / 'VC/Auxiliary/Build/vcvars64.bat').is_file() else None


def tools():
    """cmake, ninja and the environment the compiler needs."""
    env = dict(os.environ)
    if os.name != 'nt':
        return shutil.which('cmake') or 'cmake', shutil.which('ninja') or 'ninja', env
    homes = [Path(base) / 'Microsoft Visual Studio/2022' / edition
             for base in (os.environ.get('ProgramFiles', 'C:/Program Files'), 'C:/Program Files (x86)')
             for edition in ('Enterprise', 'Professional', 'Community', 'Preview', 'BuildTools')]
    home = next((home for home in homes if (home / 'VC/Auxiliary/Build/vcvars64.bat').is_file()), None) or installed_elsewhere()
    if home is None:
        raise SystemExit('Visual Studio 2022의 C++ 도구가 없습니다.')
    if 'VSCMD_VER' not in env:
        text = subprocess.run(f'"{home / "VC/Auxiliary/Build/vcvars64.bat"}" >nul && set', shell=True, check=True,
                              capture_output=True, text=True, errors='replace').stdout
        env.update(line.split('=', 1) for line in text.splitlines() if '=' in line)
    cmake = home / 'Common7/IDE/CommonExtensions/Microsoft/CMake'
    return (str(cmake / 'CMake/bin/cmake.exe') if (cmake / 'CMake/bin/cmake.exe').is_file() else 'cmake',
            str(cmake / 'Ninja/ninja.exe') if (cmake / 'Ninja/ninja.exe').is_file() else 'ninja', env)


def base_python():
    """The interpreter whose headers the server's environment uses. An extension for another version would not be found."""
    environment = ROOT / 'data/workspace/environment/web_venv'
    python = next((path for path in (environment / 'Scripts/python.exe', environment / 'bin/python') if path.is_file()),
                  Path(sys.executable))
    version, prefix = subprocess.run([str(python), '-c', 'import sys; print("%d.%d" % sys.version_info[:2]); print(sys.base_prefix)'],
                                     check=True, capture_output=True, text=True).stdout.splitlines()
    wanted = '.'.join(map(str, native.PYTHON))
    if version != wanted:
        raise SystemExit(f'C++ 계산은 Python {wanted}용으로 빌드합니다. {python} 은 {version}입니다. '
                         'README.md의 "새 PC에서 준비하기"대로 가상환경을 다시 만들어 주세요.')
    return prefix


def make_way(folder):
    """A loaded extension cannot be overwritten on Windows, only renamed."""
    for old in folder.glob('aerodt_native*.replaced'):
        try:
            old.unlink()
        except OSError:
            pass  # still loaded by a running server
    for path in folder.glob('aerodt_native*.pyd'):
        try:
            with path.open('r+b'):
                pass
        except OSError:
            path.rename(path.with_name(f'{path.name}.{time.time_ns()}.replaced'))


def put(source, target):
    """Copy in one step: whoever stops the program meanwhile leaves the old file or the new one. One in use is moved aside."""
    target.parent.mkdir(parents=True, exist_ok=True)
    for old in target.parent.glob(f'{target.name}.*.replaced'):
        try:
            old.unlink()
        except OSError:
            pass  # still in use
    fresh = target.with_name(f'{target.name}.{os.getpid()}.new')
    shutil.copy2(source, fresh)
    try:
        os.replace(fresh, target)
    except PermissionError:
        target.rename(target.with_name(f'{target.name}.{time.time_ns()}.replaced'))
        os.replace(fresh, target)


def of_another_folder(build):
    """Whether this build was configured for a checkout in another folder: the program was moved or got another name."""
    cache = build / 'CMakeCache.txt'
    home = re.search(r'^CMAKE_HOME_DIRECTORY:INTERNAL=(.+)$', cache.read_text(encoding='utf-8', errors='replace'), re.M) if cache.is_file() else None
    return home is not None and Path(home[1].strip()) != ROOT


def built_extension(folder):
    """The extension for the Python of the program, whichever Python runs this tool."""
    version = ''.join(map(str, native.PYTHON))
    return next(iter(folder.glob(f'{native.NAME}.c*{version}-*{".pyd" if os.name == "nt" else ".so"}')), None)


def fill_model_folder(binaries):
    """Bring the flight models that were just built to the folder the program loads them from. Says how many files are new.

    A running session holds the files of `vehicle_models` open, so a build writes beside them.
    """
    new = 0
    for path in binaries.glob('*aerodt_uam_*'):
        place = binaries / 'vehicle_models' / path.name
        if path.suffix in ('.dll', '.exe', '.so', '') and (not place.is_file() or place.read_bytes() != path.read_bytes()):
            put(path, place)
            new += 1
    return new


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--build-dir', type=Path)
    parser.add_argument('--python-only', action='store_true')
    parser.add_argument('--targets', nargs='+', default=[])
    parser.add_argument('--debug', action='store_true')
    parser.add_argument('--jobs', type=int, default=0)
    parser.add_argument('--no-tests', action='store_true', help='leave out the C++ tests and the check submodules')
    parser.add_argument('--test', action='store_true', help='run the C++ tests (ctest) after the build')
    arguments = parser.parse_args()
    if arguments.test and arguments.no_tests:
        parser.error('--test or --no-tests')
    sys.stdout.reconfigure(errors='replace')  # a warning of the compiler may hold letters that a file or an old console cannot take
    cmake, ninja, env = tools()
    system = 'windows' if os.name == 'nt' else 'linux'
    kind = 'debug' if arguments.debug else 'release'
    build = arguments.build_dir or BUILDS / f'{system}-{kind}'
    build = build.resolve()
    prefix = base_python()
    configure = [cmake, '-S', str(ROOT), '-B', str(build), '-G', 'Ninja', f'-DCMAKE_MAKE_PROGRAM={ninja}',
                 f'-DCMAKE_BUILD_TYPE={"Debug" if arguments.debug else "Release"}', f'-DPython3_ROOT_DIR={prefix}',
                 '-DPython3_FIND_STRATEGY=LOCATION', '-DPython3_FIND_REGISTRY=NEVER',
                 f'-DAERODT_BUILD_TESTS={"OFF" if arguments.no_tests else "ON"}']
    if of_another_folder(build):
        configure.append('--fresh')  # cmake refuses the old cache; what was built stays
    done = subprocess.run(configure, env=env, capture_output=True, text=True, errors='replace')
    if done.returncode:
        print(done.stdout[-6000:], done.stderr[-6000:], sep='\n')
        return done.returncode
    output = build / 'bin/python'
    make_way(output)
    made_of = native.digests()  # before the compiler reads them: what changes during the build counts as changed
    targets = arguments.targets or (['aerodt_native'] if arguments.python_only else ['all'])
    command = [cmake, '--build', str(build), '--target', *targets]
    if arguments.jobs:
        command += ['--parallel', str(arguments.jobs)]
    command += ['--', '-k', '0']  # one file in use does not stop the others
    started = time.time()
    done = subprocess.run(command, env=env, capture_output=True, text=True, errors='replace')
    lines = done.stdout.splitlines()
    notable = [line for line in lines if any(word in line for word in ('error', 'warning', 'FAILED', 'undefined'))]
    if done.returncode:
        print('\n'.join(notable[:120] or lines[-60:]), done.stderr[-4000:], sep='\n')
        return done.returncode
    print('\n'.join(notable[:60]))
    extension = built_extension(output)
    if extension and {'all', 'aerodt_native'} & set(targets):
        import build_calculation  # it uses this file
        native.leave_mark(extension, made_of, build_calculation.files_of_the_extension())
    if targets == ['all'] and arguments.build_dir is None and not arguments.debug:
        print(f'{fill_model_folder(build / "bin")} flight model files brought to {build / "bin/vehicle_models"}')
    elif any('aerodt_uam_' in target for target in targets):
        print('The program flies the models in bin/vehicle_models. Only a build of everything brings new ones there.')
    print(f'{time.time() - started:.1f} s', extension or build, sep='\n', flush=True)
    if arguments.test:
        ctest = Path(cmake).with_name('ctest' + Path(cmake).suffix)
        # A debug build that fails can wait behind a message box: that test ends after the time given here.
        return subprocess.call([str(ctest), '--test-dir', str(build), '--output-on-failure', '--timeout', '300'], env=env)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
