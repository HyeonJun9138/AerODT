"""Prepare and start a private run from one immutable, generated plan."""

from collections import OrderedDict
from copy import deepcopy
from threading import Lock
from time import monotonic
from uuid import uuid4

from digital_twin.contracts import flight_weather


class IntegratedOperations:
    """Keep a bounded set of recent plans so start reuses the reviewed inputs."""

    _plan_fields = ("network", "flights", "traffic", "summary", "decisions", "rulebook_name", "warnings",
                    "route_study", "region", "region_name")
    _plan_capacity = 16
    _plan_ttl_s = 3600

    def __init__(self, planner, runner):
        self.planner = planner
        self.runner = runner
        self._plans = OrderedDict()
        self._lock = Lock()

    def options(self):
        return {**self.planner.options(), "speeds": list(self.runner.speeds)}

    def demand(self, body):
        return self.planner.demand(body)

    def environment(self, body):
        return self.planner.environment(body)

    def plan(self, body):
        plan = self.planner.plan(body)
        plan_id = uuid4().hex
        with self._lock:
            now = monotonic()
            self._prune(now)
            self._plans[plan_id] = (now + self._plan_ttl_s, plan)
        return {
            "plan_id": plan_id,
            **{key: plan[key] for key in self._plan_fields if key in plan},
            "scene": {"vertiports": plan.get("scenario_vertiports", []), "network": plan.get("scenario_network")},
        }

    def _prune(self, now):
        while self._plans:
            expires, _ = next(iter(self._plans.values()))
            if expires > now and len(self._plans) < self._plan_capacity:
                break
            self._plans.popitem(last=False)

    def start(self, body):
        plan_id = body.get("plan_id")
        if not isinstance(plan_id, str) or not plan_id:
            raise ValueError("비행계획을 먼저 생성하세요.")
        with self._lock:
            entry = self._plans.get(plan_id)
            if entry is None or entry[0] <= monotonic():
                self._plans.pop(plan_id, None)
                return None
            plan = entry[1]
        if not plan.get("schedule"):
            raise ValueError("재생할 수 있는 비행계획이 없습니다. 수요와 항로망, 적용한 규칙을 확인하세요.")
        run_plan = deepcopy(plan)
        run_plan.update(flight_weather.fields(body.get("flight_weather")))
        return self.runner.start(run_plan)

    def status(self, run_id):
        return self.runner.status(run_id)

    def control(self, run_id, command):
        return self.runner.control(run_id, command)
