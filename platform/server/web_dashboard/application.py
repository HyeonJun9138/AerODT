"""Compose the approved data -> live -> state -> visualization route.

Only lifespan starts work. Existing native UAM runtimes remain independent.
"""
import asyncio
import hashlib
import json
import logging
import os
import time
import threading
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Awaitable, Callable

import httpx
from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import HTMLResponse

from foundation.steady_clock import steady_seconds
from communication.web.response_compression import TileAwareGZipMiddleware
from communication.web.visual_static import BufferedModelFiles, RevalidatedStaticFiles
from server.web_dashboard.day_bell import DayBell
from server.web_dashboard.day_sky import DaySky
from server.web_dashboard.resource_budget import resource_budgets
from intelligence.prediction.uam.uam_prediction import UamPredictionRunner, COMPARISON_ID

from communication.external.aircraft_window import ViewWindow
from communication.external.aircraft.opensky_source import OpenSkySource
from communication.external.satellite.celestrak_source import CelesTrakSource, NotModified
from communication.external.weather_source import OpenMeteoSource
from communication.web.live_routes import create_router
from communication.web.live_presence import LivePresence, ScopedWires
from communication.web.satellite_detail import Focus as SatelliteFocus, SATELLITE_WIRE_SECONDS, SatelliteDetail
from communication.web.wire_snapshot import encode_snapshot
from data.ingestion.collection_guard import CollectionGuard, UNGUARDED, machine_schedule_path
from data.ingestion.source_records import SourceRecords
from data.settings.source_settings import SourceSettings
from data.python.aerodt.data.run_logger import RunLogger
from data.ingestion.operational_audit import AuditJournal, AuditRecords
import uuid
from engine.contracts.live import CAPABILITIES, SourceStatus
from models import ai_models, uam_prediction_catalog
from engine.simulation.scenario_engine import FORECAST_PHASES
from engine.live_twin.domains.aircraft.model_setup import load_definitions
from engine.live_twin.weather_conditions import read_conditions
from engine.live_twin.composition.state_synchronization import LiveSynchronizer
from models.visual_matching import SatelliteModelMatcher
from server.web_dashboard.library_settings import (BINDINGS, LibraryPolicy, describe_library,
                                                                  retry_delay_seconds, validate_settings,
                                                                  PROVIDER_DAILY_BYTES, PROVIDER_DAILY_LIMIT,
                                                                  PROVIDER_SPACING)
from engine.live_twin.twin_state_update import prepare
from engine.runtime.real_time_twin.world import TwinWorld

ROOT = Path(__file__).resolve().parents[3]
LOGGER = logging.getLogger("aerodt.web_live")


@dataclass(frozen=True)
class SourceBinding:
    id: str
    format: str
    fetch: Callable[[], Awaitable[object]]
    interval_seconds: float
    persist: bool = False
    provenance: str = "live"
    # What the provider said about the copy we hold, sent back so it can answer
    # "not modified" instead of the whole catalogue.
    validator: Callable[[], str] | None = None
    # A bootstrap source this one replaces once it has delivered: the saved GP
    # shows satellites immediately, and both carrying them would double them.
    supersedes: str = ""
    # What the download just made weighed (bytes, wire_bytes, format, ...), for
    # the schedule's daily allowance and the log.
    transfer: Callable[[], dict] | None = None


def _read_config_document(path):
    document = json.loads(path.read_text(encoding="utf-8"))
    includes = document.get("includes")
    if not includes:
        return document
    config = {}
    for include in includes:
        included = _read_config_document(path.parent / include)
        duplicates = config.keys() & included.keys()
        if duplicates:
            raise ValueError(f"duplicate web-dashboard settings: {', '.join(sorted(duplicates))}")
        config.update(included)
    return config


def load_config(path=None):
    path = Path(path) if path else ROOT / "configs/web_dashboard/default.json"
    config = _read_config_document(path)
    for key in ("tick_seconds", "stream_seconds", "celestrak_poll_seconds", "aircraft_poll_seconds"):
        if float(config[key]) <= 0:
            raise ValueError(f"{key} must be positive")
    return config


def address_schedule_paths():
    """This computer's one request schedule for a provider that counts by address, and the repository's copy of it."""
    return (machine_schedule_path(), ROOT / "data/workspace/collection/guard.json")


def published_asset_ids():
    from models.visual_catalog import read_visual_catalog
    catalogue = read_visual_catalog(ROOT / "models/visual_assets")
    return {asset["asset_id"] for asset in catalogue["assets"]}


def create_app(config=None, *, sources=None, _shared=None):
    include_physical = sources is None or bool(config and 'physical_uam_url' in config)
    settings = load_config()
    settings.update(config or {})
    budgets = _shared.budgets if _shared else resource_budgets(settings, module_mounts=3)
    tick = max(.01, float(settings["tick_seconds"]))
    world = TwinWorld()
    workspaces = None
    records = (_shared.records if _shared else
               SourceRecords(settings.get("cache_directory") or ROOT / "data/workspace/live_ingestion"))
    # Acquisition policy the operator owns: stored by Data, read live by the collector.
    workspace_directory = Path(settings.get("workspace_directory") or ROOT / "data/workspace")
    # The default demonstration is durable source data, while the editable copy
    # remains in the ignored workspace. A missing file is restored on first
    # start; an operator-authored file is never replaced.
    desktop_workspace = (not _shared and settings.get("desktop_workspace")) or (
        workspace_directory.resolve() == (ROOT / "data/workspace").resolve())
    if desktop_workspace:
        from data.simulation.workspace_seed import seed_simulation_workspace
        seed_simulation_workspace(
            workspace_directory,
            ROOT / "data/simulation/examples/seoul_uam",
        )
    settings_store = SourceSettings(workspace_directory / "settings/sources.json")
    # One schedule for every process on this machine: a restart or a second
    # dashboard must not turn one provider's poll into several. The repository's
    # workspace shares it with every other checkout on this computer
    # (machine_schedule_path) and keeps its own older file in step, so a run
    # that only knows that file still sees the claims. A test's own workspace,
    # or an explicit path, keeps a schedule of its own.
    if settings.get("collection_guard"):
        guard_paths = (Path(settings["collection_guard"]),)
    elif desktop_workspace:
        guard_paths = (machine_schedule_path(), workspace_directory / "collection/guard.json")
    else:
        guard_paths = (workspace_directory / "collection/guard.json",)
    guard = CollectionGuard(guard_paths[0], mirrors=guard_paths[1:], spacing=PROVIDER_SPACING,
                            daily_limit=PROVIDER_DAILY_LIMIT, daily_bytes=PROVIDER_DAILY_BYTES)
    # A provider that counts what one address asks of it (PROVIDER_SPACING) is
    # asked on this computer's one schedule whatever workspace the run keeps. A
    # check server or a second dashboard with a workspace of its own used to
    # keep a schedule of its own too, and so asked CelesTrak beside the server
    # that was already asking: two downloads of one update from one address.
    # The repository's own copy is read with it because a sandboxed run sees a
    # private %LOCALAPPDATA% and would otherwise miss the claims. Sources handed
    # in (tests, stand-ins) never leave the machine and keep the schedule above.
    address_guard = guard
    if sources is None and len(guard_paths) == 1 and not settings.get("collection_guard"):
        shared_paths = address_schedule_paths()
        address_guard = CollectionGuard(shared_paths[0], mirrors=shared_paths[1:], spacing=PROVIDER_SPACING,
                                        daily_limit=PROVIDER_DAILY_LIMIT, daily_bytes=PROVIDER_DAILY_BYTES)

    def schedule_of(source_id):
        return address_guard if source_id in PROVIDER_SPACING else guard
    library = LibraryPolicy(settings_store.read())
    library_write_lock=threading.Lock()
    uam_predictor = UamPredictionRunner(ROOT / uam_prediction_catalog.DEFAULT_PACKAGE)
    from server.web_dashboard.camera_detection_process import CameraDetectionProcess
    camera_detector = CameraDetectionProcess(settings.get('camera_detection_python'))
    from intelligence.prediction.uam.risk_prediction import RiskPredictionRunner
    from models.prism_2d.catalog import describe_model as describe_risk_model
    from server.web_dashboard.domains.uam.prediction.risk_model_setup import PrismProcessModel, prediction_python
    risk_workers=[]
    def risk_runtime():return prediction_python(settings.get('risk_python_executable',''))
    def risk_model(package):
        model=PrismProcessModel(package,python=risk_runtime(),root=ROOT);risk_workers.append(model);return model
    risk_predictor=RiskPredictionRunner(model_factory=risk_model,availability=lambda:bool(risk_runtime()))
    def risk_description():
        model=describe_risk_model()
        if model.get('artifact_ready') and risk_runtime():
            model.update(ready=True,runtime_ready=True,reason='',execution='isolated_local_python')
        return model

    # Where the operator is looking. The aircraft provider is asked for a window
    # around it; the twin uses the screen itself to decide which satellites are
    # overhead. Reporting works whether or not an aircraft provider is running.
    view_window = ViewWindow(settings["aircraft_bounds"])

    def satellite_view(window=view_window):
        # Reconnecting clients may not have moved their camera yet. Until the
        # first view report, use the configured operating area rather than
        # serializing the entire orbital catalogue at the UAM update cadence.
        return (window.reported_view() or settings['aircraft_bounds']) if library.follow_view("satellite") else None

    from data.ingestion.aircraft_prediction_history import AircraftPredictionHistory
    # Which domain each live stream listener is showing (communication/web/live_presence.py):
    # what is sent to it, and whether satellites are derived at all, follow from it.
    presence = LivePresence(eager=_shared is None)
    synchronizer = LiveSynchronizer(load_definitions(), retention_seconds=library.retention(),
                                    prediction_history=AircraftPredictionHistory(),
                                    matcher=SatelliteModelMatcher(available=published_asset_ids()),
                                    view=satellite_view, wanted=presence.wanted,
                                    # Read each tick, so choosing another model
                                    # or switching estimation off applies at once.
                                    estimation=library.estimation)
    library.subscribe(lambda values: setattr(synchronizer, 'retention_seconds', values['aircraft']['retention_seconds']))
    statuses = {}
    run_log = None
    operational_audit = None

    def audit(kind, **detail):
        if operational_audit is not None:
            # This labels the displayed run context; external provider data is
            # not thereby claimed to describe any simulated sortie.
            if scenario_session is not None:
                detail.setdefault('scenario_id', scenario_session.scenario_id or None)
            return operational_audit.record(kind, **detail)

    if sources is None:
        sources = []
        # AERODT_CELESTRAK=off: this process never asks CelesTrak and draws from
        # the saved copy. The tests set it (tests/web_live/conftest.py):
        # the defaults turn the provider on, so a test that built the app without
        # naming its sources sent a real request from this address on every run.
        if settings["celestrak_enabled"] and os.environ.get("AERODT_CELESTRAK", "").strip().lower() != "off":
            source = CelesTrakSource(settings["celestrak_group"], validator=lambda: address_guard.validator("celestrak"))
            sources.append(SourceBinding("celestrak", "celestrak_gp", source.fetch, settings["celestrak_poll_seconds"],
                persist=True, supersedes="celestrak_saved", validator=lambda gp=source: gp.last_modified,
                transfer=lambda gp=source: gp.last_transfer))
        else:
            statuses["celestrak"] = SourceStatus("celestrak", "disabled", message="위성 공급자 비활성")
        credentials = (os.environ.get("AERODT_OPENSKY_CLIENT_ID"), os.environ.get("AERODT_OPENSKY_CLIENT_SECRET"))
        if settings["opensky_enabled"] and all(credentials):
            # The requested area follows the display and fills the provider's
            # cheapest tier without exceeding it, so the daily budget does not
            # depend on where the operator looks. Without a report the configured
            # box is used.
            # The display may steer the window, but only while the operator lets it.
            def aircraft_window(window=view_window):
                return window.current() if (library.follow_view() and window.reported) else library.bounds()
            source = OpenSkySource(*credentials, bounds=aircraft_window)
            sources.append(SourceBinding("opensky", "opensky_states", source.fetch, settings["aircraft_poll_seconds"]))
        else:
            statuses["opensky"] = SourceStatus("opensky", "disabled", message="항공기 공급자 승인 및 인증 설정 필요")
        weather = OpenMeteoSource(lambda: library.bounds())
        sources.append(SourceBinding("open_meteo", "open_meteo_v1", weather.fetch, library.interval("open_meteo") or 900))
        if settings.get("fixture_mode"):
            from server.web_dashboard.fixture_source import AircraftFixture
            fixture = AircraftFixture()
            sources.append(SourceBinding("fixture_aircraft", "aircraft_v1", fixture.fetch, 5, provenance="fixture"))
        if settings.get("fixture_satellites"):
            from server.web_dashboard.fixture_source import SatelliteFixture
            fixture = SatelliteFixture(count=settings.get('fixture_satellite_count', 24))
            sources.append(SourceBinding("fixture_satellites", "celestrak_gp", fixture.fetch, 7200, provenance="fixture"))
    sources = tuple(sources)
    for source in sources:
        statuses[source.id] = SourceStatus(source.id, "connecting", message="연결 중")

    # One derived wire string per sequence and audience, encoded only for the audiences
    # listening (and on demand for /api/live/snapshot). It has no mutable/authoritative state.
    # The satellite audience gets its view's share of the sky, compact, once a
    # second (communication/web/satellite_detail.py); the twin keeps every orbit.
    satellite_focus = SatelliteFocus()
    day_sky = DaySky(synchronizer, records)
    wires = ScopedWires(lambda snapshot, rate, **options: encode_snapshot(snapshot, CAPABILITIES, rate, **options),
                        present={"satellite": day_sky.presenter(SatelliteDetail(view_window.reported_view, satellite_focus))},
                        repeat_seconds={"uam": .5},
                        hold_seconds={"satellite": SATELLITE_WIRE_SECONDS})
    wires.publish(world.snapshot())
    # Stream clients wake on each new wire string instead of polling on a timer.
    updated = asyncio.Event()

    def payload(scope=None):
        return wires.payload(scope)

    async def wait_for_change():
        await updated.wait()

    def trajectory(entity_id):
        # Asking for a path is picking the object: the satellite stream keeps it
        # whatever share of the sky the view gets.
        satellite_focus.note(entity_id)
        snapshot = world.snapshot()
        entity = (next((item for item in snapshot.entities if item.entity_id == entity_id), None)
                  or day_sky.find(entity_id))
        # An aircraft is forecast from its climb-out to the end of its cruise
        # and no further (FORECAST_PHASES). Answering with nothing is what this
        # already does wherever a path cannot be served, and the display knows
        # the same rule, so it does not ask in these phases either. A source that
        # reports no phase at all (Physical telemetry) is not second-guessed.
        phase = getattr(entity, "flight_phase", None) if entity is not None else None
        if entity is not None and entity.kind == "uam" and phase is not None and phase not in FORECAST_PHASES:
            return None
        chosen = library.estimation()
        learned_id = chosen.get('uam_prediction_model')
        if (entity is not None and entity.kind=='uam'
                and learned_id in (COMPARISON_ID,*uam_prediction_catalog.MODEL_IDS)):
            if not chosen.get('uam_prediction'):
                return None
            captured = (physical_input.capture(entity) if entity.source == 'physical_uam' else
                        scenario_session.learned_prediction_input(entity_id) if scenario_session else None)
            answer = uam_predictor.predict(
                captured['entity'] if captured else entity, captured['intent'] if captured else None,
                captured['windows'] if captured else {}, epoch=snapshot.epoch,
                context=captured['context'] if captured else None, model_id=learned_id)
            # Discard an in-flight result when its run, target or model was changed.
            latest = library.estimation()
            if (world.snapshot().epoch!=snapshot.epoch
                    or latest.get('uam_prediction_model')!=learned_id or not latest.get('uam_prediction')
                    or (captured and not (physical_input.matches(captured) if entity.source == 'physical_uam'
                                          else scenario_session.prediction_context_matches(captured)))):
                return None
            return answer
        intent = None
        if entity is not None and entity.source == 'physical_uam':
            captured = physical_input.capture(entity)
            if not captured:
                return None
            # A future-only prediction horizon is separate from the two-second
            # navigation validity. This copy never goes back into TwinWorld.
            prediction_seed = replace(entity, valid_until=None)
            path = synchronizer.trajectory(prediction_seed, entity.state_time, intent=captured['intent'])
            if path is not None:
                path['summary']['observation_age_seconds'] = max(0, entity.state_time-entity.observation_time)
                path['note'] = 'Physical 모사 센서 기반 예측, ' + path.get('note', '')
            return None if path is None else dict(path, epoch=snapshot.epoch)
        if entity is not None and entity.kind == "uam" and scenario_session is not None:
            captured = scenario_session.prediction_input(entity_id)
            if captured is not None:
                entity, intent = captured
        path = None if entity is None else synchronizer.trajectory(entity, entity.state_time, intent=intent)
        return None if path is None else dict(path, epoch=snapshot.epoch)

    def timed_trajectory(entity_id):
        # The same answer; with AERODT_HEARTBEAT_TIMING=1 its wall and CPU time are counted.
        timing = scenario_session.timing if scenario_session is not None else None
        if timing is None:
            return trajectory(entity_id)
        began, cpu = timing.clock(), time.thread_time()
        try:
            return trajectory(entity_id)
        finally:
            timing.add('request.trajectory', timing.clock() - began)
            timing.add('request.trajectory_cpu', time.thread_time() - cpu)

    def weather_conditions():
        record = records.latest("open_meteo")
        if record is None:
            return {"schema_version": 1, "received_time": None, "observed_time": None, "points": [], "summary": {}}
        return read_conditions(record.payload, record.received_time)

    def catalog():
        path = ROOT / "models/visual_assets/catalog.json"
        from models.visual_catalog import read_visual_catalog
        return read_visual_catalog(path.parent)

    from server.web_dashboard.twinning_test import TwinningTestSession
    twinning_test = TwinningTestSession(catalog, audit=audit)
    # The SDC verification environment of the satellite domain: its own run, apart from the live World.
    from server.web_dashboard.sdc_session import SdcSession
    sdc_session = SdcSession(audit=audit)

    def resume_source(source_id):
        """The operator has looked at a stopped source and asks for it again, from the window that shows it.

        Only the host collects, so the press is handed to the host whichever simulation workspace it came from: a
        workspace's own Library switch is that workspace's setting and never reached the collector, which left a
        stop standing with nothing on the page able to clear it (CelesTrak, 2026-11-26 to 12-19). What is cleared
        and what is kept are collection_guard.resume's: the stop and the backoff go, the provider's spacing stays.
        """
        if _shared:
            return _shared.resume_source(source_id)
        if not schedule_of(source_id).stopped(source_id):
            return False
        schedule_of(source_id).resume(source_id)
        held = records.latest(source_id)
        statuses[source_id] = SourceStatus(source_id, "connecting", held.received_time if held else None, "다시 연결 중")
        audit('source_resumed', source=source_id, outcome='operator_retry')
        LOGGER.warning("Source %s: 정지 해제, 다시 연결", source_id)
        waker = resumed.get(source_id)
        if waker:
            # The press comes on a worker thread; the collector's loop is told so it looks now, not at its next look.
            waker[0].call_soon_threadsafe(waker[1].set)
        return True

    # Per source: the collector's loop and the event that ends its wait while stopped (resume_source).
    resumed = {}

    async def poll(source):
        failures = 0
        wake = asyncio.Event()
        resumed[source.id] = (asyncio.get_running_loop(), wake)
        # A stop survives a restart on purpose: the process is not the client,
        # the address is. Only the operator says a person has looked: 재연결 in
        # the window that shows the source (resume_source), or the host's own
        # Library switch off and on again.
        paused = False
        schedule = schedule_of(source.id) if source.provenance != "fixture" else UNGUARDED
        if source.persist:
            try:
                restored = await asyncio.to_thread(records.restore, source.id)
                if restored:
                    statuses[source.id] = SourceStatus(source.id, "stale", restored.received_time, "이전 수집 자료; 갱신 시도 중")
                    # A schedule that lost the request (cleaned, new, another
                    # computer's copy) learns it from the copy we hold, so the
                    # provider is not asked again inside its interval.
                    await asyncio.to_thread(schedule.remember_success, source.id, restored.received_time,
                                            library.interval(source.id) or source.interval_seconds)
            except (ValueError, OSError, KeyError):
                statuses[source.id] = SourceStatus(source.id, "connecting", message="캐시를 사용할 수 없어 새 자료 요청")
        while True:
            if not library.enabled(source.id):
                if statuses.get(source.id, None) is None or statuses[source.id].status != "paused":
                    statuses[source.id] = SourceStatus(source.id, "paused", message="Library 설정으로 수집 중지")
                paused, failures = True, 0
                await asyncio.sleep(1)
                continue
            if paused:
                # Switched off and on again: the operator has looked, so a stop
                # is cleared and the source may be asked at once.
                await asyncio.to_thread(schedule.resume, source.id)
                paused = False
            delay = library.interval(source.id) or source.interval_seconds
            stopped = await asyncio.to_thread(schedule.stopped, source.id)
            if stopped:
                held = records.latest(source.id)
                statuses[source.id] = SourceStatus(source.id, "stopped", held.received_time if held else None,
                    f"공급자 응답 {stopped}, 자동 재시도 중지, 재연결로 다시 시도")
                try:
                    await asyncio.wait_for(wake.wait(), 5)
                except asyncio.TimeoutError:
                    pass
                wake.clear()
                continue
            current = statuses.get(source.id)
            if current is not None and current.status == "stopped":
                # The stop was cleared between two looks (재연결, or another process): it is being asked again.
                statuses[source.id] = SourceStatus(source.id, "connecting", current.updated_at, "다시 연결 중")
            # The schedule is shared, so another process, or this one before it
            # was restarted, may already have used the slot.
            if not await asyncio.to_thread(schedule.claim, source.id, delay):
                wait = await asyncio.to_thread(schedule.seconds_until_allowed, source.id)
                if source.persist:
                    # The slot went to another process on this computer. What it
                    # downloaded is on disk: used here too, instead of an older
                    # copy standing until this process wins a slot of its own.
                    shared_copy = await asyncio.to_thread(records.refresh, source.id)
                    if shared_copy:
                        statuses[source.id] = SourceStatus(source.id, "ready", shared_copy.received_time,
                                                           "같은 컴퓨터의 다른 실행이 받은 자료 사용")
                        LOGGER.info("Source %s: 다른 실행이 받은 자료 사용, 공급자 요청 없음", source.id)
                        if source.supersedes and await asyncio.to_thread(records.discard, source.supersedes):
                            statuses.pop(source.supersedes, None)
                current = statuses.get(source.id)
                # Only when this run has nothing better to say. A status from an
                # actual attempt is more use than the clock; "paused" is not one
                # once the source is on again, and a copy restored from disk says
                # how long it will stand in.
                if current is None or current.status in ("connecting", "paused", "stale"):
                    state = await asyncio.to_thread(schedule.state, source.id)
                    held = records.latest(source.id)
                    before = f"이전 실행에서 {int(state['failures'])}회 실패, " if state.get("failures") else ""
                    if current is not None and current.status == "stale":
                        statuses[source.id] = SourceStatus(source.id, "stale", current.updated_at,
                            f"이전 수집 자료, {before}다음 요청까지 {round(wait / 60)}분")
                    else:
                        statuses[source.id] = SourceStatus(source.id, "waiting",
                            held.received_time if held else None, f"{before}다음 시도까지 {round(wait / 60)}분")
                await asyncio.sleep(min(5, max(1, wait)))
                continue
            correlation = uuid.uuid4().hex
            audit('source_request', correlation_id=correlation, source=source.id,
                  format=source.format, provenance=source.provenance, outcome='request_started')
            try:
                raw = await source.fetch()
                received = time.time()
                await asyncio.to_thread(audit, 'source_received', correlation_id=correlation,
                    source=source.id, format=source.format, provenance=source.provenance,
                    received_time=received, payload=raw, outcome='received')
                # Always register through Data before any Live Twin processing.
                await asyncio.to_thread(records.register, source.id, raw, received, format=source.format,
                    provenance=source.provenance, persist=source.persist)
                audit('source_registered', correlation_id=correlation, source=source.id,
                      outcome='accepted_by_data', format=source.format)
                statuses[source.id] = SourceStatus(source.id, "ready", received,
                    "시험 입력" if source.provenance == "fixture" else "외부 자료 수신")
                failures = 0
                await asyncio.to_thread(schedule.record_success, source.id, delay)
                if source.validator:
                    await asyncio.to_thread(schedule.record_validator, source.id, source.validator())
                cost = source.transfer() if source.transfer else None
                if cost:
                    # Counted against the day's allowance, and written down: how much
                    # this address takes from the provider is otherwise a guess.
                    await asyncio.to_thread(schedule.record_transfer, source.id, cost.get("bytes", 0))
                    day = await asyncio.to_thread(schedule.received_bytes, source.id)
                    if run_log:
                        await asyncio.to_thread(run_log.log, 'source_transfer', '공급자 자료 수신량',
                                                data={'source': source.id, **cost, 'day_bytes': day})
                    LOGGER.info("Source %s: %s %s개, %.1f MB(전송 %.1f MB %s), 최근 24시간 %.1f MB", source.id,
                                cost.get("format", ""), cost.get("records", ""), cost.get("bytes", 0) / 1e6,
                                cost.get("wire_bytes", 0) / 1e6, cost.get("encoding") or "비압축", day / 1e6)
                if source.supersedes and await asyncio.to_thread(records.discard, source.supersedes):
                    statuses.pop(source.supersedes, None)
            except asyncio.CancelledError:
                audit('source_cancelled', correlation_id=correlation, source=source.id, outcome='cancelled')
                raise
            except NotModified:
                audit('source_unchanged', correlation_id=correlation, source=source.id, outcome='not_modified')
                # The provider answered that our copy is current. That is a
                # success: no payload changes hands and none needs to.
                failures = 0
                await asyncio.to_thread(schedule.record_success, source.id, delay)
                old_record = records.latest(source.id)
                statuses[source.id] = SourceStatus(source.id, "ready",
                    old_record.received_time if old_record else None, "공급자 확인: 변경 없음")
            except Exception as error:
                failures += 1
                code = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
                # What the provider answered, when it answered (communication/external/provider_reply.py).
                reply = getattr(error, 'reply', None)
                audit('source_error', correlation_id=correlation, source=source.id,
                      outcome='failed', status=code, error_type=type(error).__name__, reply=reply)
                delay = retry_delay_seconds(library.interval(source.id) or source.interval_seconds, failures, code)
                message = f"공급자 HTTP {code}" if code else f"공급자 연결 실패 ({type(error).__name__})"
                stopped = await asyncio.to_thread(schedule.record_failure, source.id, delay, code)
                if stopped:
                    message = f"{message}, 자동 재시도 중지, 재연결로 다시 시도"
                    statuses[source.id] = SourceStatus(source.id, "stopped",
                        records.latest(source.id).received_time if records.latest(source.id) else None, message)
                    # What the provider said goes into the record with the stop: it is the only account of why
                    # (the 403 of 2026-11-26 left none, and three weeks later nobody could say what it was).
                    if run_log:
                        await asyncio.to_thread(run_log.log, 'source_stopped', message, level='warning', data={'source': source.id, 'reply': reply})
                    LOGGER.warning("Source %s stopped: %s%s", source.id, message, f", 응답: {reply}" if reply else "")
                    continue
                message = f"{message}, {failures}회 연속, {round(delay / 60)}분 뒤 재시도"
                if failures >= 3 and code is None:
                    # Packets going nowhere, not a service answering with an
                    # error: the operator needs to look at the address itself.
                    message += ", 주소 차단 여부 확인 필요"
                old = records.latest(source.id)
                statuses[source.id] = SourceStatus(source.id, "error", old.received_time if old else None, message)
                if run_log:
                    await asyncio.to_thread(run_log.log, 'source_error', message, level='warning', data={'source': source.id, 'reply': reply})
                LOGGER.warning("Source %s: %s%s", source.id, message, f", 응답: {reply}" if reply else "")
            await asyncio.sleep(delay)

    # Assigned once the vertiports and the route network exist, below. The loop
    # above reads it every tick, so a day loaded later is picked up without a
    # restart, and no day at all leaves the live clock alone.
    scenario_session = None
    from server.web_dashboard.domains.uam.input.physical_input import PhysicalInput
    from data.settings.physical_source import PhysicalSourceSettings
    from data.settings.uam_alignment import UamAlignmentSettings
    physical_input = PhysicalInput(settings.get('physical_uam_url', '') if include_physical else '',
        source_store=PhysicalSourceSettings(workspace_directory / 'settings/physical_uam.json') if include_physical else None,
        alignment_store=UamAlignmentSettings(workspace_directory / 'settings/uam_alignment.json'),world_snapshot=world.snapshot,
        enabled=lambda: library.values.get('uam', {}).get('enabled', True),
        simulation_showing=lambda: bool(scenario_session and scenario_session.showing), statuses=statuses)
    # Which clock the twin is currently on. A change between the two is what
    # makes the next snapshot a new epoch.
    clock_source = 'live'
    background_synced_at = -float('inf')

    async def update_once():
        """One tick of the twin: move the clock, synchronise, put it on the wire."""
        nonlocal clock_source, background_synced_at
        if _shared:
            # Only acquisition is shared. Never inherit a different clock or scenario status.
            for name in _shared.feeds:
                if name in _shared.statuses:
                    statuses[name] = _shared.statuses[name]
                else:
                    statuses.pop(name, None)
        # A scheduled day, when one is being flown, owns the twin's clock: the
        # sky drawn over it is the sky of the day in question, and the aircraft
        # on it are the day's rather than the ones outside the window now. The
        # live feeds keep arriving and keep being stored; they are simply not
        # what is shown while the day runs.
        #
        # Whatever the day does, it must not be able to stop the twin. A
        # scenario that throws is reported as a source failure and dropped for
        # this tick, and the live world goes on being served.
        scenario = scenario_session
        scenario_time = None
        scenario_entities, scenario_rate = (), 1.0
        earlier = ()  # what a day that flies itself has shown since the last commit
        timing = scenario.timing if scenario is not None else None
        began = timing.clock() if timing is not None else None
        if scenario is not None and scenario.flying:
            # The day flies on a thread of its own: this only takes what it left, and waits for nothing.
            view = scenario.newest_view()
            scenario_time, scenario_entities, scenario_rate = view.epoch, view.entities, view.rate
            earlier = view.passed[:-1]
            for note in view.notes:
                LOGGER.warning(note)
            if view.problem:
                statuses['scenario'] = SourceStatus('scenario', 'error',
                    message=f"비행계획 재생 오류 ({view.problem})")
            else:
                statuses.pop('scenario', None)
            scenario.set_listening(bool(presence.scopes()))
            if scenario.collection_due:
                await asyncio.to_thread(scenario.collect_garbage)
            if began is not None:
                began = timing.lap('app.advance_view_call', began)
        elif scenario is not None:
            try:
                scenario_time, scenario_entities, scenario_rate = await asyncio.to_thread(scenario.advance_view)
                if began is not None:
                    began = timing.lap('app.advance_view_call', began)
                statuses.pop('scenario', None)
            except Exception as error:
                statuses['scenario'] = SourceStatus('scenario', 'error',
                    message=f"비행계획 재생 오류 ({type(error).__name__})")
                LOGGER.exception("Scenario tick failed: %s", type(error).__name__)
        # The live clock never runs backwards, but a scheduled day may be any
        # date at all. Going to that date and coming back are both deliberate, so
        # they change the twin's epoch rather than being clamped into the live
        # run — clamping would pin the twin to the day it replayed.
        source = 'scenario' if scenario_time is not None else 'live'
        rebased = source != clock_source or (scenario_time is not None and scenario_time < world.snapshot().state_time)
        clock_source = source
        if scenario_time is not None:
            target = scenario_time
        else:
            target = max(time.time(), 0.0 if rebased else world.snapshot().state_time)
        try:
            if scenario_time is not None:
                # The sky is put away while a day is flown. Sixteen thousand
                # orbits propagated every tick is the single most expensive
                # thing in this process and it shares the interpreter with the
                # day's aircraft, so it is not merely hidden on the map — it is
                # not computed, not encoded and not sent. Nobody replaying a UAM
                # morning is reading satellites, and the aircraft are what the
                # rehearsal is about.
                #
                # Live aircraft go for a different reason: estimating one across
                # a jump of days is not a thing to hand the estimator, and the
                # day supplies its own aircraft.
                entities = scenario_entities
                # A satellite page of the same window still gets the sky of now (day_sky.py).
                if "satellite" not in presence.scopes():
                    day_sky.put_away()
                elif day_sky.due():
                    await asyncio.to_thread(day_sky.refresh)
            else:
                day_sky.clear()
                previous = tuple(entity for entity in world.snapshot().entities if entity.source not in ('scenario', 'physical_uam'))
                # Flight publishing is 10 Hz; orbital/background estimation need
                # not become ten times more expensive. Reuse the World
                # observations (with their original sample times), not a second
                # mutable state cache.
                if rebased or time.monotonic()-background_synced_at >= max(.5, tick):
                    entities = await asyncio.to_thread(synchronizer.synchronize, records.records(), target, previous=previous)
                    background_synced_at = time.monotonic()
                else:
                    entities = previous
                entities = tuple(entity for entity in entities if entity.source not in ('scenario', 'physical_uam'))
                # Background propagation may have yielded while new telemetry
                # arrived. Align UAMs to now, not to the time before that work.
                target = max(target, time.time())
                entities += physical_input.entities(target, world.snapshot().entities)
            statuses.pop('synchronization', None)
            commit = world.rebase if rebased else world.replace
            snapshot = commit(prepare(entities), target, tuple(statuses.values()))
        except Exception as error:
            # Keep the last valid world visible but expose failure, never silently die.
            statuses["synchronization"] = SourceStatus("synchronization", "error", message=f"동기화 실패 ({type(error).__name__})")
            # A failed tick keeps showing what was last true, not an empty
            # map: the day's aircraft while a day is being flown, the live world
            # otherwise. Either way the sky stays put away during a day.
            replaying = scenario_time is not None
            held = (lambda item: (item.source == 'scenario') == replaying)
            entities = tuple(replace(entity, quality='stale')
                             for entity in world.snapshot().entities if held(entity))
            snapshot = world.rebase(entities, target, tuple(statuses.values()))
            LOGGER.error("Synchronization failed: %s", type(error).__name__)
        if began is not None:
            began = timing.lap('app.commit', began)
        try:
            risk_predictor.observe(snapshot, earlier=earlier)
        except (ValueError,TypeError,AttributeError,RuntimeError):
            # Display inference must not stop authoritative flight publication.
            LOGGER.warning('Risk observation input rejected; world publication continues')
        if began is not None:
            began = timing.lap('app.risk', began)
        # Encoded for the audiences listening now; with nobody on the stream, not at all.
        rate = scenario_rate if scenario_time is not None else None
        prepared = {}
        for scope in presence.scopes():
            prepared[scope] = await asyncio.to_thread(wires.encode, snapshot, scope, rate)
            if began is not None:
                began = timing.lap(f'app.encode.{scope or "all"}', began)
        wires.publish(snapshot, rate, prepared)
        updated.set()
        updated.clear()
        if began is not None:
            timing.lap('app.publish', began)

    async def update():
        """The twin's heartbeat, by the bell of a day that flies itself."""
        bell = None
        if scenario_session is not None and scenario_session.flying:
            try:
                bell = DayBell(scenario_session)
            except OSError as error:  # no sockets left: then by the clock, like a day without a thread
                LOGGER.warning('The day has no bell: %s', type(error).__name__)
        try:
            await beat(bell)
        finally:
            if bell is not None:
                await bell.close()

    async def beat(bell):
        """The twin's heartbeat. Nothing above this restarts it.

        Everything downstream — the socket, the snapshot endpoint, the map —
        reads what this loop last wrote, so a tick that raises must not end it.
        Before this was guarded, one bad tick left the wire frozen on its last
        good snapshot with nothing anywhere saying why, which looks exactly like
        a twin that is simply very calm.
        """
        # AERODT_HEARTBEAT_TIMING=1: one run-log line a second of where the heartbeats went.
        timing = scenario_session.timing if scenario_session is not None else None
        timed_at = steady_seconds()
        unattended = getattr(app.state, "unattended", None)
        last_view = None
        while True:
            started = steady_seconds()
            try:
                # A disconnected tab lives until the workspace timeout. Check for
                # a returning viewer every tick without rebuilding its stationary
                # fleet ten times a second. Keep the host and active flights live.
                if (unattended and last_view is not None and started - last_view < 1.
                        and not physical_input.active and scenario_session is not None
                        and scenario_session.stationary_view and unattended()
                        and not app.state.has_background_jobs()):
                    await asyncio.sleep(min(tick, .1))
                    continue
                await update_once()
                last_view = started
            except asyncio.CancelledError:
                raise
            except Exception as error:
                LOGGER.exception("Twin update failed, continuing: %s", type(error).__name__)
                statuses["twin_update"] = SourceStatus("twin_update", "error",
                    message=f"트윈 갱신 오류 ({type(error).__name__})")
            else:
                statuses.pop("twin_update", None)
                # What the heartbeat cost: the day plays no faster than this computer keeps up.
                if scenario_session is not None and scenario_session.showing:
                    scenario_session.note_heartbeat(steady_seconds() - started)
            cadence = min(tick, .1) if physical_input.active or (scenario_session is not None and scenario_session.showing) else tick
            if timing is not None:
                timing.add('app.update_once', steady_seconds() - started)
                if started - timed_at >= 1.0 and run_log is not None:
                    timed_at = started
                    # A diagnostic line that cannot be written must not end the heartbeat.
                    try:
                        await asyncio.to_thread(run_log.log, 'heartbeat_timing', 'one second of heartbeats',
                                                data=dict(timing.take(), scopes=list(presence.counts())))
                    except asyncio.CancelledError:
                        raise
                    except Exception as error:
                        LOGGER.warning('Heartbeat timing not written: %s', type(error).__name__)
            if bell is not None and scenario_session.flying and scenario_session.showing:
                await bell.heard(.5)
                continue
            # By the fine clock: the coarse one reads how long a tick took in steps of 15.6 ms, and
            # the wait after it was out by as much (foundation/steady_clock.py).
            await asyncio.sleep(max(.005, cadence - (steady_seconds() - started)))

    @asynccontextmanager
    async def lifespan(app):
        nonlocal run_log, operational_audit
        workspace = Path(settings.get('workspace_directory') or ROOT / 'data/workspace')
        run_log = await asyncio.to_thread(RunLogger, workspace, 'web_dashboard',
            {'sources': [source.id for source in sources], 'fixture': any(source.provenance == 'fixture' for source in sources),
             'resource_budgets': budgets})
        operational_audit = await asyncio.to_thread(AuditJournal, run_log.run_dir)
        await asyncio.to_thread(run_log.log, 'started', 'Web Live Twin started; source status is authoritative')
        if scenario_session is not None:
            # Every collector pass the day's tick runs, with how long it stopped the process.
            scenario_session.on_collect = lambda record: run_log.log('collector_pass', 'collector pass', data=record)
        saved = None
        if settings.get('saved_satellites'):
            from data.ingestion.saved_gp import load_saved_gp
            saved = await asyncio.to_thread(load_saved_gp, settings['saved_satellites'])
            records.register(saved.source, saved.payload, saved.received_time,
                             format=saved.format, provenance=saved.provenance)
        elif 'celestrak' in statuses and not any(source.id == 'celestrak' for source in sources):
            # The provider is off in this process (AERODT_CELESTRAK, celestrak_enabled): nobody will restore
            # the copy an earlier run saved, and that copy is what there is to draw.
            try:
                saved = await asyncio.to_thread(records.restore, 'celestrak')
            except (ValueError, OSError, KeyError):
                LOGGER.warning('Saved satellites could not be read', exc_info=True)
        if saved:
            from datetime import datetime, timezone
            collected = datetime.fromtimestamp(saved.received_time, timezone.utc).isoformat()
            statuses[saved.source] = SourceStatus(saved.source, 'cached', saved.received_time,
                f'저장 궤도 기반 계산, 수집 {collected}, API 요청 중지')
        world.replace((), time.time(), tuple(statuses.values()))
        wires.publish(world.snapshot())
        jobs = [asyncio.create_task(poll(source)) for source in sources]
        if workspaces is not None:
            jobs.append(asyncio.create_task(workspaces.reap()))
        if scenario_session is not None:
            scenario_session.start_flying(min(tick, .1))
        jobs.append(asyncio.create_task(update()))
        jobs.append(asyncio.create_task(physical_input.run()))
        jobs.append(asyncio.create_task(physical_operations.run()))
        # The shared relay prepares both flight choosers once, after startup.
        # platform.json: vworld_prefetch_radius_m (0 turns it off), _delay_s, and _routes: also the city along the
        # saved routes, tens of gigabytes and hours of requests to the provider, so only where the operator wants it.
        prefetch_radius = float(settings.get('vworld_prefetch_radius_m', 1500) or 0)
        if prefetch_radius > 0:
            from communication.external.vworld_prefetch import PREFETCH_LEAVES_FREE, VWorldPrefetch, points_along
            from communication.external.vworld_texture import ASTC_INSTALLED
            app.state.vworld_prefetch = VWorldPrefetch(vworld_tiles, codec='bc', radius_m=prefetch_radius,
                                                       webp_radius_m=500, astc_radius_m=500 if ASTC_INSTALLED else 0)
            prefetch_routes = bool(settings.get('vworld_prefetch_routes', False))

            def network_state():
                return vertiport_records.version, route_records.version

            def flight_ways():
                """The two ends (degrees) of every saved link."""
                network = route_network.network(route_records.nodes(), route_records.links(), vertiports.list())
                ends = {end['id']: (end['longitude'], end['latitude']) for end in (*network['nodes'], *network['fatos'])}
                return [(ends[link['from']], ends[link['to']]) for link in network['links']]

            def flight_places():
                from solutions.aam.flight_simulation.mission.places import place_summaries
                ports = vertiport_records.list()
                try:
                    fields = place_summaries(ROOT / 'data/simulation/drone')
                except (OSError, ValueError, KeyError, TypeError):
                    LOGGER.warning('Drone sites unavailable for V-World prefetch')
                    fields = []
                try:
                    ways = points_along(flight_ways()) if prefetch_routes else []
                except (OSError, ValueError, KeyError, TypeError):
                    LOGGER.warning('Routes unavailable for V-World prefetch')
                    ways = []
                return list(dict.fromkeys(
                    (r['longitude'], r['latitude']) for r in [*ports, *fields]
                    if isinstance(r.get('longitude'), (int, float)) and isinstance(r.get('latitude'), (int, float)))), ways

            async def prefetch_flight_places():
                await asyncio.sleep(float(settings.get('vworld_prefetch_delay_s', 60)))
                # Counted now, in a quiet moment, or the first new tile a visitor asks for waits for it.
                await asyncio.to_thread(vworld_tile_records.learn_usage)
                await app.state.vworld_prefetch.follow(network_state, flight_places,
                    room=lambda: vworld_tile_records.free_bytes() > PREFETCH_LEAVES_FREE,
                    report=lambda event, data: asyncio.to_thread(run_log.log, 'vworld_prefetch_' + event,
                                                                 'V-World 3D around vertiports, flight sites and routes', data=data))

            jobs.append(asyncio.create_task(prefetch_flight_places()))
        if not _shared:
            hangar.controllers.start()
        try:
            yield
        finally:
            if scenario_session is not None:
                # Before everything else that waits: the thread would go on flying meanwhile.
                try:
                    await asyncio.to_thread(scenario_session.stop_flying)
                except Exception as error:
                    LOGGER.exception("The day's thread did not end: %s", type(error).__name__)
            if not _shared:
                await asyncio.to_thread(hangar.controllers.close)
            if workspaces is not None:
                await workspaces.close()
            app.state.landing_assist.close()
            await twinning_test.stop()
            await sdc_session.close()
            await asyncio.to_thread(comm_geography.close)
            for job in jobs:
                job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
            for model in risk_workers:await asyncio.to_thread(model.close)
            await asyncio.to_thread(camera_detector.close)
            await asyncio.gather(*(endpoint.aclose() for endpoint in cesium_endpoints))
            if scenario_session is not None:
                await asyncio.to_thread(plan_generator.close)
                await asyncio.to_thread(scenario_session.close, release_day=True)
            if not _shared and local_dem is not None:
                local_dem.close()
            if not _shared and conditioned_dem is not None:
                conditioned_dem.close()
            await asyncio.to_thread(operational_audit.close)
            await asyncio.to_thread(run_log.log, 'audit_closed', 'Operational I/O journal closed', data=operational_audit.health())
            await asyncio.to_thread(run_log.finish, 'stopped')

    app = FastAPI(title="AeroDT Live Twin", lifespan=lifespan)
    # Public asset prefixes never match the API. Dispatch them before visiting
    # every domain router for each imported module, model, and texture.
    if _shared is None:
        module_cache = budgets['module_cache_bytes'] // 3
        from .solution_assets import mount_solution_assets
        script_addresses = mount_solution_assets(app, ROOT, module_cache)
        for route, directory in (("/visualization", "visualization/web"),
                ("/communication", "communication/browser"),
                ("/visual-assets", "models/visual_assets"),
                # Earth and sky images for the satellite view, built locally by
                # tools/visual_assets/build_space_assets.py (not in Git).
                ("/space-assets", settings.get("space_asset_directory") or "data/workspace/space_assets/web")):
            files = BufferedModelFiles if route == '/visual-assets' else RevalidatedStaticFiles
            if route == '/visual-assets':
                options = dict(cache_bytes=budgets['model_cache_bytes'],
                               file_bytes=budgets['model_file_bytes'])
            else:
                options = dict(cache_bytes=module_cache if route != '/space-assets' else 0)
            app.mount(route, files(directory=ROOT / directory, check_dir=False, **options), name=route[1:])

    from communication.web.domains.uam.camera_detection_routes import create_camera_detection_router
    app.include_router(create_camera_detection_router(camera_detector.predict, camera_detector.describe, camera_detector.release))
    app.state.camera_detector = camera_detector
    from communication.web.domains.uam.twinning_test_routes import create_twinning_test_router
    app.include_router(create_twinning_test_router(twinning_test))
    app.state.twinning_test = twinning_test
    from communication.web.domains.satellite.sdc_routes import create_sdc_router
    from solutions.satellite.mission_simulation.missions import run_missions
    from solutions.satellite.orbit_design.analysis import analyse as analyse_orbit_design
    app.include_router(create_sdc_router(sdc_session, analyse_orbit_design,
                                         ROOT / 'solutions/satellite/mission_simulation/standin_functions.py', missions=run_missions))
    app.state.sdc_session = sdc_session
    app.add_middleware(TileAwareGZipMiddleware)
    from communication.web.domains.uam.audit_routes import OperationalAuditMiddleware, create_audit_router
    app.add_middleware(OperationalAuditMiddleware, audit=audit)
    app.include_router(create_audit_router(lambda: operational_audit, AuditRecords(workspace_directory / 'logs/runs')))
    app.state.ingestion = records
    app.state.world = world
    app.state.physical_input = physical_input
    from communication.web.domains.uam.physical_uam_routes import create_physical_uam_router
    app.include_router(create_physical_uam_router(physical_input))
    app.include_router(create_router(payload, catalog, min(settings["stream_seconds"], .1), wait_for_change, timed_trajectory,
        report_view=view_window.report, audit=audit, presence=presence))

    if _shared:
        local_package, local_dem, bare_earth_dem = _shared.local_package, _shared.local_dem, _shared.bare_earth_dem
        local_tiles, conditioned_tiles = _shared.local_tiles, _shared.conditioned_tiles
        orthophoto, vworld = _shared.orthophoto, _shared.vworld
        cesium_endpoints = ()
    else:
        from communication.web.building_routes import create_building_router
        from communication.external.cesium_buildings import BuildingEndpoint
        from communication.web.terrain_routes import create_terrain_router
        from communication.external.cesium_terrain import TerrainEndpoint
        from data.terrain.local_dem import LocalDem
        from visualization.local_terrain import LocalTerrainTiles
        from communication.web.local_terrain_routes import create_local_terrain_router
        local_dem = None
        local_package = Path(settings.get("local_dem_directory") or workspace_directory / "terrain/user_dem")
        try:
            local_dem = LocalDem(local_package)
        except (OSError, ValueError, KeyError, TypeError):
            pass  # Optional package: never fail the global dashboard or expose a local path.
        local_tiles = LocalTerrainTiles(local_dem) if local_dem else None
        app.include_router(create_local_terrain_router(local_tiles))
        # Separate optional visual data: never replace the manual-flight elevation source.
        conditioned_dem = None
        conditioned_path = settings.get('conditioned_dem_directory')
        if conditioned_path:
            try:
                conditioned_dem = LocalDem(ROOT / conditioned_path)
            except (OSError, ValueError, KeyError, TypeError):
                LOGGER.warning('Conditioned DEM unavailable; World Terrain remains available')
        conditioned_tiles = LocalTerrainTiles(conditioned_dem) if conditioned_dem else None
        app.include_router(create_local_terrain_router(conditioned_tiles, source='conditioned'))
        # FABDEM supplies map terrain and ground elevations for simulated route planning.
        bare_earth_dem = None
        bare_earth_path = settings.get('bare_earth_dem_directory')
        if bare_earth_path:
            try:
                bare_earth_dem = LocalDem(ROOT / bare_earth_path)
            except (OSError, ValueError, KeyError, TypeError):
                LOGGER.warning('Bare-earth DEM unavailable; World Terrain remains available')
        shore = ROOT / 'models/visual_assets/environment/street_lights/han_banks.bin'
        bare_tiles = LocalTerrainTiles(bare_earth_dem, shore_path=shore) if bare_earth_dem else None
        app.include_router(create_local_terrain_router(bare_tiles, source='bare_earth'))
        # Downloaded orthophoto sheets (ADR 20261119_orthophoto_imagery): display only.
        from data.imagery.orthophoto_tiles import OrthophotoTiles
        from communication.web.orthophoto_routes import create_orthophoto_router
        orthophoto = None
        if settings.get('orthophoto_package'):
            try:
                orthophoto = OrthophotoTiles(ROOT / settings['orthophoto_package'])
            except (OSError, ValueError, RuntimeError):
                LOGGER.warning('Orthophoto package unavailable; V-World imagery remains')
        app.include_router(create_orthophoto_router(orthophoto))
        cesium_endpoints = []
        token = os.environ.get('AERODT_CESIUM_ION_TOKEN')
        for enabled, adapter, router in (
                (settings.get('buildings_enabled'), BuildingEndpoint, create_building_router),
                (settings.get('terrain_enabled', settings.get('buildings_enabled')), TerrainEndpoint, create_terrain_router)):
            endpoint = adapter(token) if enabled and token else None
            if endpoint is not None:
                cesium_endpoints.append(endpoint)
            app.include_router(router(endpoint.fetch if endpoint else None))

        # V-World relays national imagery tiles and building cells with the key kept here.
        from communication.web.vworld_routes import create_vworld_router
        from communication.external.vworld import VWorldClient
        from communication.external.vworld_texture_worker import TextureWorkerPool
        from data.ingestion.vworld_tiles import VWorldTileRecords
        tile_cache = Path(settings.get("tile_cache_directory") or workspace_directory / "cache")
        vworld_tile_records = VWorldTileRecords(tile_cache / "vworld_3d")
        # Facade texture conversion runs in child processes: it holds the GIL, and
        # in this process it stalled the event loop and the simulation per tile.
        vworld_texture_workers = TextureWorkerPool()
        vworld_key = os.environ.get('AERODT_VWORLD_API_KEY')

        def map_open():
            # A page on this server's own stream, or in one of the visitors' own simulations.
            return bool(presence.scopes()) or (workspaces is not None and workspaces.describe()["in_use"] > 0)

        tile_options = dict(tile_records=vworld_tile_records, texture_workers=vworld_texture_workers, attended=map_open,
                            tiles_cache_bytes=budgets['tile_cache_bytes'],
                            imagery_cache_bytes=budgets['imagery_cache_bytes'],
                            imagery_cache_entries=budgets['imagery_cache_entries'])
        vworld = VWorldClient(vworld_key, settings.get('vworld_domain') or f"http://{settings['host']}:{settings['port']}",
                              **tile_options) \
            if settings.get('vworld_enabled') and vworld_key else None
        if vworld is not None:
            cesium_endpoints.append(vworld)
        # Public textured tiles have no key parameter. This does NOT enable WMTS,
        # footprints or airspace without their own configured credential.
        vworld_tiles = vworld or VWorldClient(None, "", public_tiles_only=True, **tile_options)
        if vworld is None:
            cesium_endpoints.append(vworld_tiles)
        app.include_router(create_vworld_router(vworld, tiles_client=vworld_tiles))

        @app.get("/api/visualization/vworld/prefetch", include_in_schema=False)
        async def vworld_prefetch_status():
            # Shared prefetch progress (see lifespan); display data only.
            prefetch = getattr(app.state, "vworld_prefetch", None)
            return {"enabled": prefetch is not None, **(dict(prefetch.status) if prefetch else {})}

        from communication.web.weather_routes import create_weather_router
        app.include_router(create_weather_router(weather_conditions))
        from communication.web.domains.uam.operations_watch_routes import create_operations_watch_router, watch_weather
        seoul_weather = OpenMeteoSource(dict(lamin=37.47, lamax=37.63, lomin=126.86, lomax=127.12))
        ulsan_weather = OpenMeteoSource(dict(lamin=35.42, lamax=35.66, lomin=129.12, lomax=129.48))
        app.include_router(create_operations_watch_router(
            workspace_directory / "aam_watch", watch_weather(seoul_weather, read_conditions),
            ulsan_weather=watch_weather(ulsan_weather, read_conditions)))

    from solutions.aam.aircraft_analysis.hangar import Hangar
    from solutions.aam.aircraft_analysis.route import fly as fly_electric
    from communication.web.flight_lab import DesignIdentity, create_flight_lab_router
    from data.simulation.electric_designs import ElectricDesigns
    hangar = (_shared.hangar if _shared else
              Hangar(ElectricDesigns(workspace_directory / "simulation/flight_lab.sqlite")))
    if not _shared:
        app.state.controller_server = hangar.controllers
        app.include_router(create_flight_lab_router(hangar))
    from server.web_dashboard.domains.drone import drone_router
    app.include_router(drone_router(ROOT, workspace_directory, flights_only=bool(_shared), hangar=hangar,
                                    training_directory=settings.get("urban_training_directory"),
                                    elevation_msl=bare_earth_dem.sample_msl if bare_earth_dem else None))
    from server.web_dashboard.domains.uam.vehicle_vdt import vehicle_vdt_router
    background_jobs = []
    app.include_router(vehicle_vdt_router(ROOT, workspace_directory, background_jobs=background_jobs))
    # Landing assist (ADR 20261123_uam_landing_assist): OperationalTwin's cabin display, training, verification.
    from server.web_dashboard.domains.uam.landing_assist import landing_assist_router
    landing_router, app.state.landing_assist = landing_assist_router(workspace_directory)
    app.include_router(landing_router)

    # The data library: what the operator decided about each source, and what
    # each source is doing right now. Storage is Data's, policy is applied live.
    from communication.web.library_routes import create_library_router

    class Library:
        # Which runtime status speaks for each library source, in order of preference.
        REPORTERS = {"aircraft": ("opensky", "fixture_aircraft"), "satellite": ("celestrak", "celestrak_saved", "fixture_satellites"),
                     "weather": ("open_meteo",), "uam": ("physical_uam",)}

        def state(self):
            reported = []
            for source in describe_library()["sources"]:
                # Whatever is actually feeding the display speaks for the source:
                # with live requests off, the saved orbits are the honest answer.
                present = [statuses[key] for key in self.REPORTERS.get(source["id"], ()) if key in statuses]
                status = next((item for item in present if item.status not in ("paused", "disabled")),
                              present[0] if present else None)
                if status is not None:
                    reported.append({"id": source["id"], "status": status.status, "message": status.message,
                                     "updated_at": status.updated_at})
                elif source["id"] == "state_estimation":
                    # The estimator is not fed by a provider: what it is doing is
                    # the model it is running.
                    chosen = library.estimation()
                    model = synchronizer.aircraft_model(chosen)
                    reported.append({"id": source["id"],
                                     "status": "ready" if chosen["enabled"] else "disabled",
                                     "message": (f"{model.get('label', model['model_id'])} 적용 중"
                                                 if chosen["enabled"] else "관측값 그대로 표시 (추정 꺼짐)"),
                                     "updated_at": None})
                elif source["id"] == "trajectory_prediction":
                    chosen = library.estimation()
                    drawing = synchronizer.prediction_model(chosen)
                    if not chosen["prediction"]:
                        status, message = "disabled", "표시 꺼짐"
                    elif not chosen["enabled"]:
                        status, message = "disabled", "상태 추정이 꺼져 있어 그릴 것이 없습니다"
                    elif drawing is None:
                        picked = ai_models.find(chosen["prediction_model"]) or {}
                        status = "unavailable"
                        message = (f"{picked.get('label', chosen['prediction_model'])}: "
                                   f"{picked.get('requires', '조건 미상')}가 필요해 공급자 항공기에는 적용되지 않습니다")
                    else:
                        status = "ready"
                        message = f"{drawing.get('label', drawing['model_id'])}, {int(chosen['prediction_seconds'])}초"
                        if drawing['model_id'] == 'gru_direct_v1_1':
                            message = ('보정 입력 기반 GRU, 최대 15초, 첫 관측 이후 3초 필요, '
                                       '관측 경과 45초 이상 중단, 보정 입력 정확도 미검증')
                    reported.append({"id": source["id"], "status": status, "message": message, "updated_at": None})
                elif source["id"] == "uam_prediction":
                    # A UAM's prediction does not depend on the estimator: the
                    # twin is flying it, so there is always a state to project.
                    # What it does depend on is a model that can run here.
                    chosen = library.estimation()
                    drawing = synchronizer.uam_prediction_model(chosen)
                    if not chosen.get("uam_prediction"):
                        status, message = "disabled", "표시 꺼짐"
                    elif drawing is None:
                        picked = ai_models.find(chosen.get("uam_prediction_model")) or {}
                        status = "ready" if picked.get('ready') else "unavailable"
                        message = (f"{picked.get('label', chosen.get('uam_prediction_model'))}: "
                                   f"{('선택 기체의 입력 이력 준비 후 계산' if picked.get('ready') else picked.get('reason') or picked.get('requires', '조건 미상'))}")
                    else:
                        status = "ready"
                        message = (f"{drawing.get('label', drawing['model_id'])}, "
                                   f"{int(chosen.get('uam_prediction_seconds', 60))}초")
                    reported.append({"id": source["id"], "status": status, "message": message, "updated_at": None})
                elif source["id"] == "risk_prediction":
                    model=risk_description();enabled=library.values['risk_prediction']['enabled']
                    reported.append({'id':'risk_prediction','status':('ready' if model['ready'] else 'unavailable') if enabled else 'disabled',
                        'message':('선택 기체 주변만 계산, 2D 연구용 / 충돌 확률 아님' if model['ready'] else model['reason']) if enabled else 'AI 위험 예측 꺼짐', 'updated_at':None})
                elif source["id"] in ("terrain", "buildings", "imagery"):
                    # Which provider is chosen decides which credential has to be there.
                    chosen = library.values.get(source["id"], {}).get("provider", "")
                    if source["id"] == "imagery" and chosen == "ngii_ortho":
                        configured = orthophoto is not None
                        message = (f"정사영상 {orthophoto.metadata()['sheets']}장, 그 밖은 브이월드" if configured
                                   else "정사영상 없음, 브이월드 위성영상으로 표시")
                    elif source["id"] == "imagery":
                        configured = vworld is not None or not chosen.startswith("vworld")
                        message = "지도에 표시 중" if configured else "브이월드 인증 설정 필요 (vworld.json)"
                    elif source["id"] == "terrain" and chosen == "local_dem":
                        configured = local_tiles is not None
                        message = "로컬 DEM 준비됨, 범위 밖 Cesium (별도 인증 필요)" if configured else "로컬 DEM 없음, Cesium으로 대체"
                    elif source['id'] == 'terrain' and chosen == 'conditioned_dem':
                        configured = conditioned_tiles is not None
                        message = '보정 DEM 준비됨, 범위 밖 Cesium' if configured else '보정 DEM 없음, Cesium으로 대체'
                    elif source["id"] == "buildings" and chosen == "vworld_3d":
                        configured = True
                        message = "공개 정밀 3D 타일 사용 가능 (지역별 구축 범위 상이)"
                    elif source["id"] == "buildings" and chosen == "vworld_hybrid":
                        configured = vworld is not None
                        message = ("근거리 공개 실사 3D, 원거리 단순 건물 사용 가능 (실사 구축 범위 상이)"
                                   if configured else
                                   "근거리 공개 실사 3D 사용 가능, 원거리 단순 건물은 브이월드 인증 설정 필요 (vworld.json)")
                    elif source["id"] == "buildings" and chosen == "vworld":
                        configured = vworld is not None
                        message = "브이월드 연결됨" if configured else "브이월드 인증 설정 필요 (vworld.json)"
                    else:
                        configured = bool(os.environ.get("AERODT_CESIUM_ION_TOKEN")) and bool(settings.get("buildings_enabled"))
                        message = "공급자 연결됨" if configured else "인증 설정 필요"
                    reported.append({"id": source["id"], "status": "ready" if configured else "unavailable",
                                     "message": message, "updated_at": None})
                else:
                    reported.append({"id": source["id"], "status": "pending", "message": "연동 준비 중", "updated_at": None})
            return reported

        def describe(self):
            result={**describe_library(library.values), "state": self.state()}
            result['ai_models']['models']=[risk_description() if model['model_id']=='prism_2d_v1' else model for model in result['ai_models']['models']]
            return result

        def apply(self, body):
            with library_write_lock:
                settled = validate_settings(body, base={"sources": library.values})
                settings_store.write(settled)
                library.apply(settled)
            return self.describe()

        def retry(self, source_id):
            # By the collector's own name (celestrak) or the library source it fills (satellite).
            collectors = [source_id] if source_id in BINDINGS else [key for key, bound in BINDINGS.items() if bound == source_id]
            if not collectors:
                raise ValueError(f"{source_id}: 다시 연결할 수 있는 자료가 아닙니다")
            for collector in collectors:
                resume_source(collector)
            return self.describe()

    app.include_router(create_library_router(Library()))
    from communication.web.domains.uam.risk_routes import create_risk_router
    def write_risk_settings(patch):
        if set(patch)-set(library.values['risk_prediction']):raise ValueError('알 수 없는 위험 예측 설정입니다.')
        with library_write_lock:
            settled=validate_settings({'sources':{'risk_prediction':patch}},base={'sources':library.values})
            settings_store.write(settled);library.apply(settled)
        return library.values['risk_prediction']
    app.state.risk_predictor=risk_predictor
    # Objects a viewer's camera detector has placed in the world. They are not
    # the twin's state; they are listed beside it for the risk picture, and
    # each report is a sighting in the predictor's history with its own error.
    from data.simulation.perceived_objects import PerceivedObjects
    from communication.web.domains.uam.perception_routes import create_perception_router
    perceived=PerceivedObjects()
    def report_perception(body):
        kept=perceived.report(body)
        history=risk_predictor.history
        for item in kept:
            history.observe_perceived(item['entity_id'],item['state_time'],item['position_ecef_m'],item['sigma_m'],
                epoch=history.epoch,context=(item['continuity_id'],'perception','camera_ai',None))
        return kept
    app.include_router(create_perception_router(report_perception,perceived.current))
    app.state.perceived_objects=perceived
    def risk_picture():
        snapshot=world.snapshot()
        extra=[e for e in perceived.entities() if e.entity_id not in {x.entity_id for x in snapshot.entities}]
        return replace(snapshot,entities=(*snapshot.entities,*extra)) if extra else snapshot
    app.include_router(create_risk_router(
        lambda entity_id,**options:risk_predictor.predict(risk_picture(),entity_id,**options),
        lambda:library.values['risk_prediction'],write_risk_settings,risk_description,
        predict_injected=lambda entity_id,body,**options:risk_predictor.predict_injected(risk_picture(),entity_id,body,**options)))

    # Simulation assets: user-authored vertiports. Data owns the file, the model
    # library validates and compiles the layout, the wire only relays results.
    from communication.web.domains.uam.simulation_routes import create_simulation_router
    from data.simulation.vertiport_records import VertiportRecords
    from models.vertiport_layout import describe_options, generate_layout, validate_definition
    vertiport_records = VertiportRecords(
        Path(settings.get('workspace_directory') or ROOT / 'data/workspace') / 'simulation/vertiports.json')

    from server.web_dashboard.domains.uam.operations.saved_layouts import LayoutTemplates, SavedLayouts
    layout_templates = _shared.layout_templates if _shared else LayoutTemplates()

    class Vertiports:
        def __init__(self):
            self.layouts = SavedLayouts(vertiport_records, self.wire, templates=layout_templates)

        @staticmethod
        def wire(record):
            # Saved definitions may predate later fields; validation fills the defaults.
            definition = validate_definition(record)
            return dict(definition, layout=generate_layout(definition))

        def list(self):
            return self.layouts.read()

        def get(self, identifier):
            record = vertiport_records.get(identifier)
            return None if record is None else self.wire(record)

        def edit(self, operation):
            session = getattr(app.state, "scenario_session", None)
            return session.edit_infrastructure(operation) if session else operation()

        def create(self, body):
            return self.edit(lambda: self.wire(vertiport_records.create(validate_definition(body))))

        def update(self, identifier, body):
            definition = validate_definition(body)
            record = self.edit(lambda: vertiport_records.update(identifier, definition))
            return None if record is None else self.wire(record)

        def delete(self, identifier):
            return self.edit(lambda: vertiport_records.delete(identifier))

        def preview(self, body):
            return generate_layout(validate_definition(body))

        @staticmethod
        def options():
            # The groups already in use, so a form can offer them instead of
            # asking everyone to spell 수도권 the same way twice. The module
            # describing the options is pure; only the store knows these.
            used = sorted({str(record.get('group') or '').strip()
                           for record in vertiport_records.list()} - {''})
            return {**describe_options(), 'groups': used}

    def vertiport_edit_state():
        session = getattr(app.state, "scenario_session", None)
        # Read without the day's lock: the event loop asks, and must not wait for the step that is being flown.
        state = session.state if session else "idle"
        locked = state in ("playing", "paused")
        return {"locked": locked, "state": state, "message":
                "시뮬레이션 진행 중에는 이착륙 높이를 변경할 수 없습니다. 시뮬레이션을 종료한 뒤 수정해 주세요." if locked else ""}

    vertiports = Vertiports()
    app.include_router(create_simulation_router(vertiports, edit_state=vertiport_edit_state))

    # The demand setup's starting point: how much of a day belongs to each deck,
    # from the travel-demand shares we were given. Read-only; what the operator
    # changes rides in the request the panel builds.
    from communication.web.domains.uam.demand_routes import create_demand_router
    app.include_router(create_demand_router(vertiports.list))

    # Routes: waypoints and segment links between them and the vertiports'
    # FATOs. Data owns the file, the model library validates and derives the
    # FATO endpoints from the vertiport layouts, a locality name comes from
    # OpenStreetMap when a waypoint is left unnamed.
    from communication.external.place_names import PlaceNameLookup
    from communication.web.domains.uam.simulation_routes import create_revision_router, create_route_router
    from data.simulation.route_records import RouteRecords
    from models import route_network
    route_records = RouteRecords(
        Path(settings.get('workspace_directory') or ROOT / 'data/workspace') / 'simulation/routes.json')

    # Every request edits in a thread of its own: what one has checked must still hold when it writes.
    route_edit = threading.Lock()

    class Routes:
        @staticmethod
        def endpoints():
            nodes = {node["id"]: node for node in route_records.nodes()}
            fatos = {fato["id"]: fato for fato in route_network.fato_endpoints(vertiports.list())}
            return nodes, fatos

        def network(self):
            return route_network.network(route_records.nodes(), route_records.links(), vertiports.list())

        @staticmethod
        def options():
            return route_network.describe_options()

        def create_node(self, body):
            with route_edit:
                names = [node["name"] for node in route_records.nodes()]
                return route_records.create_node(route_network.validate_node(body, names))

        def update_node(self, identifier, body):
            with route_edit:
                names = [node["name"] for node in route_records.nodes() if node["id"] != identifier]
                return route_records.update_node(identifier, route_network.validate_node(body, names))

        def delete_node(self, identifier):
            with route_edit:
                return route_records.delete_node(identifier)

        def create_link(self, body):
            with route_edit:
                nodes, fatos = self.endpoints()
                return route_records.create_link(route_network.validate_link(body, nodes, fatos, route_records.links()))

        def update_link(self, identifier, body):
            with route_edit:
                nodes, fatos = self.endpoints()
                definition = route_network.validate_link(dict(body, id=identifier), nodes, fatos, route_records.links())
                return route_records.update_link(identifier, definition)

        def delete_link(self, identifier):
            with route_edit:
                return route_records.delete_link(identifier)

    place_lookup = PlaceNameLookup() if settings.get("place_names_enabled", True) else None

    # Where a route meets the buildings under it: the V-World footprints of the
    # cells the link crosses, measured against the eased height profile. The
    # display sends the terrain heights along each link; the cells come from the
    # relay's own cache, a few at a time.
    from models import route_conflicts

    async def check_conflicts(body):
        links = route_conflicts.validate_request(body)
        # The ground the display has given to vertiport decks. A building a deck
        # stands on is not drawn and is not measured; the map and this check
        # then answer the same question about the same city.
        cleared = route_conflicts.validate_cleared(body)
        under = await asyncio.to_thread(lambda: [route_conflicts.cells_for_link(link) for link in links])
        wanted = {cell for cells_of_link in under for cell in cells_of_link}
        gate = asyncio.Semaphore(6)

        async def fetch(cell):
            async with gate:
                return cell, await vworld.buildings(*cell)

        cells = dict(await asyncio.gather(*(fetch(cell) for cell in sorted(wanted))))
        report = {}
        for link, cells_of_link in zip(links, under):
            buildings = route_conflicts.buildings_under(cells_of_link, cells)
            report[link["id"]] = await asyncio.to_thread(route_conflicts.check_link, link, buildings, cleared)
        return {"links": report, "cells": len(wanted), "cleared": len(cleared),
                "tight_clearance_m": route_conflicts.TIGHT_CLEARANCE_M}

    app.include_router(create_route_router(Routes(), place_lookup.lookup if place_lookup else None,
                                           check_conflicts if vworld is not None else None))

    # One short answer for every screen that has this open: a hash over the
    # stored simulation records. It changes on any create, edit or delete, so a
    # second browser can notice the file moved without fetching the whole lot.
    # Every open page asks for this every 2 s and every 5 s, and serialising
    # and hashing every vertiport, node and link each time was tens of
    # milliseconds of the interpreter for a 71-byte answer, taken from the
    # day's tick and the pilot's control step. The stores count their saves,
    # so the digest is made once per version pair and handed out until
    # either store saves again.
    revision_cache = {}

    def simulation_revision():
        key = (getattr(vertiport_records, 'version', None), getattr(route_records, 'version', None))
        known = revision_cache.get(key) if None not in key else None
        if known is not None:
            return dict(known)
        records = vertiport_records.list()
        nodes, links = route_records.nodes(), route_records.links()
        stamp = hashlib.sha1()
        for group in (records, nodes, links):
            for record in group:
                stamp.update(json.dumps(record, sort_keys=True, ensure_ascii=False).encode("utf-8"))
            stamp.update(b"|")
        answer = {"revision": stamp.hexdigest()[:16], "vertiports": len(records),
                  "nodes": len(nodes), "links": len(links)}
        if None not in key:
            revision_cache.clear()
            revision_cache[key] = dict(answer)
        return answer

    app.include_router(create_revision_router(simulation_revision))

    from data.reports.design_report_files import DesignReportFiles
    from communication.web.domains.uam.design_report_routes import create_design_report_router
    from server.web_dashboard.domains.uam.design_reports import DesignReports
    design_reports = DesignReports(
        vertiports=vertiports.list, nodes=route_records.nodes, links=route_records.links,
        version=lambda: (vertiport_records.version, route_records.version),
        files=DesignReportFiles(workspace_directory / 'reports/design'),
        boundaries_path=ROOT / 'solutions/aam/integrated_operations/ui/planning/geography/korea_cities_20260701.json',
        audit=audit)
    app.include_router(create_design_report_router(design_reports))

    # Airspace: prohibited, restricted and danger areas and the rest of the
    # national aeronautical map, fetched once a day and kept in the workspace.
    # Without a credential the map is told so and shows nothing.
    from communication.external.airspace import AirspaceSource
    from communication.web.domains.uam.airspace_routes import create_airspace_router
    # The V-World key (vworld.json) serves the 항공정보도 layers directly; a
    # 공공데이터포털 key (datago.json) needs the dataset's own WFS url in the config.
    airspace_config = dict(settings.get('airspace') or {})
    if not airspace_config.get('provider'):
        airspace_config['provider'] = 'vworld' if os.environ.get('AERODT_VWORLD_API_KEY') else 'wfs'
    airspace_key = os.environ.get('AERODT_VWORLD_API_KEY') if airspace_config['provider'] == 'vworld' else os.environ.get('AERODT_DATAGO_SERVICE_KEY')
    airspace = _shared.airspace if _shared else None
    if not _shared and settings.get('airspace_enabled', True) and airspace_key and (
            airspace_config['provider'] == 'vworld' or airspace_config.get('url')):
        airspace = AirspaceSource(airspace_config, airspace_key,
                                  Path(settings.get('workspace_directory') or ROOT / 'data/workspace') / 'airspace',
                                  domain=settings.get('vworld_domain') or 'localhost')
    app.state.airspace = airspace
    app.include_router(create_airspace_router(airspace))

    # Flight plans: one whole flight derived from the vertiports and the route
    # network — taxi out, lift off, fly the corridor, land, taxi in, charge.
    # Composition only: planning does not run physics; execution consumes a
    # stored plan snapshot, even if the editor/network subsequently changes.
    from communication.web.domains.uam.plan_routes import create_plan_router
    from communication.web.domains.uam.run_routes import create_run_router
    from data.simulation.flight_plans import FlightPlans
    from data.simulation.flight_runs import FlightRuns
    from solutions.aam.integrated_operations.mission.flight_planning import FlightPlanning
    from solutions.aam.integrated_operations.mission.flight_execution import FlightExecution

    simulation_directory = Path(settings.get('workspace_directory') or ROOT / 'data/workspace') / 'simulation'
    flight_runs = FlightRuns(simulation_directory / 'runs')
    # How fast a UAM is flown, as the pilot sets it. One profile for the whole
    # dashboard: two flights drawn side by side at different speeds would be two
    # different days on the same map. Where a flight goes and how high is not
    # here — the route network decides that and the aircraft follows it.
    from communication.web.domains.uam.operating_profile_routes import create_operating_profile_router
    from data.settings.operating_profile_settings import OperatingProfileSettings
    operating_profile = OperatingProfileSettings(simulation_directory / 'operating_profile.json')
    app.state.operating_profile = operating_profile
    app.include_router(create_operating_profile_router(operating_profile))

    # The home screen's catalogue: which solutions this installation can open,
    # read from the solution and module manifests. Read only.
    from communication.web.solution_routes import create_solution_router
    from solutions import registry as solution_registry
    app.include_router(create_solution_router(
        lambda: solution_registry.describe(runtime_only=settings.get("runtime_only", False))))

    # The vertiport studio: hand-drawn decks, run full to read their capacity.
    # It keeps its own studies and never touches the map vertiports or a run.
    from communication.web.domains.uam.vertiport_studio_routes import create_vertiport_studio_router
    from data.simulation.vertiport_design_records import VertiportDesignRecords
    from solutions.aam.integrated_operations.mission.vertiport_studio import VertiportStudio
    app.include_router(create_vertiport_studio_router(VertiportStudio(
        VertiportDesignRecords(workspace_directory / 'simulation/vertiport_studies.json'),
        # Its presets are the map's installed vertiports, read (never written) as the map has them.
        installed=lambda: vertiports.list())))

    # The route studio: a drawn route network and a day of point traffic over it.
    # It may read the stored map network as a starting copy; it never writes to it.
    from communication.web.domains.uam.route_studio_routes import create_route_studio_router
    from data.simulation.route_catalog_records import RouteCatalogRecords
    from data.simulation.study_records import StudyRecords
    from solutions.aam.integrated_operations.mission.route_studio import RouteStudio
    route_studies = StudyRecords(workspace_directory / 'simulation/route_studies.json', 'RD')
    route_studio = RouteStudio(
        route_studies,
        existing=lambda: (vertiports.list(), Routes().network()),
        catalog_records=RouteCatalogRecords(ROOT / 'data/simulation/examples', workspace_directory))
    app.include_router(create_route_studio_router(route_studio))

    from communication.web.domains.uam.comm_studio_routes import create_comm_studio_router
    from data.terrain.radio_area import RadioAreas
    from solutions.aam.integrated_operations.mission.comm_studio import CommStudio
    from solutions.aam.integrated_operations.mission.comm_geography import CommGeography

    radio_host = _shared.workspace_directory if _shared else workspace_directory

    def prepare_radio_area(identifier, name, bounds):
        from solutions.aam.integrated_operations.mission.radio_area_import import prepare_area
        return prepare_area(workspace_directory, identifier, name, bounds, dem_directory=local_package,
                            mbtiles_path=settings.get('radio_mbtiles_path'), shared=radio_host)

    comm_areas = RadioAreas(workspace_directory)
    comm_geography = CommGeography(comm_areas, ROOT / 'solutions/aam/integrated_operations/ui/planning/geography/korea_cities_20260701.json',
                                   vertiports.list, prepare_radio_area)

    # A portable dashboard export may already contain our pinned Cesium distribution.
    # Serve only its engine assets. Operator files elsewhere in an export stay private.
    from server.web_dashboard.comm_map_assets import mount_comm_map_assets
    comm_engine_base = (_shared.comm_engine_base if _shared else
                        mount_comm_map_assets(app, workspace_directory, settings.get('radio_cesium_directory')))

    @app.get("/api/v1/comm-studio/globe")
    async def comm_globe():
        return {"schema_version": 1, "engine_base_url": comm_engine_base, "vworld_buildings": bool(vworld)}

    def comm_networks():
        yield 'active', '저장 지도', Routes().network()
        for study in route_studies.list():
            yield study['id'], study['name'], study['network']

    app.include_router(create_comm_studio_router(CommStudio(
        comm_areas, StudyRecords(workspace_directory / 'simulation/comm_studies.json', 'CS'),
        comm_networks), comm_geography))

    # The PSU lab: a written rulebook answers every clash of a day of point traffic.
    # It reads route networks (the stored map and the saved route studies) and writes only its own studies.
    from communication.web.domains.uam.psu_lab_routes import create_psu_lab_router
    from data.settings.decision_settings import DecisionSettings
    from solutions.aam.integrated_operations.mission.psu_lab import PsuLab
    decision_store = DecisionSettings(workspace_directory / "settings/decisions.json")

    def psu_networks():
        yield 'active', '기존 시뮬레이션 환경', lambda: route_studio.existing()['network']
        for study in route_studies.list():
            yield study['id'], study['name'], lambda study=study: study['network']

    psu_lab = PsuLab(StudyRecords(workspace_directory / 'simulation/psu_studies.json', 'PL'),
                    psu_networks, policy=decision_store.read)
    app.include_router(create_psu_lab_router(psu_lab))

    from models.operations_buildings import OperationsBuildings
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation

    def operations_obstacles(ports):
        return OperationsBuildings(ROOT / "data/simulation/operations_buildings.zip", ports)

    operations_elevation = OperationsElevation(local_dem, bare_earth_dem)

    planning = FlightPlanning(vertiports=vertiports.list, network=Routes().network,
                              plans=FlightPlans(simulation_directory / 'plans'),
                              profile=operating_profile.read, hangar=hangar,
                              elevation=operations_elevation, obstacles_for=operations_obstacles)
    execution = FlightExecution(planning=planning, runs=flight_runs, root=ROOT, electric=fly_electric,
                                engine=str(settings.get('flight_engine') or 'auto').strip().lower())
    app.state.flight_runs = flight_runs
    app.state.flight_planning = planning
    app.state.flight_execution = execution
    app.include_router(create_plan_router(planning))
    from communication.web.domains.uam.manual_routes import create_manual_router
    from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries, manual_for_plan
    from data.simulation.manual_prediction_history import ManualPredictionHistory
    manual_prediction_history = ManualPredictionHistory()
    # The day is built further down, so it is reached through app.state rather
    # than passed: a manual session may be one airframe of it, and every pose
    # that session produces goes back into the day the rest of the fleet reads.
    # One globe, one clock, one fleet: a whole day and a single flight cannot
    # both be driving them, so whoever has the twin holds it here.
    from solutions.aam.integrated_operations.mission.twin_custody import TwinCustody
    twin_custody_holder = app.state.twin_custody = TwinCustody()
    app.include_router(create_manual_router(planning, workspace_directory, manual_prediction_history,
                                            elevation=local_dem.sample if local_dem else None,
                                            scenario=lambda: getattr(app.state, 'scenario_session', None),
                                            custody=twin_custody_holder,
                                            runtime_factory=lambda yaw, plan: manual_for_plan(yaw, plan, ROOT)))
    from solutions.aam.integrated_operations.mission.replay_prediction import ReplayPrediction
    replay_prediction = ReplayPrediction(flight_runs, uam_predictor, library.estimation, synchronizer.trajectory, manual_prediction_history)
    app.include_router(create_run_router(execution, replay_prediction))

    # A whole scheduled day: a flight-plan file loaded, set out on the decks and
    # flown forward on a clock the operator drives. It reads the same vertiports
    # and route network the single-flight planner does, and the elevation
    # package when the workspace has one, so a corridor above the ground is
    # above this ground.
    from communication.web.domains.uam.scenario_routes import create_scenario_router
    from communication.web.domains.uam.decision_routes import create_decision_router
    from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
    scenario_routes = Routes()
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots

    def scenario_pilots(policy=None):
        try:
            return ScenarioPilots.for_operating_day(VehiclePilotLibraries(ROOT), budgets,
                                                    (policy or {}).get('pilot'))
        except (RuntimeError, OSError) as error:
            raise ValueError(str(error)) from error

    from solutions.aam.integrated_operations.mission.turnaround_planning import PlanningSurvey

    def planning_survey(ports):
        return PlanningSurvey(ports, operations_elevation, operations_obstacles(ports),
                              decision_store.read().get("pilot", {}), operating_profile.read())

    scenario_session = ScenarioSession(pilots_factory=scenario_pilots, provisional_names=("지점 20",),
        policy=lambda: decision_store.read(),
        vertiports=vertiports.list, network=scenario_routes.network,
        elevation=operations_elevation, obstacles_for=operations_obstacles,
        profile=operating_profile.read,
        directory=simulation_directory / 'scenarios', log_workspace=workspace_directory,
        custody=twin_custody_holder, manage_process_gc=_shared is None)
    app.state.scenario_session = scenario_session

    from communication.web.domains.uam.analysis_routes import create_analysis_router
    from data.simulation.operations_records import OperationsRecords
    from server.web_dashboard.domains.uam.operations.physical_operations import PhysicalOperations
    from server.web_dashboard.operating_context import OperatingContext,OperatingReports
    from communication.web.domains.uam.operating_context_routes import create_operating_context_router
    physical_operations=PhysicalOperations(physical_input,workspace_directory/'physical_uam/operations')
    operating_context=OperatingContext(scenario_session,physical_operations,vertiports.list,scenario_routes.network,simulation_revision,decision_store,operating_profile)
    app.state.physical_operations=physical_operations;app.state.operating_context=operating_context
    physical_input.operation_status=operating_context.status
    app.state.operations_reports = OperatingReports(operating_context,OperationsRecords(simulation_directory / 'scenarios'),OperationsRecords(workspace_directory/'physical_uam/operations'))
    app.include_router(create_operating_context_router(operating_context))
    app.include_router(create_analysis_router(app.state.operations_reports))
    def load_example_scenario():
        # An example of the operator's own stands in for the delivered day.
        own = simulation_directory / "examples" / "seoul_day.csv"
        source = own if own.is_file() else ROOT / "data/simulation/examples/seoul_uam/examples/seoul_day.csv"
        if not source.is_file():
            raise ValueError("예시 비행계획 파일이 없습니다")
        return scenario_session.load(source.read_bytes(), name="예시 비행계획")

    app.include_router(create_scenario_router(scenario_session, load_example=load_example_scenario))

    def decisions_apply_to():
        # A day already loaded is flying the rules it was loaded with. Saying
        # which is on screen is the difference between a control and a lie.
        return "다음 재생" if scenario_session.engine is not None else "지금부터"

    app.include_router(create_decision_router(decision_store, on_change=decisions_apply_to))

    # The day the operator asks for rather than one somebody else wrote: the
    # multi-flight setup becomes a schedule here and is loaded straight into the
    # session above, so pressing 생성 요청 ends with the day on the map. It runs
    # on its own thread and reports how far along it is, because building a day
    # takes longer than a request may wait.
    from communication.web.domains.uam.plan_generation_routes import create_plan_generation_router
    from solutions.aam.integrated_operations.mission.plan_generation import PlanGenerator, PreparationStale

    def apply_generated_plan(text, summary, *, on_progress=None, request=None, verify_review=None):
        name = f"생성된 비행계획, {summary.get('flights', 0)}편"
        return scenario_session.load(text.encode('utf-8'), name=name, on_progress=on_progress,
                                     daily_request=request, verify_review=verify_review)

    # The same load in its two halves, so a schedule under review can have its
    # day built while the operator reads it and put on the decks when asked.
    def prepare_generated_plan(text, summary, *, on_progress=None, request=None, verify_review=None):
        name = f"생성된 비행계획, {summary.get('flights', 0)}편"
        return scenario_session.prepare(text.encode('utf-8'), name=name, on_progress=on_progress,
                                        daily_request=request, verify_review=verify_review)

    def publish_prepared_plan(prepared, *, verify_review=None):
        # A day flies the decision rules it was built with; rules saved since
        # then mean it has to be built again, exactly as a fresh load would.
        if prepared.policy != scenario_session.policy_now():
            raise PreparationStale("운항 판단 기준이 바뀌었습니다")
        return scenario_session.publish(prepared, verify_review=verify_review)

    plan_generator = PlanGenerator(vertiports=vertiports.list, network=scenario_routes.network,
                                   profile=operating_profile.read, apply=apply_generated_plan,
                                   prepare=prepare_generated_plan, publish=publish_prepared_plan,
                                   survey_factory=planning_survey,
                                   basis=lambda: (vertiport_records.version, route_records.version,
                                                  operating_profile.read(), decision_store.read().get("pilot", {})))
    app.state.plan_generator = plan_generator
    app.include_router(create_plan_generation_router(plan_generator))

    # Shared human rehearsal only. Live World snapshots remain authoritative;
    # this room owns presence/requests, never a second copy of vehicle state.
    from communication.web.domains.uam.operations_routes import create_operations_router
    from server.web_dashboard.domains.uam.operations.operations_rehearsal import OperationsRehearsal
    app.state.operations_rehearsal = OperationsRehearsal(vertiports.list, audit=audit)
    app.include_router(create_operations_router(app.state.operations_rehearsal))

    # Downloads: the design work in this workspace as files, saved by whichever
    # computer asked for them. The exports read the same live sources the API
    # serves, so a download is never of a stale copy.
    from communication.web.domains.uam.export_routes import create_export_router
    from server.web_dashboard.exports import Exports
    routes_for_export = Routes()
    exports = Exports(vertiports=vertiports.list, routes=routes_for_export.network,
                      route_options=routes_for_export.options, vertiport_options=Vertiports.options,
                      airspace=(lambda: airspace.collection) if airspace else None,
                      flight_runs=flight_runs, scenario=scenario_session)
    app.include_router(create_export_router(exports))

    if _shared:
        def has_background_jobs():
            job = app.state.landing_assist.active_job
            return (plan_generator.running or (job is not None and job.state == "running")
                    or any(running() for running in background_jobs))
        app.state.has_background_jobs = has_background_jobs
        return app

    from types import SimpleNamespace
    from communication.web.simulation_workspace import SimulationWorkspaceRouting, set_dashboard_profile
    from data.simulation.workspace_seed import simulation_workspace
    from server.web_dashboard.simulation_workspaces import SimulationWorkspaces

    # Only the host owns map clients, acquisition and large, read-only packages.
    shared = SimpleNamespace(
        budgets=budgets, records=records, statuses=statuses, feeds=set(statuses) | {"celestrak_saved"},
        resume_source=resume_source,
        local_package=local_package, local_dem=local_dem, bare_earth_dem=bare_earth_dem,
        local_tiles=local_tiles, conditioned_tiles=conditioned_tiles, orthophoto=orthophoto,
        vworld=vworld, airspace=airspace, comm_engine_base=comm_engine_base, layout_templates=layout_templates,
        hangar=hangar, workspace_directory=workspace_directory)

    def build_simulation(key):
        directory = simulation_workspace(workspace_directory, key)
        config = dict(settings, workspace_directory=str(directory), saved_satellites="",
                      vworld_prefetch_radius_m=0, physical_uam_url="")
        simulation = create_app(config, sources=(), _shared=shared)
        simulation.state.unattended = lambda: workspaces.unattended(key)
        # Materialize lazy included routes in this construction worker.
        # Calling matches does not execute an endpoint or start the lifespan.
        for route in simulation.routes:
            route.matches({"type": "http", "path": "/api/health", "method": "GET", "root_path": ""})
        return simulation

    workspaces = SimulationWorkspaces(build_simulation, limit=settings["simulation_workspace_limit"],
                                     idle_seconds=settings["simulation_workspace_idle_seconds"])
    app.state.simulation_workspaces = workspaces
    app.add_middleware(SimulationWorkspaceRouting, pool=workspaces)
    app.add_middleware(DesignIdentity, owner=hangar.owner, private_worker=settings.get("private_design_volume", False))
    from communication.web.research_access import ResearchAccess
    from server.simulation_host.research_pin import ResearchPin
    research_path = Path(settings.get("research_pin_file") or os.environ.get("AERODT_RESEARCH_PIN_FILE")
                         or workspace_directory / "settings/research_pin.json")
    app.add_middleware(ResearchAccess, pin=ResearchPin(research_path),
                       required=bool(settings.get("private_design_volume") or research_path.is_file()))

    from server.simulation_host.release import CHANNEL, ServerNotice
    app.notice = ServerNotice()

    @app.websocket(CHANNEL)
    async def server_notice(socket: WebSocket):
        scheme = "https" if socket.url.scheme == "wss" else "http"
        if socket.headers.getlist("origin") != [f"{scheme}://{socket.headers['host']}"]:
            return await socket.close(code=1008)
        await app.notice.subscribe(socket)

    @app.get("/", include_in_schema=False)
    async def index(request: Request):
        # Style sheets carry a revision in their address, modules the mark of their
        # content (script_addresses.py). Reusing an old HTML document with fresh
        # modules produces a half-styled, unusable workspace.
        page = await asyncio.to_thread(
            lambda: script_addresses.page((ROOT / "platform/web/index.html").read_text(encoding="utf-8")))
        return set_dashboard_profile(request, HTMLResponse(page, headers={"Cache-Control": "no-store"}))

    app.state.resource_budgets = budgets
    return app
