"""Build one calculation on its own, quickly, without the rest of the C++ tree.

python tools/build_calculation.py NAME [NAME ...] [--run COMMAND ...]

Starts at the binding files `<folder>/bindings/NAME.cpp`, follows their `#include "aerodt/..."`
lines and compiles each implementation those headers have (`include/aerodt/a/b/x.hpp` ->
`src/**/x.cpp` and `src/**/x_*.cpp`, or both beside `include`), and what is made from the
model packages (generated_sources.py). Several people can write several calculations in one
checkout this way without seeing each other's unfinished files. Only what changed is compiled.

Prints the extension file; `--run` runs a command with it in AERODT_NATIVE_LIBRARY, for example
    python tools/build_calculation.py arrival_sequence --run python -m pytest -q tests/web_live/test_x.py

`--all` builds every calculation and puts the extension where the program looks for the complete one.
`--sanitize` makes a slow build that stops at the first read or write outside of memory (address sanitizer), for the comparisons:
    python tools/build_calculation.py --all --sanitize --run python tests/native_parity/compare.py arrival_sequence --count 100
`--portable` compiles nothing: the front end of clang, a part of Visual Studio, looks at the sources and says what GCC refuses and
MSVC lets pass (about 5 seconds for a binding). It reads the library of MSVC, so what the library of GCC 12 lacks is looked for by name.
AERODT_OBJECT_CACHE names a folder of compiled files several checkouts share: what one has compiled, the next one copies.
AERODT_COMPILER_LAUNCHER is a JSON list of words put before every call of the compiler and the linker, for computers that
share their processors between several builds.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import functools
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import sysconfig
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'tools'), str(ROOT)]
import build_native  # noqa: E402
import generated_sources  # noqa: E402
from foundation import native  # noqa: E402

INCLUDE = re.compile(r'^\s*#\s*include\s*"([^"]+)"', re.M)
SKIP = {'workspace', '.git', 'node_modules', 'third_party', 'docs', 'tests'}  # workspace: data/workspace, large and no code
MODULE = ROOT / 'communication/python/native_module'
OPTIONS = MODULE / 'compiler_options.json'  # how the compiler is called; what depends on this checkout or on --debug is added below
# The server image compiles with GCC 12 (Debian 12), whose library does not have these.
NOT_IN_GCC_12 = re.compile(r'^\s*#\s*include\s*(<(?:format|print|generator|flat_map|mdspan|stacktrace)>)'
                           r'|\b(ranges::to|views::zip|views::enumerate)\b', re.M)
# What a header declares and a source of another name defines.
DEFINED_IN = {'uam_runtime_config.hpp': ('engine/runtime/src/uam_actuator_geometry.cpp',)}


def include_roots():
    found = []
    for folder, names, _ in os.walk(ROOT):
        names[:] = [name for name in names if name not in SKIP and not name.startswith('.')]
        if Path(folder).name == 'include' and (Path(folder) / 'aerodt').is_dir():
            found.append(Path(folder))
            names[:] = []
    return found


def binding_files(roots):
    folders = {ROOT / name for name in os.listdir(ROOT) if name not in SKIP and (ROOT / name).is_dir()} | {root.parent for root in roots}
    return {path for folder in folders for path in folder.glob('bindings/*.cpp')}


def files_of(sources):
    """The names of all files of a closure()."""
    return {path.relative_to(ROOT).as_posix() for path in set().union(*sources.values())}


def files_of_the_extension():
    """What goes into the extension with every calculation."""
    roots = include_roots()
    return files_of(closure([MODULE / 'src/module.cpp', *binding_files(roots)], roots))


def closure(starts, roots):
    """Every source to compile, with the files each one is made of. The disk is asked once for each folder and each file:
    a build of everything looks up some hundred thousand names."""
    listings, made_of, sources, queue = {}, {}, {}, list(starts)
    headers, written = {}, {}
    for root in roots:
        for folder, _, names in os.walk(root):
            for name in names:
                headers.setdefault((Path(folder) / name).relative_to(root).as_posix(), Path(folder) / name)
        written[root] = [path for path in (*(root.parent / 'src').rglob('*.cpp'), *root.parent.glob('*.cpp'))]

    def there(path):
        folder, name = os.path.split(os.path.normpath(path))
        if folder not in listings:
            listings[folder] = set(os.listdir(folder)) if os.path.isdir(folder) else set()
        return Path(folder, name) if name in listings[folder] else None

    def includes(path):
        if path not in made_of:
            found = (there(path.parent / name) or headers.get(name) or generated_sources.table(name)
                     for name in INCLUDE.findall(path.read_text(encoding='utf-8-sig')))
            made_of[path] = [place for place in found if place is not None]
        return made_of[path]

    def everything(path):
        seen, stack = set(), [path]
        while stack:
            item = stack.pop()
            if item not in seen:
                seen.add(item)
                stack += includes(item)
        return seen

    @functools.cache
    def implementations(header):
        """The sources that define what a header declares: x.cpp, and x_*.cpp unless another header has the longer name."""
        root = next((root for root in roots if root in header.parents), None)
        if root is None or header.suffix != '.hpp':
            return []
        stem = header.stem
        longer = [other for other in (path.stem for path in header.parent.glob('*.hpp')) if len(other) > len(stem)]
        return [ROOT / name for name in DEFINED_IN.get(header.name, ())] + [
            path for path in written[root] if path.stem == stem or (path.stem.startswith(stem + '_') and not any(
                path.stem == other or path.stem.startswith(other + '_') for other in longer))]

    while queue:
        source = queue.pop()
        if source not in sources:
            sources[source] = files = everything(source)
            queue += generated_sources.package_sources(source.read_text(encoding='utf-8-sig'))
            for header in files:
                queue += implementations(header)
    return sources


def missing_in_gcc_12(text):
    """The names in a C++ text that the library of GCC 12 does not have; what a line says after // does not count."""
    return sorted({header or name for header, name in NOT_IN_GCC_12.findall(re.sub(r'//.*', '', text))})


def portable(sources, roots, jobs):
    _, _, env = build_native.tools()
    clang = Path(env['VCINSTALLDIR']) / 'Tools/Llvm/x64/bin/clang-tidy.exe'
    python = Path(build_native.base_python())
    # Members that a designated initializer leaves out get their default; the flight controllers rely on it.
    flags = ['-std=c++20', '-fno-delayed-template-parsing', '-Wall', '-Wextra', '-Wno-missing-designated-field-initializers',
             *(f'-I{root}' for root in (*roots, generated_sources.FOLDER)),
             '-isystem', str(ROOT / 'third_party/pybind11/include'), '-isystem', str(python / 'include')]
    launcher = json.loads(os.environ.get('AERODT_COMPILER_LAUNCHER') or '[]')

    def look(source):
        done = subprocess.run([*launcher, str(clang), '--quiet', '--checks=-*,misc-unused-using-decls,clang-diagnostic-*',
                               '--header-filter=.*aerodt.*', str(source), '--', *flags], capture_output=True, text=True, errors='replace')
        return source, done.stdout.strip()

    said = 0
    for path in sorted(set().union(*sources.values())):
        if names := missing_in_gcc_12(path.read_text(encoding='utf-8-sig')):
            said += 1
            print(f'--- {path.relative_to(ROOT).as_posix()}', f'{", ".join(names)}: the server image is built with GCC 12, whose library '
                  'does not have this. Write it without.', sep='\n', flush=True)
    with ThreadPoolExecutor(jobs) as pool:
        for source, output in pool.map(look, sorted(sources)):
            if output:
                said += 1
                print(f'--- {source.relative_to(ROOT).as_posix()}', '\n'.join(output.splitlines()[:40]), sep='\n', flush=True)
    print(f'{len(sources)} sources looked at, {said} with something to repair')
    return 1 if said else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('names', nargs='*')
    parser.add_argument('--all', action='store_true', help='every calculation, as the extension the program loads')
    parser.add_argument('--run', nargs=argparse.REMAINDER, default=[])
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--debug', action='store_true', help='no optimisation, run-time checks')
    parser.add_argument('--sanitize', action='store_true', help='stop at the first read or write outside of memory; slow')
    parser.add_argument('--portable', action='store_true', help='what GCC refuses and MSVC lets pass; compiles nothing')
    arguments = parser.parse_args()
    sys.stdout.reconfigure(errors='backslashreplace')  # what the compiler says may hold letters the console does not know
    roots = include_roots()
    bindings = binding_files(roots)
    if arguments.all:
        arguments.names = sorted({path.stem for path in bindings})
    if not arguments.names:
        parser.error('NAME or --all')
    started = time.time()
    starts = [MODULE / 'src/module.cpp']
    for name in arguments.names:
        found = {path for path in bindings if path.stem == name}
        if len(found) != 1:
            raise SystemExit(f'{name}: 바인딩 파일이 하나여야 합니다: {sorted(map(str, found)) or "없음"}')
        starts += found
    made_of = native.digests() if arguments.all else None  # before anything is read: what changes during the build counts as changed
    sources = closure(starts, roots)
    if arguments.portable:
        return portable(sources, roots, arguments.jobs)
    folder = ROOT / 'data/workspace/build/aerodt/calculations' / (
        ('all' if arguments.all else '-'.join(sorted(arguments.names))[:80]) + '-debug' * arguments.debug + '-sanitize' * arguments.sanitize)
    folder.mkdir(parents=True, exist_ok=True)
    python = Path(build_native.base_python())
    includes = [*roots, ROOT / 'third_party/pybind11/include', python / 'include' if os.name == 'nt' else
                Path(sysconfig.get_paths()['include'])]
    # Not optimized under --sanitize: MSVC reads a value again from the place of a temporary that is gone, and the check reports that.
    slow = arguments.debug or arguments.sanitize
    options = json.loads(OPTIONS.read_text(encoding='utf-8'))['cl' if os.name == 'nt' else 'g++']
    changed = {'/O2': '/Od', '-O2': '-O0'} if slow else {}
    if arguments.debug:
        changed['/DNDEBUG'] = '/D_ITERATOR_DEBUG_LEVEL=0'
    options = [changed.get(option, option) for option in options]
    if os.name == 'nt':
        outside = options.index('/external:W0') + 1
        flags = [*options[:outside], f'/external:I{ROOT / "third_party/pybind11/include"}', f'/external:I{python / "include"}',
                 *options[outside:], *(['/Z7'] if slow else []),
                 *(['/fsanitize=address', '/Oy-', '/D_DISABLE_VECTOR_ANNOTATION', '/D_DISABLE_STRING_ANNOTATION'] if arguments.sanitize else [])]
        flags += [f'/I{root}' for root in roots]
    else:
        flags = [*options, *(f'-I{path}' for path in includes), *(['-g', '-fsanitize=address,undefined'] if arguments.sanitize else [])]
    shared = Path(os.environ['AERODT_OBJECT_CACHE']) if os.environ.get('AERODT_OBJECT_CACHE') else None
    place_free = [flag.replace(str(ROOT), '.') for flag in flags]
    stamp = folder / 'inputs.json'
    try:
        known = json.loads(stamp.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        known = {}
    digests, names = {}, {}

    def remember(inputs):
        fresh = stamp.with_suffix(f'.{os.getpid()}')
        fresh.write_text(json.dumps(inputs), encoding='utf-8')
        os.replace(fresh, stamp)

    def digest(path):
        if path not in digests:
            digests[path] = hashlib.sha1(path.read_bytes()).hexdigest()
        return digests[path]

    def name_of(path):
        if path not in names:
            names[path] = path.relative_to(ROOT).as_posix()
        return names[path]

    def key_of(name, files, tables):
        return hashlib.sha1(json.dumps([[*place_free, *(flag.replace(str(ROOT), '.') for flag in tables)], name, sorted(
            (name_of(path), digest(path)) for path in files)]).encode()).hexdigest()

    env = functools.cache(lambda: build_native.tools()[2])  # asked for when there is something to compile or to link: it takes seconds
    launcher = json.loads(os.environ.get('AERODT_COMPILER_LAUNCHER') or '[]')
    jobs, objects, current = [], [], {}
    for source, files in sorted(sources.items()):
        name = source.relative_to(ROOT).as_posix()
        target = folder / (name.replace('/', '__') + '.obj')
        tables = [f'/I{generated_sources.FOLDER}' if os.name == 'nt' else f'-I{generated_sources.FOLDER}'] * any(
            path.suffix == '.inc' for path in files)
        key = key_of(name, files, tables)
        objects.append(target)
        current[name] = key
        if not target.is_file() or known.get(name) != key:
            jobs.append((name, source, target, key, tables))

    def compile_one(job):
        name, source, target, key, tables = job
        known_object = shared / key[:2] / f'{key}.obj' if shared else None
        if known_object and known_object.is_file():
            try:
                shutil.copyfile(known_object, target)
                return name, 0, ''
            except PermissionError:  # another checkout is just writing it: compile it here
                target.unlink(missing_ok=True)
        command = [*launcher, *(['cl.exe', *flags, *tables, f'/Fo{target}', str(source)] if os.name == 'nt'
                                else ['g++', *flags, *tables, '-o', str(target), str(source)])]
        # A launcher that has to wait takes the file from the shared folder when another checkout has compiled it meanwhile.
        shared_file = {'AERODT_KNOWN_OBJECT': str(known_object), 'AERODT_OBJECT': str(target)} if known_object and launcher else {}
        done = subprocess.run(command, env={**env(), **shared_file}, capture_output=True, text=True, errors='replace', shell=os.name == 'nt')
        output = '\n'.join(line for line in (done.stdout + done.stderr).splitlines() if line.strip() != source.name)
        if not done.returncode:  # somebody may have written one of its files while it waited for the compiler
            for path in sources[source]:
                digests.pop(path, None)
            if key_of(name, sources[source], tables) != key:
                target.unlink(missing_ok=True)
                return name, 1, 'its files changed after this build began: build again'
        if done.returncode:
            target.unlink(missing_ok=True)
        elif known_object and not output:
            known_object.parent.mkdir(parents=True, exist_ok=True)
            fresh = known_object.with_suffix(f'.{os.getpid()}')
            shutil.copyfile(target, fresh)
            try:
                os.replace(fresh, known_object)
            except PermissionError:  # another checkout reads or writes this very object: there is one already
                fresh.unlink(missing_ok=True)
        return name, done.returncode, output

    failed = False
    linked = known.pop('objects', None)
    if jobs:
        env()
    with ThreadPoolExecutor(arguments.jobs) as pool:
        for name, code, output in pool.map(compile_one, jobs):
            if output:
                print(f'--- {name}', '\n'.join(output.splitlines()[:60]), sep='\n')
            if code:
                failed, _ = True, current.pop(name)
            else:  # noted at once: a build that is stopped goes on from here the next time
                known[name] = current[name]
                remember(known)
    if failed:
        return 1
    linked_now = sorted(path.name for path in objects)
    library = folder / f'aerodt_native{".cp312-win_amd64.pyd" if os.name == "nt" else sysconfig.get_config_var("EXT_SUFFIX")}'
    if jobs or not library.is_file() or linked != linked_now:
        remember(known)  # without the objects of the library: a build that is stopped here links the next time
        build_native.make_way(folder)
        response = folder / 'objects.rsp'
        response.write_text('\n'.join(f'"{path}"' if os.name == 'nt' else str(path) for path in objects), encoding='utf-8')
        command = (['link.exe', '/nologo', '/DLL', f'/OUT:{library}', f'/LIBPATH:{python / "libs"}', *(['/DEBUG'] if slow else []), f'@{response}']
                   if os.name == 'nt' else ['g++', '-shared', *(['-fsanitize=address,undefined'] if arguments.sanitize else []), '-o', str(library), f'@{response}'])
        done = subprocess.run([*launcher, *command], env=env(), capture_output=True, text=True, errors='replace', shell=os.name == 'nt')
        if done.returncode:
            print(done.stdout[-6000:], done.stderr[-3000:])
            return done.returncode
    remember({**known, **current, 'objects': linked_now})
    if arguments.sanitize and os.name == 'nt':  # Python looks for the libraries of an extension beside it, not in PATH
        tools = next(value for name, value in env().items() if name.upper() == 'VCTOOLSINSTALLDIR')
        shutil.copy2(Path(tools) / 'bin/Hostx64/x64/clang_rt.asan_dynamic-x86_64.dll', folder)
    if arguments.all and not arguments.debug and not arguments.sanitize:
        system = 'windows' if os.name == 'nt' else 'linux'
        complete = ROOT / f'data/workspace/build/aerodt/{system}-release/bin/python' / library.name
        if not complete.is_file() or complete.read_bytes() != library.read_bytes():
            native.take_mark_away(complete)
            build_native.put(library, complete)
        native.leave_mark(complete, made_of, files_of(sources))
        library = complete
    print(f'{len(jobs)} of {len(sources)} compiled, {time.time() - started:.1f} s', library, sep='\n', flush=True)
    if arguments.run:
        command = list(arguments.run)
        if command[0] == 'python':
            environment = ROOT / 'data/workspace/environment/web_venv'
            command[0] = str(environment / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python'))
        first = os.pathsep.join(filter(None, (str(library), os.environ.get('AERODT_NATIVE_LIBRARY'))))
        paths = os.pathsep.join(filter(None, (str(ROOT), str(ROOT / 'platform'), os.environ.get('PYTHONPATH'))))
        return subprocess.call(command, cwd=ROOT, env=dict(os.environ, AERODT_NATIVE_LIBRARY=first, PYTHONPATH=paths,
                                                           PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1'))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
