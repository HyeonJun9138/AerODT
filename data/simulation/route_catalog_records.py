"""Read-only sources for route-study copies. Retained report inputs are optional."""
import json
from pathlib import Path


class RouteCatalogRecords:
    def __init__(self, examples, workspace):
        self.examples = Path(examples)
        self.documents = Path(workspace) / "documents"

    def sources(self):
        sources = {}
        for folder in sorted(self.examples.glob("*")):
            ports, routes = folder / "vertiports.json", folder / "routes.json"
            if ports.is_file() and routes.is_file():
                sources[f"example/{folder.name}"] = (f"배포 예제 · {folder.name}", ports, routes, False)
        for ports in sorted(self.documents.glob("*/inputs/design_figure_snapshot.json")):
            routes = ports.with_name("routes.json")
            if routes.is_file():
                name = ports.parent.parent.name
                sources[f"snapshot/{name}"] = (f"보존 설계 · {name}", ports, routes, True)
        return sources

    def read(self, key):
        source = self.sources().get(key)
        if source is None:
            raise ValueError("source: 선택한 자료가 없습니다")
        name, ports, routes, saved = source
        try:
            records = json.loads(ports.read_text(encoding="utf-8"))["ports" if saved else "vertiports"]
            network = json.loads(routes.read_text(encoding="utf-8"))
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise ValueError("source: 시설 또는 항로 원본을 읽을 수 없습니다") from exc
        return name, records, network, saved
