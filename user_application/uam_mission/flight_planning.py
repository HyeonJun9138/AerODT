"""Prepare flight intent without starting a simulator or granting clearance."""
from digital_twin.model_library import flight_plan


class FlightPlanning:
    def __init__(self, *, vertiports, network, plans, profile=None, hangar=None):
        self._vertiports = vertiports
        self._network = network
        self._plans = plans
        # How fast the aircraft is flown, as the pilot set it. None means the
        # operating figures' own values.
        self._profile = profile
        self._hangar = hangar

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

    def build(self, body):
        if not isinstance(body, dict):
            raise ValueError('plan: JSON object expected')
        records, net = self._vertiports(), self._network()
        visual, spec = None, None
        key = body.get("visual_asset_id")
        if isinstance(key, str) and key.startswith("lab_"):
            spec = self.electric_design(key)
            visual = next((m for m in self._hangar.aam_models() if m["id"] == key), None)
            if not visual:
                raise ValueError("visual_asset_id: 시험실에서 최신 설계의 조건을 확인하세요.")
            if body.get("control_mode") == "manual":
                raise ValueError("control_mode: 직접 조종하려면 드론 비행장을 선택하세요.")
        request = flight_plan.validate_request(body, flight_plan.plan_options(records, net), electric=visual)
        plan = flight_plan.build_plan(request, records, net,
                                      electric=visual, design=spec,
                                      profile=self._profile() if self._profile else None)
        if visual:
            self._hangar.estimate_plan(plan, spec)
        mode=body.get('control_mode','autopilot')
        if mode not in ('autopilot','manual'):raise ValueError('control_mode: invalid mode')
        if mode=='manual':plan['control_mode']=mode
        return plan

    def prepare(self, body):
        # A new revision is a new immutable document, never an in-place edit.
        return self._plans.create(self.build(body))

    def ground_layouts(self):
        return self._vertiports()

    def get(self, plan_id):
        return self._plans.get(plan_id)

