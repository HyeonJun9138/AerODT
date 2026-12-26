"""Bundle only what one solution (or a list of modules) needs, and check it imports.

The modules a solution requires come from its profile in ``solutions/``.
Every path those modules own is copied, then the Python files they import from
this repository are added until the set is closed. Each owned Python module is
then imported from the bundle in an isolated interpreter, so the bundle is known
to stand on its own as far as Python goes. A package from outside that is not
installed here (torch, cv2) is named and is no fault of the bundle. Calculations
in C++ come with their sources and with the library built from them, which those
imports load.

usage:
  python tools/export_solution.py --solution uam/design_analysis [--with-optional]
  python tools/export_solution.py --modules role_agent_psu,role_seat --name psu_seat_kit
Output: data/workspace/exports/<name>/ with bundle.json (files, hashes, import check).
"""
from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from foundation import native  # noqa: E402
from solutions import registry  # noqa: E402
from tools import build_calculation  # noqa: E402

LAYERS = {
    "foundation", "communication", "data", "engine", "models", "intelligence", "visualization",
    "server", "solutions", "tools", "tests",
}
SKIP_PARTS = {"__pycache__", "tests", "build"}


def manifest_of(module_id):
    path = registry.MODULE_ROOT / f"{module_id}.module.json"
    return json.loads(path.read_text(encoding="utf-8"))


def files_under(owned):
    path = ROOT / owned
    if path.is_file():
        return [path]
    if path.is_dir():
        # A module may explicitly own a contract suite under tests.
        return [p for p in sorted(path.rglob("*")) if p.is_file() and not SKIP_PARTS & set(p.relative_to(path).parts)]
    return []


def resolve(dotted):
    """The repository file a dotted import names, or None for anything outside it."""
    parts = dotted.split(".")
    if parts[0] not in LAYERS:
        return None
    if parts[0] == "server":
        parts.insert(0, "platform")
    for end in range(len(parts), 0, -1):
        base = ROOT.joinpath(*parts[:end])
        if base.with_suffix(".py").is_file():
            return base.with_suffix(".py")
        if (base / "__init__.py").is_file():
            return base / "__init__.py"
    return None


def module_parts(path):
    parts = path.relative_to(ROOT).with_suffix("").parts
    if parts[:2] == ("platform", "server"):
        return parts[1:]
    return parts


def imported(path):
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    package = module_parts(path)[:-1]
    # Follow literal import_module calls without executing the source.
    loaders = {alias.asname or alias.name for node in tree.body
               if isinstance(node, ast.ImportFrom) and node.module == "importlib"
               for alias in node.names if alias.name == "import_module"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            base = package[:len(package) - node.level + 1] if node.level else ()
            module = ".".join([*base, *(node.module.split(".") if node.module else [])])
            if module:
                yield module
            yield from (f"{module}.{alias.name}" for alias in node.names if module)
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in loaders
              and node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str)):
            yield node.args[0].value


def closure(seed):
    chosen = set(seed)
    queue = [p for p in seed if p.suffix == ".py" and not p.is_relative_to(ROOT / "tests")]
    while queue:
        path = queue.pop()
        for name in imported(path):
            target = resolve(name)
            if target and target not in chosen:
                chosen.add(target)
                queue.append(target)
    # Packages need their __init__.py on the way down.
    for path in list(chosen):
        folder = path.parent
        while folder != ROOT and folder.name not in ("",):
            init = folder / "__init__.py"
            if init.is_file():
                chosen.add(init)
            folder = folder.parent
    return chosen


def calculations(path):
    """The names a Python file asks `foundation.native.load` for."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    loaders = {alias.asname or alias.name for node in ast.walk(tree)
               if isinstance(node, ast.ImportFrom) and node.module == "foundation.native"
               for alias in node.names if alias.name == "load"}
    return {node.args[0].value for node in ast.walk(tree)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in loaders
            and node.args and isinstance(node.args[0], ast.Constant)}


def native_files(paths):
    """The C++ these Python files load: what it is made of, and the library built from it."""
    queue = [name for path in paths if path.suffix == ".py" and not path.is_relative_to(ROOT / "tests")
             for name in calculations(path)]
    if not queue:
        return set()
    roots = build_calculation.include_roots()
    bindings = {path.stem: path for root in roots for path in (root.parent / "bindings").glob("*.cpp")}
    chosen = {}
    while queue:
        name = queue.pop()
        if name in bindings and name not in chosen:
            chosen[name] = bindings[name]
            # A binding names the ones whose types it hands out.
            for others in re.findall(r'AERODT_PYTHON_BINDING\(\w+,([^)]*)\)', bindings[name].read_text(encoding="utf-8")):
                queue += re.findall(r'"(\w+)"', others)
    sources = build_calculation.closure([build_calculation.MODULE / "src/module.cpp", *chosen.values()], roots)
    library = [path for path in native.library_paths()[-1:] if path.is_relative_to(ROOT)]
    return set().union(*sources.values(), library)


def module_names(paths):
    names = []
    vdt_delivery = ROOT / "engine/dynamics/vdt/vendor"
    test_suites = ROOT / "tests"
    for path in paths:
        if path.suffix != ".py" or path.name == "__init__.py":
            continue
        # Owned tests ship with the bundle. The import probe exercises its
        # implementation without requiring pytest and its optional test extras.
        if path.is_relative_to(test_suites):
            continue
        # The unmodified VDT delivery imports dynamic and kafc as top-level
        # packages. Probe its real entry points once through the AeroDT loader.
        if path.is_relative_to(vdt_delivery):
            continue
        names.append(".".join(module_parts(path)))
    return sorted(names)


def check_imports(bundle, names):
    script = ("import importlib,json,os,sys\nsys.path[:0]=[sys.argv[1],os.path.join(sys.argv[1],'platform')]\nresult={}\n"
              "for name in json.loads(sys.argv[2]):\n"
              "    try:\n        module=importlib.import_module(name)\n"
              "        if name=='engine.dynamics.vdt.loader' and module.MANIFEST.is_file():\n"
              "            module.vendor()\n"
              "        result[name]='ok'\n"
              "    except Exception as error:\n        result[name]=f'{type(error).__name__}: {error}'[:240]\n"
              "print(json.dumps(result))")
    run = subprocess.run([sys.executable, "-I", "-c", script, str(bundle.resolve()), json.dumps(names)],
                         cwd=bundle, capture_output=True, text=True, timeout=600)
    if run.returncode != 0:
        return {"_interpreter": run.stderr[-500:]}
    return json.loads(run.stdout.strip().splitlines()[-1])


def packages_lacking(imports):
    """{package: modules that need it} of the imports that fail only because a package from outside is not installed here."""
    own = LAYERS | {path.stem for path in (ROOT / "engine/dynamics/vdt/vendor").glob("*")}
    lacking = {}
    for name, said in imports.items():
        found = re.fullmatch(r"ModuleNotFoundError: No module named '([\w.]+)'", said)
        if found and (package := found[1].partition(".")[0]) not in own:
            lacking.setdefault(package, []).append(name)
    return lacking


def commit():
    try:
        rev = subprocess.run(["git", "-c", f"safe.directory={ROOT.as_posix()}", "rev-parse", "HEAD"], cwd=ROOT,
                             capture_output=True, text=True).stdout.strip()
        dirty = bool(subprocess.run(["git", "-c", f"safe.directory={ROOT.as_posix()}", "status", "--porcelain"],
                                    cwd=ROOT, capture_output=True, text=True).stdout.strip())
        return {"commit": rev, "dirty_tree": dirty}
    except OSError:
        return {"commit": None, "dirty_tree": None}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--solution", help="group/id or domain/id, e.g. aam/design_analysis")
    parser.add_argument("--modules", help="comma-separated module ids")
    parser.add_argument("--with-optional", action="store_true")
    parser.add_argument("--name")
    parser.add_argument("--out", help="output folder (default data/workspace/exports/<name>)")
    args = parser.parse_args(argv)
    states = registry.load_modules()
    profile = None
    if args.solution:
        try:
            profile, solution = registry.find_solution(args.solution)
        except ValueError as exc:
            parser.error(str(exc))
        sid = solution["solution"]
        wanted = list(solution["requires"]) + (list(solution.get("optional", [])) if args.with_optional else [])
        name = args.name or f"{sid}_kit"
    elif args.modules:
        solution, wanted = None, [m.strip() for m in args.modules.split(",") if m.strip()]
        name = args.name or "module_kit"
    else:
        parser.error("--solution or --modules is required")
    # Modules a chosen module declares it needs (its data, its callees) come along.
    queue = list(wanted)
    while queue:
        for needed in manifest_of(queue.pop()).get("requires", []):
            if needed not in wanted:
                wanted.append(needed)
                queue.append(needed)
    unknown = [m for m in wanted if m not in states]
    if unknown:
        parser.error(f"unknown modules: {unknown}")
    planned = [m for m in wanted if states[m].state == "planned"]
    missing = [m for m in wanted if states[m].state == "missing"]
    if missing:
        parser.error(f"modules not installed in this tree: {missing}")
    included = [m for m in wanted if m not in planned]

    owned = set()
    for module in included:
        for owned_path in manifest_of(module)["owns"]:
            owned.update(files_under(owned_path))
    files = closure(owned)
    files |= native_files(files)
    out = Path(args.out) if args.out else ROOT / "data/workspace/exports" / name
    if out.exists():
        shutil.rmtree(out)
    for path in sorted(files):
        target = out / path.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
    for module in included:
        source = registry.MODULE_ROOT / f"{module}.module.json"
        target = out / source.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    if profile is not None:
        target = out / profile.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(profile, target)

    owned_names = module_names(p for p in owned)
    imports = check_imports(out, owned_names)
    lacking = packages_lacking(imports)
    failed = {k: v for k, v in imports.items() if v != "ok" and not any(k in names for names in lacking.values())}
    body = {
        "schema_version": 1, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": commit(), "solution": args.solution, "modules": included, "planned_not_included": planned,
        "files": [{"path": p.relative_to(ROOT).as_posix(), "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
                   "role": "owned" if p in owned else "dependency"} for p in sorted(files)],
        "import_check": {"python": sys.version.split()[0], "modules": len(imports), "failed": failed,
                         "packages_not_here": lacking},
    }
    (out / "bundle.json").write_text(json.dumps(body, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"out": str(out), "modules": included, "planned_not_included": planned,
                      "files": len(files), "owned": len(owned), "imports_checked": len(imports),
                      "imports_failed": len(failed)}, ensure_ascii=False))
    for package, names in sorted(lacking.items()):
        print(f"  needs {package}, which this Python does not have: {len(names)} modules, {names[0]} first")
    for key, value in list(failed.items())[:10]:
        print(f"  import failed: {key}: {value}")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
