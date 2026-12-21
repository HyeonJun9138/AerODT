"""Application pilot execution: one incremental native pilot per active flight.

The sequencer supplies permission; the pilot reads its own physical state and
flies its supplied route. This adapter never interpolates an airborne position.
Each route pins the same aircraft model used by planning and manual flight.
"""
import math
import os
import threading
from concurrent.futures import Future, ThreadPoolExecutor, as_completed


class BatchResult:
    """One aircraft's answer out of a pool task that flew several.

    The same `result()` a Future gives: the sample, or the exception that
    aircraft's step raised, re-raised as it was. Nothing about one aircraft
    reaches another; they merely share the thread that flew them.
    """
    __slots__ = ('_future', '_index')

    def __init__(self, future, index):
        self._future, self._index = future, index

    def done(self):
        return self._future.done()

    def result(self, timeout=None):
        ok, value = self._future.result(timeout)[self._index]
        if ok:
            return value
        raise value

def _refused(error, count):
    """A finished pool task whose `count` aircraft were never flown: each
    answers with `error` (a hand-over the pool refused)."""
    answer = Future()
    answer.set_result([(False, error)] * count)
    return answer


from communication.python import native_pilot
from communication.python import processor_classes
from user_application.uam_mission.traffic_awareness import TrafficAwareness
from user_application.uam_mission import approach_separation
from user_application.uam_mission import route_eta
from digital_twin.contracts import flight_weather as station
from digital_twin.contracts.prediction import PredictionWaypoint
from digital_twin.model_library.flight_plan import HOVER_CAPTURE_M, ROUTE_CAPTURE_M, haversine_m, waypoint_capture_m
from digital_twin.model_library import vehicle_flight_models

# Dynamics that cost several times a conventional airframe per step: the front
# tilt-rotor takes 4-6 ms of a performance core for a 0.2 s step, twice that on
# an efficiency core, against about 1 ms for conventional1600. With lanes on,
# each is flown alone on a lane. The dynamics decide, not a measured step time:
# on a busy host light aircraft measured slow and took the lanes first.
HEAVY_VARIANTS = ("front_tiltrotor_operational", "joby_tiltrotor", "amvlab_tiltrotor", "kp2a_tiltrotor")


def _native_variant(route):
    """The compiled dynamics a route is flown with, or None when it names no known model."""
    identifier = getattr(route, 'flight_model', None)
    if not identifier:
        return None
    try:
        return vehicle_flight_models.model(identifier).native_variant
    except (ValueError, KeyError, OSError):
        return None


def _arrival_readback(row, now_s):
    """The automatic PIC's assessment of the current PSU slot and available energy."""
    def number(value):
        return value if type(value) in (int, float) and math.isfinite(value) else None

    forecast = row['psu_forecast']
    soc = number(forecast.get('touchdown_soc_pct'))
    reserve, critical = (number(forecast.get(key)) for key in ('reserve_soc_pct', 'critical_soc_pct'))
    wait = number(forecast.get('expected_wait_s'))
    direct, burn = number(row.get('unimpeded_soc_pct')), number(row.get('hold_soc_pct_per_s'))
    level, reason = None, '접지 잔량 판단 자료 부족'
    if None not in (soc, reserve, critical) and 0 <= critical <= reserve <= 100 and 0 <= soc <= 100:
        if soc < critical:
            level, reason = 'critical', '위험 잔량 미달 예상, 조종사 도착 잔량 보고'
        elif soc < reserve:
            level, reason = 'reserve', '예비 잔량 미달 예상, 조종사 도착 잔량 보고'
        else:
            level, reason = 'normal', '접지 예측 잔량이 예비 기준 이상'
    budget_known = level is not None and direct is not None and burn is not None and burn > 0
    return dict(fato=row['arrival_fato'], order=row['psu_order'], reported_s=round(now_s, 1),
                expected_wait_s=wait, touchdown_soc_pct=soc, reserve_soc_pct=reserve,
                critical_soc_pct=critical, level=level, reason=reason,
                reserve_hold_budget_s=round(max(0., (direct-reserve)/burn), 1) if budget_known else None,
                critical_hold_budget_s=round(max(0., (direct-critical)/burn), 1) if budget_known else None)


class ScenarioPilots:
    mode = "native-fastphysics-simpleflight"

    @classmethod
    def for_operating_day(cls, library, budgets, policy=None):
        """The operating day's pilots: the host's physics budget, with lanes for
        heavy aircraft on the performance cores when the host CPU is hybrid."""
        workers = budgets['scenario_physics_workers']
        fast = int(budgets.get('scenario_physics_fast_workers') or 0)
        placement = None
        performance = processor_classes.performance_sets() if fast else None
        if performance:
            # The lanes share every performance core but the first, which is
            # left to the thread that runs the day; Windows picks among them.
            # Pinning a lane to a single processor made it wait whenever that
            # processor was busy with anything else. The general pool stays
            # unpinned: kept to the efficiency cores it queued behind whatever
            # else ran there, and was not faster when they were free.
            lanes = performance[1:] if fast < len(performance) else performance
            placement = {'fast': tuple(ident for unit in lanes for ident in unit), 'general': None}
        return cls(library, workers=workers, policy=policy, fast_workers=fast, placement=placement)

    def __init__(self, library, workers=None, policy=None, fast_workers=0, placement=None):
        self.library = library
        # What the operator moved on the pilot's decision chart. The flat array
        # is built once: it is the same for every flight of the day, and an
        # aircraft already in the air keeps the numbers it launched with.
        self.policy = dict(policy or {})
        self.tuning = native_pilot.tuning_array(self.policy)
        self.flight_weather = None
        self._weather_key = ()
        self.tunable = bool(getattr(library, "tunable", False))
        self.flights = {}
        self.awareness = TrafficAwareness()
        # Explicit deployment budgets may use larger hosts. Keep the legacy
        # default for standalone callers; the dashboard supplies its host budget.
        self.workers = max(1, min(64, int(workers) if workers is not None else min(8, max(1, (os.cpu_count() or 2)//2))))
        self._pool = None
        self._forecast_pool = None
        # Lanes, opt-in: `fast_workers` of the workers each fly one heavy
        # aircraft at a time, and `placement` ({'fast': CPU set ids, 'general':
        # CPU set ids or None}) pins the lane threads, and optionally the
        # others, to those processors. A pin that fails leaves the thread where
        # Windows puts it. Which thread flies an aircraft never changes what
        # it flies: each aircraft owns its runtime, is stepped once per
        # request and is answered in request order, as before.
        self.fast_workers = max(0, min(self.workers - 1, int(fast_workers or 0)))
        self.placement = placement if self.fast_workers else None
        self._fast_pool = None
        self._fast_free = threading.Semaphore(self.fast_workers)
        self._lane_lock = threading.Lock()
        self._lane_report = {}
        self._heavy = set()

    # What an entry forecast is keyed by: the airborne route and the heading it
    # is flown from.  The forecast stops as soon as the pilot selects the first
    # descent segment, so arrival geometry from that segment onward cannot
    # affect the answer.  Keeping that unused suffix in the key used to fly the
    # same cruise two or four times merely because the destination had several
    # FATOs.
    @staticmethod
    def _entry_key(route, heading):
        end = route.descent_index if route.descent_index is not None else len(route.phases)
        identifier = getattr(route, 'flight_model', None)
        model_key = vehicle_flight_models.model(identifier).cache_key if identifier else None
        return (model_key, tuple((p.stage,tuple(tuple(point) for point in p.points),p.speed_mps) for p in route.phases[:end]
                      if p.stage not in ('gate_out','gate_in','charge','parked')),round(heading or 0.,3))

    def set_departure_weather(self, sample, assets):
        """Bind one immutable input for this day's flights and rehearsals."""
        if self.flights:
            raise ValueError("flight_weather: 비행 중에는 기상을 바꿀 수 없습니다.")
        weather = station.normalize(sample)
        libraries = (self.library.for_weather(weather is not None)
                     if hasattr(self.library, "for_weather") else self.library)
        if weather is not None:
            for asset in set(assets):
                library = libraries
                if hasattr(library, "for_model"):
                    model = vehicle_flight_models.for_aircraft(asset)
                    try:
                        library = library.for_model(model.id)
                    except (RuntimeError, OSError) as error:
                        raise ValueError(f"flight_weather: {error}") from error
                if not getattr(library, "create_weather_v1", None):
                    raise ValueError(f"flight_weather: {asset} 비행 엔진을 다시 빌드하고 서버를 재시작하세요.")
        self.library = libraries
        self.flight_weather = weather
        self._weather_key = (station.wire_values(weather),) if weather is not None else ()

    def _entry_cache(self):
        cache=getattr(self,'_entry_estimates',None)
        if cache is None:self._entry_estimates={};cache=self._entry_estimates
        return cache

    # The rehearsal itself: an independent native pilot flown from the stand
    # until it reaches the descent, in two-second steps, up to forty minutes.
    # It owns its own runtime, so several of these can fly at once on
    # different threads; the DLL releases the GIL while it works.
    def _forecast_entry(self, route, heading):
        if route.descent_index is None:
            return None
        try:
            forecast = FlightPilot(self.library, route, heading, self.policy, self.tuning,
                                   **station.fields(getattr(self, "flight_weather", None)))
        except (RuntimeError,ValueError,OSError):
            return None
        try:
            for elapsed in range(2,2401,2):
                sample=forecast.advance(2.)
                if sample['phase_index']>=route.descent_index:
                    return float(elapsed)
            return None
        except (RuntimeError,ValueError,OSError):
            return None
        finally:forecast.close()

    def cached_entry_estimate(self, route, heading):
        """Read prepared timing only; optional successful precision takes precedence."""
        key = self._estimate_key(route, heading)
        precise = self._precise_cache().get(key)
        return precise if precise is not None else self._entry_cache().get(key)

    def _estimate_key(self, route, heading):
        performance = vehicle_flight_models.eta_performance(getattr(route, 'flight_model', None))
        return (self._route_entry_key(route, heading), tuple(sorted(self.policy.items())),
                tuple(sorted(performance.items()))) + getattr(self, "_weather_key", ())

    # `_entry_key` walks every airborne point of the route, and dispatch asks
    # for the same route objects many times a step. Routes are built once and
    # never edited, so the walk is kept per route object (the entry holds the
    # route, so its id is not reused while kept) and redone for any other
    # heading, heading type or zero sign; a NaN heading never matches. The
    # estimate caches are read and filled exactly as before.
    def _route_entry_key(self, route, heading):
        kept = getattr(self, '_route_keys', None)
        if kept is None:
            kept = self._route_keys = {}
        hit = kept.get(id(route))
        if (hit is not None and hit[0] is route and type(hit[1]) is type(heading) and hit[1] == heading
                and (type(heading) is not float or math.copysign(1.0, heading) == math.copysign(1.0, hit[1]))):
            return hit[2]
        key = self._entry_key(route, heading)
        if len(kept) >= 1024:
            kept.clear()
        kept[id(route)] = (route, heading, key)
        return key

    def _precise_cache(self):
        if not hasattr(self, '_precise_entry_estimates'):
            self._precise_entry_estimates = {}
        return self._precise_entry_estimates

    def prepare_entry_estimate(self, route, heading):
        """Default admission is immediately ready, even for an unwarmed route."""
        self.estimate_to_entry(route, heading)
        return True

    def estimate_to_entry(self, route, heading):
        """Fast nominal timing; never instantiate or advance a native pilot."""
        key = self._estimate_key(route, heading)
        cache = self._entry_cache()
        if key not in cache:
            if len(cache) >= 1024:
                cache.clear()
            cache[key] = route_eta.remaining_seconds(route, self.policy, heading=heading,
                                                     end_index=route.descent_index)
        return self.cached_entry_estimate(route, heading)

    def estimate_many(self, requests, on_progress=None):
        """Prepare cheap unique route ETAs. Native physics is reserved for flight."""
        requests = list(requests)
        # Keep fail-fast model deployment validation; loading a DLL does not
        # create a runtime or perform any flight integration.
        if hasattr(self.library, 'for_model'):
            for identifier in {getattr(route, 'flight_model', None) for route, _ in requests}:
                self.library.for_model(identifier)
        unique = {self._estimate_key(route, heading): (route, heading) for route, heading in requests}
        if on_progress and unique:
            on_progress(0, len(unique))
        for done, (route, heading) in enumerate(unique.values(), 1):
            self.estimate_to_entry(route, heading)
            if on_progress:
                on_progress(done, len(unique))
        return [self.estimate_to_entry(route, heading) for route, heading in requests]

    def remaining_route_estimate(self, route, *, policy=None, **observation):
        """Refresh timing from observed position/velocity, without changing state."""
        return route_eta.remaining_seconds(route, self.policy if policy is None else policy, **observation)

    # Precision work is explicit and owns an independent runtime. Neither
    # startup nor departure calls these opt-in research methods.
    def prepare_precise_entry(self, route, heading):
        """Explicit opt-in rehearsal. False means pending, not a departure hold."""
        cache=self._precise_cache()
        key=self._estimate_key(route,heading)
        if key in cache:
            return True
        pending=getattr(self,'_entry_pending',None)
        if pending is None:self._entry_pending={};pending=self._entry_pending
        future=pending.get(key)
        if future is None:
            if self._forecast_pool is None:
                self._forecast_pool=ThreadPoolExecutor(max_workers=max(1,min(4,(os.cpu_count() or 2)//4)),
                                                       thread_name_prefix="uam-forecast")
            pending[key]=self._forecast_pool.submit(self._forecast_entry,route,heading)
            return False
        if not future.done():
            return False
        if len(cache)>=1024:cache.clear()
        cache[key]=future.result()
        pending.pop(key,None)
        return True

    def precise_estimate_to_entry(self, route, heading):
        """Explicit blocking research call; reuse successes and failures this session."""
        cache=self._precise_cache()
        key=self._estimate_key(route,heading)
        if key not in cache:
            if len(cache)>=1024:cache.clear()
            pending=getattr(self,'_entry_pending',{})
            future=pending.pop(key,None)
            cache[key]=future.result() if future is not None else self._forecast_entry(route,heading)
        return cache[key]

    def precise_estimate_many(self, requests, on_progress=None):
        """Explicit research batch, bounded to four workers, reusing this session's results.

        None is a recorded precision failure, never a verified route or a reason
        to discard the nominal ETA. Progress counts completed native rehearsals.
        """
        requests=list(requests)
        # Resolve every compiled model before launching a rehearsal. Missing
        # code is a configuration error, not an unachievable ETA to swallow.
        if hasattr(self.library, 'for_model'):
            for identifier in {getattr(route, 'flight_model', None) for route, _ in requests}:
                self.library.for_model(identifier)
        total=len(requests)
        cache=self._precise_cache()
        if len(cache)+total>=1024:cache.clear()
        keys=[self._estimate_key(route,heading) for route,heading in requests]
        pending={}
        for key,(route,heading) in zip(keys,requests):
            if key not in cache and key not in pending:pending[key]=(route,heading)
        unique_keys=list(dict.fromkeys(keys))
        total_unique=len(unique_keys)
        done=sum(key in cache for key in unique_keys)
        if on_progress and total_unique:on_progress(done,total_unique)
        if pending:
            # Optional research work must leave CPU capacity for actual flight.
            workers=max(1,min(len(pending),self.workers,4))
            with ThreadPoolExecutor(max_workers=workers,thread_name_prefix="uam-forecast") as pool:
                active=getattr(self,'_entry_pending',{})
                futures={key:(active.pop(key) if key in active else pool.submit(self._forecast_entry,route,heading))
                         for key,(route,heading) in pending.items()}
                by_future={future:key for key,future in futures.items()}
                for future in as_completed(by_future):
                    cache[by_future[future]]=future.result()
                    done+=1
                    if on_progress:on_progress(done,total_unique)
        return [cache.get(key) for key in keys]

    def submit(self, aircraft_id, seconds, hold=None):
        # ctypes releases the GIL inside the DLL. Each task owns a different
        # runtime; shared PSU decisions and result commits stay on the caller.
        if self.workers == 1:
            answer = Future()
            try:
                answer.set_result(self.advance(aircraft_id, seconds, hold))
            except Exception as error:
                answer.set_exception(error)
            return answer
        if self._pool is None:
            self._pool = ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix="uam-physics")
        return self._pool.submit(self.advance, aircraft_id, seconds, hold)

    # A step of the day submits every airborne aircraft to the pool, and each
    # submission is a worker waking up and taking the interpreter lock from
    # whoever holds it -- the day's own tick, most of the time -- for the
    # Python around a native call that releases it again at once. Fifty
    # aircraft were fifty of those a step, against a pool of eight threads
    # that could only ever fly eight at a time anyway. Flown a handful per
    # task the pool does the same physics in the same order per aircraft with
    # a fraction of the hand-offs, which is what the sockets waiting on that
    # same lock notice.
    def submit_many(self, requests):
        """`submit` for several (aircraft_id, seconds, hold) at once, answered
        one BatchResult per request in the order given."""
        requests = [tuple(request) for request in requests]
        if not requests:
            return []
        if self.workers == 1:
            answers = []
            for aircraft_id, seconds, hold in requests:
                answer = Future()
                try:
                    answer.set_result(self.advance(aircraft_id, seconds, hold))
                except Exception as error:
                    answer.set_exception(error)
                answers.append(answer)
            return answers
        if self.fast_workers:
            return self._submit_lanes(requests)
        if self._pool is None:
            self._pool = ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix="uam-physics")
        batch = self._pool.submit(self._advance_many, requests)
        return [BatchResult(batch, index) for index in range(len(requests))]

    def _advance_many(self, requests):
        outcomes = []
        for aircraft_id, seconds, hold in requests:
            try:
                outcomes.append((True, self.advance(aircraft_id, seconds, hold)))
            except BaseException as error:  # noqa: BLE001 - re-raised per aircraft by BatchResult
                outcomes.append((False, error))
        return outcomes

    # With lanes, a heavy aircraft is a task of its own on a free lane, or on
    # the general pool when every lane is busy; it never shares a task. Light
    # aircraft keep the grouping the caller chose. Every answer still belongs
    # to its own request and comes back in the order asked.
    def _submit_lanes(self, requests):
        if self._pool is None:
            self._pool = ThreadPoolExecutor(max_workers=self.workers - self.fast_workers, thread_name_prefix="uam-physics",
                                            initializer=self._pin, initargs=('general',))
        if self._fast_pool is None:
            self._fast_pool = ThreadPoolExecutor(max_workers=self.fast_workers, thread_name_prefix="uam-physics-lane",
                                                 initializer=self._pin, initargs=('fast',))
        answers, light = [None] * len(requests), []
        for position, request in enumerate(requests):
            if request[0] not in self._heavy:
                light.append((position, request))
            elif self._fast_free.acquire(blocking=False):
                try:
                    batch = self._fast_pool.submit(self._advance_lane, [request])
                except Exception as error:  # noqa: BLE001 - answered below, per aircraft
                    self._fast_free.release()
                    batch = _refused(error, 1)
                answers[position] = BatchResult(batch, 0)
            else:
                answers[position] = BatchResult(self._submit_or_refuse(self._advance_many, [request]), 0)
        if light:
            batch = self._submit_or_refuse(self._advance_many, [request for _, request in light])
            for index, (position, _request) in enumerate(light):
                answers[position] = BatchResult(batch, index)
        return answers

    # Several tasks are handed over for one call here, so a refused hand-over
    # (a pool that cannot start a thread) must not raise out of the call after
    # earlier aircraft are already flying: the caller would drop their answers
    # and could finish a pilot whose step is still running. The aircraft that
    # were refused are answered with the refusal, each its own failure.
    def _submit_or_refuse(self, task, requests):
        try:
            return self._pool.submit(task, requests)
        except Exception as error:  # noqa: BLE001 - answered per aircraft by BatchResult
            return _refused(error, len(requests))

    def _advance_lane(self, requests):
        try:
            return self._advance_many(requests)
        finally:
            self._fast_free.release()

    def _pin(self, pool):
        """Pool initializer: the pool's CPU sets ('fast' or 'general'), or unpinned.

        It never raises; a failed initializer would break the pool."""
        try:
            ids = (self.placement or {}).get(pool)
            pinned = bool(ids) and processor_classes.pin_current_thread(ids)
        except Exception:  # noqa: BLE001 - an unpinned thread still flies
            pinned = False
        outcome = pool + ('_pinned' if pinned else '_unpinned')
        with self._lane_lock:
            self._lane_report[outcome] = self._lane_report.get(outcome, 0) + 1

    def start(self, aircraft_id, route, heading):
        self.finish(aircraft_id)
        self.flights[aircraft_id] = FlightPilot(self.library, route, heading,
                                                self.policy, self.tuning,
                                                **station.fields(getattr(self, "flight_weather", None)))
        if self.fast_workers and _native_variant(route) in HEAVY_VARIANTS:
            self._heavy.add(aircraft_id)

    def advance(self, aircraft_id, seconds, hold=None):
        return self.flights[aircraft_id].advance(seconds, hold)

    def arrival_request_decision(self, *, remaining_s, phase_index, descent_index,
                                 near_entry=False):
        """Decide when this pilot should ask PSU for an arrival sequence.

        The simulation supplies observations only.  Whether those observations
        are far enough along to make a request is pilot procedure: an automatic
        pilot sends it immediately, while a manual cockpit uses the same answer
        to enable the request control.
        """
        lead_s = float(self.policy.get("arrival_request_lead_s", 180.0))
        due = bool(remaining_s <= lead_s or phase_index >= descent_index or near_entry)
        if due:
            reason = ("도착 진입 구간 도달" if phase_index >= descent_index or near_entry
                      else f"예상 접지 {max(0, round(remaining_s))}초 전")
        else:
            reason = f"접근 순번 요청 기준까지 약 {max(1, math.ceil(remaining_s-lead_s))}초"
        return {"due": due, "lead_s": lead_s, "remaining_s": float(remaining_s),
                "reason": reason, "owner": "pilot"}

    @staticmethod
    def departure_traffic(start, climb_end, observations, policy):
        """A follower can accelerate through the leader during conversion at a shared climb exit.

        Check the observed departure column before lift-off. A pad reservation alone
        does not imply traffic, and separate outbound corridors can operate together.
        """
        if not policy.get('traffic_avoidance', True) or not policy.get('pilot_self_hold', True):
            return []
        horizontal = policy.get('traffic_horizontal_m', 120.)
        vertical = policy.get('traffic_vertical_m', 45.)
        blockers = []
        for other in observations:
            exit_point = other['climb_end']
            if (abs(exit_point[2] - climb_end[2]) >= vertical
                    or haversine_m(exit_point, climb_end) >= horizontal
                    or haversine_m(start, other['position']) >= horizontal):
                continue
            blockers.append(dict(flight_id=other['flight_id'], aircraft_id=other['aircraft_id'],
                                 operation='departure', reason='climb_merge'))
        return sorted(blockers, key=lambda item: item['flight_id'])

    def traffic_commands(self, observations, policy, now_s):
        commands = self.awareness.commands(observations, policy, now_s)
        for row in observations:
            forecast = row.get('psu_forecast')
            if not forecast or row.get('manual') or not row.get('psu_order'):
                continue
            # The awareness object retains traffic advisories for clear-time
            # hysteresis. Energy readback belongs to this tick only.
            identifier = row['aircraft_id']
            commands[identifier] = dict(commands.get(identifier, {}), arrival_readback=_arrival_readback(row, now_s))
        return commands

    def separation_candidates(self, own, observations, policy):
        return approach_separation.candidates(own, observations, policy)

    def separation_clear(self, own, target, observations, policy):
        return approach_separation.clear_transfer(own, target, observations, policy)

    def set_traffic(self, aircraft_id, command):
        pilot = self.flights.get(aircraft_id)
        if pilot:
            pilot.native.traffic(command.get('right_m', 0), command.get('speed_factor', 1))

    def set_landing_yaw(self, aircraft_id, degrees):
        pilot = self.flights.get(aircraft_id)
        if pilot is None:
            return False
        return pilot.native.set_landing_yaw(degrees)

    def can_replace_arrival(self, aircraft_id):
        pilot = self.flights.get(aircraft_id)
        return bool(pilot and getattr(pilot.native.library, 'arrival_reassignment_capable', False))

    def replace_arrival(self, aircraft_id, route):
        pilot=self.flights.get(aircraft_id)
        return bool(pilot and pilot.replace_arrival(route))

    def finish(self, aircraft_id):
        pilot = self.flights.pop(aircraft_id, None)
        if pilot:
            pilot.close()
        if self.fast_workers:
            self._heavy.discard(aircraft_id)

    def close(self):
        if self._pool is not None:
            self._pool.shutdown(wait=True)
            self._pool = None
        if self._fast_pool is not None:
            self._fast_pool.shutdown(wait=True)
            self._fast_pool = None
        if self._forecast_pool is not None:
            self._forecast_pool.shutdown(wait=False, cancel_futures=True)
            self._forecast_pool = None
        for aircraft_id in list(self.flights):
            self.finish(aircraft_id)


# What the pilot flies to when nobody has said otherwise: the values the code
# was written with. Named here rather than left as literals because the chart
# offers them and the chart has to agree with what actually happens.
SPEED_CEILING_MPS = 60.0
PRECISION_CAPTURE_M = HOVER_CAPTURE_M
TURN_CAPTURE_M = ROUTE_CAPTURE_M
# The stages flown on the wing. Everything else is stopped at.
WINGED_STAGES = ("climb", "cruise")
# Only the departure/arrival columns use the close radius. Treating corridor
# turns as eight-metre targets made the wing circle missed points repeatedly.
PRECISE_STAGES = ("takeoff", "landing")


def _segment_table(indices):
    """`indices[:k].count(indices[min(k, len(indices)-1)])` for every k from 0 to len(indices).

    The segment number a sample reports for native waypoint k: how many earlier
    waypoints belong to the same phase. Built once per route instead of
    counting the list again on every step.
    """
    table, seen = [], {}
    for phase in indices:
        table.append(seen.get(phase, 0))
        seen[phase] = table[-1] + 1
    if indices:
        table.append(seen[indices[-1]])
    return tuple(table)


class FlightPilot:
    def __init__(self, library, route, heading, policy=None, tuning=None, *, flight_weather=None):
        rules = policy or {}
        ceiling = float(rules.get("max_speed_mps", SPEED_CEILING_MPS))
        self.flight_model = getattr(route, 'flight_model', None)
        if self.flight_model:
            # The operating profile owns speed intent, not the model's tested speed.
            ceiling = max(p.speed_mps for p in route.phases)
        if hasattr(library, 'for_model'):
            if not self.flight_model:
                raise ValueError('flight_model: route has no aircraft model selection')
            library = library.for_model(self.flight_model)
        precise = float(rules.get("precision_capture_m", PRECISION_CAPTURE_M))
        loose = float(rules.get("turn_capture_m", TURN_CAPTURE_M))
        air = [(i, p) for i, p in enumerate(route.phases)
               if p.stage not in ("gate_out", "gate_in", "charge", "parked")]
        if not air:
            raise ValueError("비행계획에 공중 구간이 없습니다")
        self.origin = air[0][1].points[0]
        self.cos_lat = math.cos(math.radians(self.origin[0]))
        self.indices, points = [], []
        prediction_points = []
        self.prediction_policy = dict(rules)
        self.prediction_policy['max_speed_mps'] = ceiling
        for index, phase in air:
            for previous, point in zip(phase.points, phase.points[1:]):
                points.append((*self.ned(point), max(1.0, min(ceiling, phase.speed_mps)),
                               float(phase.stage in WINGED_STAGES),
                               waypoint_capture_m(phase.stage in PRECISE_STAGES,
                                                  point[2] - previous[2], precise, loose)))
                self.indices.append(index)
                prediction_points.append(PredictionWaypoint(tuple(previous), tuple(point),
                    max(1.0, min(ceiling, phase.speed_mps)), phase.stage))
        self.prediction_points = tuple(prediction_points)
        self._segments = _segment_table(self.indices)
        ground = next((p for p in route.phases if p.stage == "gate_in"), None)
        landing_yaw = heading or 0.0
        if ground:
            for first, second in zip(ground.points, ground.points[1:]):
                n, e, _ = self.ned(second)
                n0, e0, _ = self.ned(first)
                if math.hypot(n-n0, e-e0) > 0.05:
                    landing_yaw = math.degrees(math.atan2(e-e0, n-n0))
                    break
        self.native = library.create(points, heading or 0.0, landing_yaw, tuning,
                                     **station.fields(flight_weather))
        self.waypoints = tuple(points)
        self.last_index, self.phase_started = air[0][0], 0.0
        self.timeout = max(1800.0, route.duration_s * 6.0)
        self.hold_s = 0.0
        self.floor = min([self.origin[2], *(p[2] for _, phase in air for p in phase.points)]) - 30.0

    def replace_arrival(self, route):
        """Keep the flown/current prefix and the existing runtime; change intent only."""
        if getattr(route, 'flight_model', None) != self.flight_model:
            raise ValueError('flight_model: an airborne aircraft cannot change its dynamics/controller')
        rules=self.prediction_policy
        precise=float(rules.get('precision_capture_m',PRECISION_CAPTURE_M))
        loose=float(rules.get('turn_capture_m',TURN_CAPTURE_M))
        ceiling=float(rules.get('max_speed_mps',SPEED_CEILING_MPS))
        if self.flight_model:
            ceiling=max(p.speed_mps for p in route.phases)
            self.prediction_policy['max_speed_mps']=ceiling
        points,indices,predictions=[],[],[]
        for index,phase in enumerate(route.phases):
            if phase.stage in ('gate_out','gate_in','charge','parked'):continue
            for previous,point in zip(phase.points,phase.points[1:]):
                speed=max(1.,min(ceiling,phase.speed_mps))
                points.append((*self.ned(point),speed,float(phase.stage in WINGED_STAGES),
                    waypoint_capture_m(phase.stage in PRECISE_STAGES,point[2]-previous[2],precise,loose)))
                indices.append(index)
                predictions.append(PredictionWaypoint(tuple(previous),tuple(point),speed,phase.stage))
        first=next((i for i,(old,new) in enumerate(zip(self.waypoints,points)) if old!=new),
                   min(len(self.waypoints),len(points)))
        status=self.native.guidance_status()
        current=status.get('waypoint_index')
        if current is None or first<=current or len(points)-first<2:
            return False
        ground=next(p for p in route.phases if p.stage=='gate_in')
        yaw=ground.at_fraction(0)[3]
        if yaw is None:return False
        if not self.native.replace_arrival(current,first,points[first:],yaw):return False
        self.waypoints=tuple(points);self.indices=indices;self.prediction_points=tuple(predictions)
        self._segments=_segment_table(indices)
        self.timeout=max(self.timeout,route.duration_s*6.)
        self.floor=min(self.floor,min(p[2] for phase in route.phases for p in phase.points)-30.)
        return True

    def ned(self, point):
        return ((point[0]-self.origin[0])*111320.0,
                (point[1]-self.origin[1])*111320.0*self.cos_lat,
                self.origin[2]-point[2])

    def advance(self, seconds, hold=None):
        if hold is not None:
            self.hold_s += seconds
        s = self.native.advance(seconds, None if hold is None else self.ned(hold))
        if s[0] - self.hold_s > self.timeout:
            raise RuntimeError("조종사가 제한 시간 내 경유점을 획득하지 못했습니다")
        if self.origin[2]-s[3] < self.floor:
            raise RuntimeError("물리 비행이 계획 고도 범위 아래로 이탈했습니다")
        target = int(s[14])
        index = self.indices[min(target, len(self.indices)-1)]
        if index != self.last_index:
            # The phase can start between observations. Even if the batch
            # crossed several targets, use its first target's physics time.
            reader = getattr(self.native, 'waypoint_start_s', None)
            started = reader(self.indices.index(index)) if reader else None
            self.phase_started = s[0] if started is None else started
            self.last_index = index
        segments = self._segments
        return {"latitude_deg": self.origin[0]+s[1]/111320.0,
                "longitude_deg": self.origin[1]+s[2]/(111320.0*self.cos_lat),
                "altitude_m": self.origin[2]-s[3], "heading_deg": s[7] % 360,
                "pitch_deg": s[8], "roll_deg": s[9], "tilt_deg": s[10],
                # The physics reports its velocity in north-east-down, so the
                # climb is the down component turned the right way up and the
                # ground speed is the horizontal part of it. `s[12]` is the
                # whole speed including the vertical, which is not what a
                # ground track is made of.
                "climb_mps": -s[6], "ground_speed_mps": math.hypot(s[4], s[5]),
                "velocity_ned_mps": (s[4], s[5], s[6]),
                "route_target_index": min(target, len(self.indices)-1),
                "control_surface_deg": self.native.control_surfaces() if hasattr(self.native,"control_surfaces") else None,
                "actuator_observation": self.native.actuator_observation() if hasattr(self.native,"actuator_observation") else None,
                "rotor_radps": s[15], "speed_mps": s[12], "grounded": bool(s[13]),
                "north_mps": s[4], "east_mps": s[5],
                "segment_index": (segments[target] if 0 <= target < len(segments)
                                  else self.indices[:target].count(index)),
                "phase_index": index, "phase_elapsed": s[0]-self.phase_started,
                "done": bool(s[16]), "physics_time_s": s[0],
                "guidance": self.native.guidance_status() if hasattr(self.native,'guidance_status') else
                    {'available':False,'reason':'unsupported','waypoint_index':None,'landing_yaw_mutable':None}}

    def close(self):
        self.native.close()
