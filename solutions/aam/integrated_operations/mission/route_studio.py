"""The route studio's use cases: check a drawn network, run a day of traffic over
it, open the stored network as a starting point, keep the study. Composition
only: the network rules live in `model_library.route_design`, the timetable in
`simulation.route_traffic`, the file in the records object handed in.
"""
from models import route_design, vertiport_layout
from engine.simulation import route_traffic


class RouteStudio:
    def __init__(self, records, existing=None, catalog_records=None):
        """`existing()` returns (map vertiport records, stored route network) or None when there is none."""
        self._records = records
        self._existing = existing
        self._catalog_records = catalog_records

    @staticmethod
    def describe():
        return {"schema_version": 1, "network": route_design.describe(), **{
            key: value for key, value in route_traffic.describe().items() if key != "schema_version"}}

    @staticmethod
    def _object(body):
        if not isinstance(body, dict):
            raise ValueError("body: JSON object expected")
        return body

    @staticmethod
    def _drawn(network):
        return {"network": network, "checks": route_design.check(network)}

    def check(self, body):
        return self._drawn(route_design.validate(self._object(body).get("network")))

    def analyze(self, body):
        body = self._object(body)
        return route_traffic.analyze(body.get("network"), body.get("traffic"))

    def existing(self):
        """The stored map network as a study network; it is copied, never written back."""
        found = self._existing() if self._existing else None
        if not found:
            raise ValueError("existing: 저장된 항로망이 없습니다")
        vertiports, routes = found
        if not vertiports:
            return self._drawn(route_design.from_existing(vertiports, routes, "기존 시뮬레이션 환경"))
        return self._drawn(route_design.import_catalog(None, "active", vertiports, routes,
                               [p["id"] for p in vertiports], "기존 시뮬레이션 환경"))

    def _source(self, key):
        if key == "active" and self._existing:
            found = self._existing()
            if found:
                records, routes = found
                return "현재 저장된 지도", records, routes, False
        if self._catalog_records and isinstance(key, str):
            return self._catalog_records.read(key)
        raise ValueError("source: 선택한 자료가 없습니다")

    def catalog(self, source="active"):
        sources = {"active": "현재 저장된 지도"} if self._existing else {}
        if self._catalog_records:
            sources.update({key: row[0] for key, row in self._catalog_records.sources().items()})
        entries = []
        if source == "active" and source not in sources:
            source = next(iter(sources), None)
        if source is not None and source not in sources:
            raise ValueError("source: 선택한 자료가 없습니다")
        if source in sources:
            _, records, _, saved = self._source(source)
            entries = [{"id": p["id"], "name": p["name"], "group": p.get("group") or "미분류",
                        "stands": p.get("gates", 1), "fatos": len(p.get("fatos", [])),
                        "latitude": p["latitude"], "longitude": p["longitude"],
                        "deck_kind": "saved" if saved and p.get("layout") else "generated"} for p in records]
        return {"source": source, "sources": [{"id": key, "name": value} for key, value in sources.items()], "facilities": entries}

    def import_facilities(self, body):
        body = self._object(body)
        source = body.get("source")
        name, records, routes, saved = self._source(source)
        ids = body.get("ids")
        network = route_design.import_catalog(body.get("network"), source, records, routes, ids, name, saved)
        if body.get("network") is None:
            groups = sorted({r.get("group") or "미분류" for r in records if r["id"] in ids})
            network["name"] = f"{', '.join(groups)} 항로망"[:80]
        return self._drawn(network)

    def footprint(self, body):
        if "source" in self._object(body):
            _, records, _, saved = self._source(body["source"])
            record = next((p for p in records if p["id"] == body.get("id")), None)
            if record is None:
                raise ValueError("id: 선택한 시설이 없습니다")
            layout = record.get("layout")
            if not layout:
                layout = vertiport_layout.generate_layout(vertiport_layout.validate_definition(record))
            return {"deck": route_design.deck_outline(layout), "kind": "saved" if saved and record.get("layout") else "generated"}
        port = route_design.validate({"vertiports": [self._object(body).get("facility")]})["vertiports"][0]
        return {"deck": route_design.facility_deck(port), "kind": port.get("deck_kind", "generated")}

    def export(self, body):
        network = route_design.validate(self._object(body).get("network"))
        # The stored form of a vertiport holds a number of stands and no drawing: more than the layout can place would be lost.
        for port in network["vertiports"]:
            if port["stands"] > vertiport_layout.MAX_GATES:
                route_design.facility_deck({key: value for key, value in port.items() if key not in ("deck", "deck_kind")})
        return route_design.to_existing(network)

    def _study(self, body):
        body = self._object(body)
        network = route_design.validate(body.get("network"))
        return {"name": network["name"], "network": network, "traffic": route_traffic.validate_traffic(body.get("traffic"), network)}

    def list(self):
        return [{"id": item["id"], "name": item.get("name", item["id"]), "updated_at": item.get("updated_at"),
                 "vertiports": len(item["network"]["vertiports"]), "links": len(item["network"]["links"])}
                for item in self._records.list()]

    def get(self, identifier):
        record = self._records.get(identifier)
        if record is None:
            return None
        study = self._study(record)
        return {**record, **study, "checks": route_design.check(study["network"])}

    def create(self, body):
        return self._records.create(self._study(body))

    def update(self, identifier, body):
        return self._records.update(identifier, self._study(body))

    def delete(self, identifier):
        return self._records.delete(identifier)
