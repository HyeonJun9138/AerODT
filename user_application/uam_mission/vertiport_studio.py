"""The vertiport studio's use cases: start from a pattern, check a drawing, run
it full, keep the study. Composition only: the design rules live in
`model_library.vertiport_design`, the schedule in `simulation.vertiport_capacity`
and the file in the records object handed in.
"""
import math

from digital_twin.model_library import terminal_design, vertiport_design, vertiport_layout
from digital_twin.simulation import terminal_flow, vertiport_capacity

# Seats by the design aircraft's size, as the vehicle classes describe them (vertiport_layout.VEHICLE_CLASSES):
# D 16 m six seats and more, D 12 m four or five, D 8 m two.
SEATS_BY_D = ((16.0, 6), (12.0, 4), (0.0, 2))


def region_of(group):
    """The area a vertiport is grouped under, as the operator says it: the capital area is 서울권, every 울산 group
    (울산, 울산 실증) is 울산권, and any other group is its own."""
    group = (group or "").strip() or vertiport_layout.DEFAULT_GROUP
    if group.startswith("울산"):
        return "울산권"
    if group.startswith(("수도권", "서울", "인천", "경기")):
        return "서울권"
    return group


class VertiportStudio:
    def __init__(self, records, installed=None):
        """`installed()` returns the map's vertiports (definition and layout), the presets a study may start from."""
        self._records = records
        self._installed = installed

    @staticmethod
    def describe():
        return {"schema_version": 1, "design": vertiport_design.describe(), "terminal": terminal_design.describe(), **{
            key: value for key, value in vertiport_capacity.describe().items() if key != "schema_version"}}

    @staticmethod
    def _object(body):
        if not isinstance(body, dict):
            raise ValueError("body: JSON object expected")
        return body

    @staticmethod
    def _drawn(design):
        return {"design": design, "dimensions": vertiport_design.dimensions(design),
                "bounds_m": vertiport_design.bounds(design), "checks": vertiport_design.check(design)}

    def template(self, body):
        body = self._object(body)
        design = vertiport_design.template(pattern=body.get("pattern", "row"), stands=body.get("stands", 4),
                                           fatos=body.get("fatos", 1), vehicle_d_m=body.get("vehicle_d_m", 12.0),
                                           name=body.get("name", "새 버티포트"))
        return self._drawn(design)

    def check(self, body):
        return self._drawn(vertiport_design.validate(self._object(body).get("design")))

    def layout(self, body):
        """The design as the map would draw it (display only)."""
        return {"layout": vertiport_design.layout(self._object(body).get("design"))}

    # ---- the terminal floor: what passengers walk through on the way to and from the deck ----
    @staticmethod
    def _stands(body):
        design = body.get("design")
        return [stand["id"] for stand in vertiport_design.validate(design)["stands"]] if design is not None else None

    @staticmethod
    def fitted_terminal(design):
        """The passenger floor of this deck: the storey under it at its size and in its shape, a gate at every stand's
        core (`terminal_design.fit`)."""
        stands = [stand["id"] for stand in design["stands"]]
        storey = vertiport_design.terminal_storey(design)
        name = f"{design['name']} 터미널"[:80]
        if not stands or not storey:
            return terminal_design.template(stands or ["G1"], name)
        return terminal_design.fit(storey, stands, name, {stand["id"]: (stand["x"], stand["y"]) for stand in design["stands"]})

    def terminal_template(self, body):
        """A floor for the deck: fitted to it when the deck is given, else the small floor of its own."""
        body = self._object(body)
        design = vertiport_design.validate(body["design"]) if body.get("design") is not None else None
        stands = [stand["id"] for stand in design["stands"]] if design else ["G1"]
        terminal = self.fitted_terminal(design) if design and body.get("fit", True) else terminal_design.template(stands)
        return {"terminal": terminal, "checks": terminal_design.check(terminal, stands)}

    # ---- presets: the vertiports already installed on the map, to start a study from -------------------------
    def _installed_records(self):
        records = self._installed() if self._installed else None
        return [record for record in records or [] if isinstance(record, dict) and record.get("id")]

    @staticmethod
    def _preset_design(record):
        layout = record.get("layout") or vertiport_layout.generate_layout(vertiport_layout.validate_definition(record))
        # Arrivals and departures that would pass low over another pad are turned clear of it where there is room.
        return vertiport_design.clear_bearings(vertiport_design.from_layout(layout, str(record.get("name") or record["id"])[:80]))

    @staticmethod
    def _sketch(design):
        """What a preset's card draws: its pads and taxi links in the design's own metres."""
        located = vertiport_design.points(design)
        return {"bounds_m": vertiport_design.bounds(design), "d_m": design["vehicle_d_m"],
                "fatos": [[f["x"], f["y"]] for f in design["fatos"]], "stands": [[s["x"], s["y"]] for s in design["stands"]],
                "links": [[located[l["from"]]["x"], located[l["from"]]["y"], located[l["to"]]["x"], located[l["to"]]["y"]]
                          for l in design["links"]]}

    def presets(self):
        out = []
        for record in self._installed_records():
            try:
                design = self._preset_design(record)
            except (ValueError, KeyError, TypeError):
                continue                                  # a map record this version cannot draw is not offered
            group = (record.get("group") or "").strip() or vertiport_layout.DEFAULT_GROUP
            box = design and vertiport_design.bounds(design)
            out.append({"id": record["id"], "name": design["name"], "group": group, "region": region_of(group),
                        "stands": len(design["stands"]), "fatos": len(design["fatos"]), "style": design["style"],
                        "deck_height_m": design["deck_height_m"], "vehicle_d_m": design["vehicle_d_m"],
                        "pattern": record.get("pattern"), "size_m": [round(box[2] - box[0]), round(box[3] - box[1])],
                        "sketch": self._sketch(design)})
        return out

    def preset(self, identifier):
        """A study started from an installed vertiport: its deck as drawn on the map, how it is run with half its
        stands already holding an aircraft (as the route study's automatic fleet), and the passenger floor under it.
        None for a vertiport that is not installed."""
        record = next((r for r in self._installed_records() if r["id"] == identifier), None)
        if record is None:
            return None
        design = self._preset_design(record)
        stands = [stand["id"] for stand in design["stands"]]
        seats = next(count for size, count in SEATS_BY_D if design["vehicle_d_m"] >= size)
        operations = vertiport_capacity.validate_operations({
            "seats": seats,
            "initial_stands": [{"stand": stand, "ready_s": 0.0} for stand in stands[:max(1, math.ceil(len(stands) / 2))]]})
        terminal = self.fitted_terminal(design)
        group = (record.get("group") or "").strip() or vertiport_layout.DEFAULT_GROUP
        return {**self._drawn(design), "operations": operations, "fees": vertiport_capacity.validate_fees(),
                "terminal": terminal, "terminal_checks": terminal_design.check(terminal, stands),
                "source": {"id": record["id"], "name": design["name"], "group": group, "region": region_of(group)}}

    def terminal_check(self, body):
        body = self._object(body)
        stands = self._stands(body)
        terminal = terminal_design.validate(body.get("terminal"), stands)
        return {"terminal": terminal, "checks": terminal_design.check(terminal, stands or [])}

    def terminal_analyze(self, body):
        """The deck's schedule (as `analyze`), then the passengers of every flight through the terminal."""
        body = self._object(body)
        design = vertiport_design.validate(body.get("design"))
        stands = [stand["id"] for stand in design["stands"]]
        terminal = terminal_design.validate(body.get("terminal"), stands)
        replications = body.get("replications", 10)
        seed = body.get("seed", 1)
        for value, field, high in ((replications, "replications", terminal_flow.MAX_REPLICATIONS), (seed, "seed", 2 ** 31)):
            if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= high:
                raise ValueError(f"{field}: whole number from 1 to {high}")
        deck = vertiport_capacity.analyze(design, body.get("operations"), body.get("fees"))
        operations = vertiport_capacity.validate_operations(body.get("operations"))
        flow = terminal_flow.simulate(terminal, deck["timeline"]["flights"], operations, replications=replications, seed=seed,
                                      window=(0.0, deck["timeline"]["window_s"]))
        return {**flow, "terminal": terminal, "checks": terminal_design.check(terminal, stands),
                "deck": {"summary": deck["summary"], "window_s": deck["timeline"]["window_s"]}}

    def analyze(self, body):
        body = self._object(body)
        result = vertiport_capacity.analyze(body.get("design"), body.get("operations"), body.get("fees"))
        return {**result, "dimensions": vertiport_design.dimensions(result["design"]),
                "bounds_m": vertiport_design.bounds(result["design"])}

    def _study(self, body):
        body = self._object(body)
        design = vertiport_design.validate(body.get("design"))
        study = {"name": design["name"], "design": design,
                 "operations": vertiport_capacity.validate_operations(body.get("operations")),
                 "fees": vertiport_capacity.validate_fees(body.get("fees"))}
        if body.get("terminal") is not None:          # optional: a study saved before the terminal has none
            study["terminal"] = terminal_design.validate(body["terminal"], [stand["id"] for stand in design["stands"]])
        return study

    def list(self):
        return [{"id": item["id"], "name": item.get("name", item["id"]), "updated_at": item.get("updated_at"),
                 "fatos": len(item["design"]["fatos"]), "stands": len(item["design"]["stands"])}
                for item in self._records.list()]

    def get(self, identifier):
        record = self._records.get(identifier)
        if record is None:
            return None
        # A study saved by an earlier version is read through today's rules.
        study = self._study(record)
        return {**record, **study, **self._drawn(study["design"])}

    def create(self, body):
        return self._records.create(self._study(body))

    def update(self, identifier, body):
        return self._records.update(identifier, self._study(body))

    def delete(self, identifier):
        return self._records.delete(identifier)
