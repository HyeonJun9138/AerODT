"""Module manifests are the single record of what each module owns and must not use.

Every owned Python file is parsed (imports inside functions included) and each
import that falls under the module's ``must_not_import`` prefixes is a boundary
violation. Violations that existed when the manifests were written are listed
in ``known_violations`` and are the work list for the restructure; a new one
fails, and a listed one that has gone fails too, so the list stays true.
"""
import ast
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
MODULES = ROOT / "user_application/solutions/modules"
SOLUTIONS = ROOT / "user_application/solutions"


def manifests():
    return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(MODULES.glob("*.module.json"))]


def owned_python(module):
    for owned in module.get("owns", []):
        path = ROOT / owned
        if path.is_file() and path.suffix == ".py":
            yield path
        elif path.is_dir():
            yield from (p for p in sorted(path.rglob("*.py")) if "__pycache__" not in p.parts)


def imports(path):
    """Dotted names a file imports. ``from a.b import c`` yields both a.b and a.b.c,
    because c may be a submodule; relative imports are resolved against the file."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    package = path.relative_to(ROOT).with_suffix("").parts[:-1]
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name
        elif isinstance(node, ast.ImportFrom):
            base = package[:len(package) - node.level + 1] if node.level else ()
            module = ".".join([*base, *(node.module.split(".") if node.module else [])])
            if module:
                yield module
            for alias in node.names:
                yield f"{module}.{alias.name}" if module else alias.name


def violations(module):
    found = set()
    for path in owned_python(module):
        rel = path.relative_to(ROOT).as_posix()
        for name in imports(path):
            for prefix in module.get("must_not_import", []):
                if name == prefix or name.startswith(prefix + "."):
                    found.add(f"{rel} -> {name}")
    return found


@pytest.mark.parametrize("module", manifests(), ids=lambda m: m["module"])
def test_module_imports_stay_inside_its_boundary(module):
    found = violations(module)
    known = set(module.get("known_violations", []))
    assert not found - known, f"new boundary violations in {module['module']}: {sorted(found - known)}"
    assert not known - found, f"fixed violations still listed in {module['module']}: {sorted(known - found)}"


def test_each_path_belongs_to_one_module():
    owner = {}
    for module in manifests():
        for owned in module.get("owns", []):
            assert owned not in owner, f"{owned} is owned by {owner[owned]} and {module['module']}"
            owner[owned] = module["module"]


def test_available_modules_own_paths_that_exist():
    for module in manifests():
        if module.get("status", "available") == "planned":
            continue
        missing = [owned for owned in module["owns"] if not (ROOT / owned).exists()]
        assert not missing, f"{module['module']} owns missing paths {missing}"


def test_solutions_name_only_known_modules():
    known = {m["module"] for m in manifests()}
    for path in SOLUTIONS.glob("*/*/solution.json"):
        solution = json.loads(path.read_text(encoding="utf-8"))
        named = set(solution.get("requires", [])) | set(solution.get("optional", []))
        named |= {item["module"] for stage in solution.get("stages", []) for item in stage["items"] if "module" in item}
        assert named <= known, f"{path}: unknown modules {sorted(named - known)}"


def test_a_module_declares_every_module_it_imports():
    """`requires` is what an export bundle follows, so it must name every module a file imports."""
    import sys
    sys.path.insert(0, str(ROOT / "project_support/tools"))
    from export_solution import files_under, resolve
    modules = manifests()
    owner = {path.resolve(): m["module"] for m in modules for owned in m["owns"] for path in files_under(owned)}
    for module in modules:
        imported = {owner.get(target.resolve()) for path in owned_python(module)
                    for name in imports(path) if (target := resolve(name)) is not None}
        undeclared = imported - {None, module["module"]} - set(module.get("requires", []))
        assert not undeclared, f"{module['module']} imports from undeclared modules {sorted(undeclared)}"
