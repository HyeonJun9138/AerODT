"""Serve a paused, read-only, isolated copy of the preserved arrival replay."""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from project_support.tools.replay_arrival_authority import (
    _read_inputs, advance_audited, make_engine, reconstruct_snapshot)


def build_isolated_app(snapshot_path: Path, *, until_s: float, workers: int = 4):
    from fastapi.responses import JSONResponse, Response
    from user_application.apps.web_dashboard.application import create_app
    from user_application.uam_mission.scenario_session import PAUSED

    snapshot_path = snapshot_path.resolve(strict=True)
    snapshot, files, policy, _, _ = _read_inputs(snapshot_path)
    schedule = reconstruct_snapshot(snapshot, files['vertiports']['vertiports'])
    workspace = snapshot_path.parent / 'isolated_web'
    for name, target in (
        ('vertiports.json', 'simulation/vertiports.json'),
        ('routes.json', 'simulation/routes.json'),
        ('operating_profile.json', 'simulation/operating_profile.json'),
        ('decisions.json', 'settings/decisions.json'),
    ):
        destination = workspace / target
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(snapshot_path.parent / name, destination)
    # This isolated workspace has no ion credentials. Flat ground avoids an
    # unrelated terrain-auth splash screen without changing simulation heights.
    sources_path = workspace / 'settings/sources.json'
    sources_path.write_text(json.dumps({'sources': {
        'terrain': {'enabled': False}, 'buildings': {'enabled': False}}}), encoding='utf-8')
    engine = make_engine(schedule, files, policy, workers=workers)
    try:
        advance_audited(engine, until_s)
        app = create_app({
            'workspace_directory': str(workspace),
            'cache_directory': str(workspace / 'cache'),
            'celestrak_enabled': False, 'opensky_enabled': False,
            'buildings_enabled': False, 'terrain_enabled': False,
            'vworld_enabled': False, 'airspace_enabled': False,
        }, sources=[])
        session = app.state.scenario_session
        session.engine, session.schedule = engine, schedule
        session.scenario_id = snapshot['scenario_id'] + '-isolated'
        session.name, session.state, session.control_open = (
            '도착 최종 허가 격리 검증', PAUSED, True)

        @app.middleware('http')
        async def read_only(request, call_next):
            if request.method not in ('GET', 'HEAD', 'OPTIONS'):
                if (request.method == 'POST' and request.url.path == '/api/simulation/scenario/control'
                        and (await request.json()).get('action') == 'open_control'):
                    # The page's open action is idempotent in this pre-opened
                    # replay. Return its status without advancing the day.
                    return JSONResponse(session.status(), headers={'Cache-Control': 'no-store'})
                return JSONResponse({'error': 'read_only_replay'}, status_code=405)
            if request.method == 'GET' and request.url.path == '/static/app.js':
                # Only the isolated verification tab lacks ion credentials.
                # Keep production assets untouched; boot this copy on an ellipsoid.
                source = (ROOT / 'user_application/web/app.js').read_text(encoding='utf-8')
                original = "new LiveGlobe(globalThis.Cesium,'globe',{reducedMotion,"
                domain_ready = 'await uamEntry.ready;'
                if source.count(original) != 1 or source.count(domain_ready) != 1:
                    return JSONResponse({'error': 'isolated_asset_mismatch'}, status_code=500)
                source = source.replace(original,
                    "new LiveGlobe(globalThis.Cesium,'globe',{terrainEnabled:false,reducedMotion,", 1)
                source = source.replace(domain_ready, domain_ready + ' await scenarioControl.open();', 1)
                return Response(source,
                    media_type='text/javascript', headers={'Cache-Control': 'no-store'})
            return await call_next(request)

        return app
    except BaseException:
        engine.close()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--snapshot', required=True, type=Path)
    parser.add_argument('--until-s', type=float, default=23400)
    parser.add_argument('--workers', type=int, default=4)
    parser.add_argument('--port', type=int, default=8878)
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error('Invalid port')
    import uvicorn
    app = build_isolated_app(args.snapshot, until_s=args.until_s, workers=args.workers)
    uvicorn.run(app, host='127.0.0.1', port=args.port, access_log=False)


if __name__ == '__main__':
    main()
