"""Prepare flight intent without starting a simulator or granting clearance."""
from engine.simulation.route_clearance import deck_height, hover_over_roofs, resolve_height, sample_height
from models import flight_plan


class FlightPlanning:
    def __init__(self, *, vertiports, network, plans, profile=None, hangar=None, elevation=None, obstacles_for=None):
        self._vertiports = vertiports
        self._network = network
        self._plans = plans
        # How fast the aircraft is flown, as the pilot set it. None means the
        # operating figures' own values.
        self._profile = profile
        self._hangar = hangar
        # The ground of the city, and its buildings around a set of vertiports. Without them a flight leaves and reaches every
        # deck at the hover height of the deck itself.
        self._elevation = elevation
        self._obstacles_for = obstacles_for

    def options(self):
        options = flight_plan.plan_options(self._vertiports(), self._network())
        if self._hangar:
            options["visual_models"].extend(self._hangar.aam_models())
        return options

    def electric_design(self, key):
        if self._hangar:
            try:
                return self._hangar.get(key)["design"]
            except LookupError:
                pass
        raise ValueError("visual_asset_id: 저장된 설계를 찾을 수 없습니다.")

    def planned_design(self, plan):
        """The design a stored plan flies: with AVL's values as they were when it was made, or with the formulas."""
        aircraft = plan["aircraft"]
        solution = aircraft["electric_visual"].get("aerodynamics")
        spec = self.electric_design(aircraft["asset_id"])
        return dict(spec, aerodynamics=solution) if solution else spec

    def build(self, body):
        if not isinstance(body, dict):
            raise ValueError('plan: JSON object expected')
        records, net = self._vertiports(), self._network()
        visual, spec = None, None
        key = body.get("visual_asset_id")
        if isinstance(key, str) and key.startswith("lab_"):
            spec = self._hangar.flown(self.electric_design(key))
            visual = next((m for m in self._hangar.aam_models() if m["id"] == key), None)
            if not visual:
                raise ValueError("visual_asset_id: 설계 조건 미충족, 설계에서 확인 필요")
            if body.get("control_mode") == "manual":
                raise ValueError("control_mode: 내 설계 기체는 자동 비행 전용")
            if "aerodynamics" in spec:
                visual = dict(visual, aerodynamics=spec["aerodynamics"])  # the plan flies with it whatever is found later
        request = flight_plan.validate_request(body, flight_plan.plan_options(records, net), electric=visual)
        profile = self._profile() if self._profile else None
        plan = flight_plan.build_plan(request, records, net, electric=visual, design=spec, profile=profile)
        raised = self._over_the_roofs(plan, records)
        if raised:
            plan = flight_plan.build_plan(request, raised, net, electric=visual, design=spec, profile=profile)
        if visual:
            self._hangar.estimate_plan(plan, spec)
        mode=body.get('control_mode','autopilot')
        if mode not in ('autopilot','manual'):raise ValueError('control_mode: invalid mode')
        if mode=='manual':plan['control_mode']=mode
        return plan

    def _over_the_roofs(self, plan, records):
        """The vertiports with the hover heights at which this flight passes the roofs beside its way out and its way in, or
        None when it passes them already."""
        if self._elevation is None or self._obstacles_for is None:
            return None

        def ground(latitude, longitude, fallback):
            return sample_height(self._elevation, latitude, longitude, fallback)

        def deck_at(vertiport):
            return deck_height(ports[vertiport]["layout"], ground)

        ports, obstacles, heights = {record["id"]: record for record in records}, self._obstacles_for(records), {}
        paths = {leg["stage"]: leg["path"] for leg in plan["legs"]}
        for stage, near, far, key in (("climb", 0, -1, "takeoff_height_m"), ("descent", -1, 0, "landing_height_m")):
            if stage not in paths:
                continue
            place = {end: (point[1], point[0], resolve_height(point[2], point[3], point[1], point[0], 0.0, deck_at, ground))
                     for end, point in ((near, paths[stage][near]), (far, paths[stage][far]))}
            hover, vertiport = paths[stage][near][2], paths[stage][near][3].partition(":")[2]
            deck = (*place[near][:2], place[near][2] - hover)
            wanted = hover_over_roofs(obstacles, ground, deck, place[far], hover)
            if wanted > hover:
                heights.setdefault(vertiport, {})[key] = wanted
        return [dict(record, **heights.get(record["id"], {})) for record in records] if heights else None

    def prepare(self, body):
        # A new revision is a new immutable document, never an in-place edit.
        return self._plans.create(self.build(body))

    def ground_layouts(self):
        return self._vertiports()

    def get(self, plan_id):
        return self._plans.get(plan_id)

