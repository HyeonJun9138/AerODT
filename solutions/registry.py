"""Which solutions this installation can open, read from the solution profiles.

A module is installed when every path it owns exists in this tree; a module
marked ``planned`` is not built anywhere yet. A solution's state follows from
its entry and required modules, and each stage item's state from the module it names.
Nothing here starts, stops or changes a simulation: it only reads files.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

SCHEMA_VERSION = 1
ROOT = Path(__file__).resolve().parents[1]
SOLUTION_ROOT = ROOT / "solutions"
MODULE_ROOT = ROOT / "platform" / "modules"
STATES = ("ready", "needs_link", "not_installed", "planned")


@dataclass(frozen=True)
class ModuleState:
    module: str
    label: str
    group: str
    status: str
    installed: bool
    missing: tuple[str, ...]

    @property
    def state(self) -> str:
        if self.status == "planned":
            return "planned"
        return "installed" if self.installed else "missing"


def _read(path: Path) -> dict:
    body = json.loads(path.read_text(encoding="utf-8"))
    if body.get("schema_version") != SCHEMA_VERSION:
        raise ValueError(f"unsupported manifest schema: {path}")
    return body


def load_modules(root: Path = ROOT, folder: Path = MODULE_ROOT, *, runtime_only=False) -> dict[str, ModuleState]:
    modules = {}
    for path in sorted(folder.glob("*.module.json")):
        body = _read(path)
        owned = body.get("owns", [])
        if runtime_only:
            # The image contains each runtime and its versioned assets. Source
            # checkouts still require every test, design record and build tool.
            support = ("tests/", "docs/", "tools/",
                       "tools/deployment/")
            owned = [item for item in owned if not item.startswith(support)]
        missing = tuple(item for item in owned if not (root / item).exists())
        status = body.get("status", "available")
        if status not in ("available", "planned"):
            raise ValueError(f"unknown module status {status!r}: {path}")
        modules[body["module"]] = ModuleState(body["module"], body.get("label", body["module"]),
                                              body.get("group", ""), status, not missing, missing)
    return modules


def solution_paths(folder: Path = SOLUTION_ROOT) -> list[Path]:
    return sorted(folder.glob("*/profiles/*/solution.json"))


def load_solutions(folder: Path = SOLUTION_ROOT) -> list[dict]:
    return [_read(path) for path in solution_paths(folder)]


def find_solution(selector: str) -> tuple[Path, dict]:
    """Find an existing domain/id or a solution group/id from the command line."""
    group, separator, sid = selector.partition("/")
    if not (group and separator and sid and "/" not in sid):
        raise ValueError(f"expected group/id or domain/id, got {selector!r}")
    matches = []
    for path in solution_paths():
        spec = _read(path)
        if spec["solution"] == sid and group in (spec["domain"], path.parents[2].name):
            matches.append((path, spec))
    if len(matches) != 1:
        raise ValueError(f"unknown or ambiguous solution: {selector}")
    return matches[0]


def _solution_state(solution: dict, modules: dict[str, ModuleState]) -> tuple[str, list[str]]:
    required = solution.get("requires", [])
    unknown = [m for m in required if m not in modules]
    if unknown:
        raise ValueError(f"{solution['solution']}: unknown modules {unknown}")
    planned = [m for m in required if modules[m].state == "planned"]
    missing = [m for m in required if modules[m].state == "missing"]
    if solution.get("entry") == "planned" or planned:
        return "planned", planned
    if missing:
        return "not_installed", missing
    return ("needs_link" if solution.get("needs_link") else "ready"), []


def _item_state(item: dict, modules: dict[str, ModuleState]) -> str:
    module = modules.get(item.get("module", ""))
    if module is not None and module.state != "installed":
        return "planned" if module.state == "planned" else "not_installed"
    if item.get("locked"):
        # The feature exists but is being reshaped for this solution; shown, not yet opened.
        return "locked"
    return "ready" if item.get("opens") else "planned"


def describe(root: Path = ROOT, *, runtime_only=False) -> dict:
    """The read-only body of ``GET /api/v1/solutions``."""
    modules = load_modules(root, runtime_only=runtime_only)
    solutions = []
    for solution in sorted(load_solutions(), key=lambda s: (s["domain"], s.get("order", 99), s["solution"])):
        state, blocking = _solution_state(solution, modules)
        stages = [{**stage, "items": [{**item, "state": _item_state(item, modules)} for item in stage["items"]]}
                  for stage in solution.get("stages", [])]
        solutions.append({
            "id": solution["solution"], "domain": solution["domain"],
            # The card of home's ring that lists it; the domain it runs in unless it says otherwise
            # (ADR 20261203_home_domains).
            "home_domain": solution.get("home_domain", solution["domain"]),
            # Its place among the solutions listed under that card, which may run in other domains.
            "order": solution.get("order", 99),
            "label": solution["label"],
            "line": solution.get("line", ""), "icon": solution.get("icon", ""), "time": solution.get("time", ""),
            "state": state, "blocking_modules": blocking, "stages": stages,
            "study_types": solution.get("study_types", []),
            "library": solution.get("library", True),
            # "modes" opens a mode picker; "planned" has no published workspace.
            "entry": solution.get("entry", "workspace"),
            **({"default_mode": solution["default_mode"]} if "default_mode" in solution else {}),
        })
    return {
        "schema_version": SCHEMA_VERSION,
        "solutions": solutions,
        "modules": [{"id": m.module, "label": m.label, "group": m.group, "state": m.state}
                    for m in modules.values()],
    }
