"""Read-only HTTP/WebSocket concurrency check for an already running dashboard."""
import argparse
import asyncio
import hashlib
import json
import statistics
import time
from pathlib import Path

import httpx
from websockets.asyncio.client import connect


MODEL = '/visual-assets/aircraft/civilian/kp2a/flight_kp2a_batched_model.glb'


async def probe(base, clients):
    async def stream():
        started = time.perf_counter()
        async with connect(base.replace('http', 'ws', 1) + '/ws/live', origin=base,
                           max_size=16 * 1024 * 1024, open_timeout=15) as socket:
            frames = [json.loads(await asyncio.wait_for(socket.recv(), 15)) for _ in range(4)]
        assert all(frame['schema_version'] == 1 for frame in frames)
        return {'frames': len(frames), 'wall_s': time.perf_counter() - started}

    async with httpx.AsyncClient(base_url=base, timeout=30, trust_env=False) as client:
        warm = await client.get(MODEL)
        warm.raise_for_status()
        digest = hashlib.sha256(warm.content).hexdigest()

        async def requests():
            durations = []
            for path in ('/api/health', '/api/live/snapshot', '/static/app.js', MODEL):
                started = time.perf_counter()
                response = await client.get(path)
                response.raise_for_status()
                durations.append((time.perf_counter() - started) * 1000)
                if path == MODEL:
                    assert hashlib.sha256(response.content).hexdigest() == digest
            return durations

        started = time.perf_counter()
        streams, responses = await asyncio.gather(
            asyncio.gather(*(stream() for _ in range(clients))),
            asyncio.gather(*(requests() for _ in range(clients))))
        durations = sorted(value for group in responses for value in group)
        return {'base_url': base, 'clients': clients, 'websocket_frames': sum(s['frames'] for s in streams),
                'http_successes': len(durations), 'http_errors': 0, 'model_sha256': digest,
                'http_median_ms': statistics.median(durations),
                'http_p95_ms': durations[min(len(durations) - 1, int(len(durations) * .95))],
                'wall_s': time.perf_counter() - started,
                'scope': 'Read-only idle server; not a long-running flight or external-network capacity test'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', required=True)
    parser.add_argument('--clients', type=int, default=12)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.clients <= 32:
        parser.error('clients must be between 1 and 32')
    result = asyncio.run(probe(args.url.rstrip('/'), args.clients))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x', encoding='utf-8') as target:
        json.dump(result, target, ensure_ascii=False, indent=2)
    print(json.dumps(result, ensure_ascii=True))
