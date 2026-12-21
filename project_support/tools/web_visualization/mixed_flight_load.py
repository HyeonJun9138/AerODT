"""Drive independent AeroDT web sessions against a local test dashboard.

Uses real Native/SimpleFlight, DroneSim, VDT and SDC endpoints. Creates
private recordings. Run only on an empty server with enough free slots.
"""

import argparse
import asyncio
import csv
import io
import json
import math
from pathlib import Path
import time

import httpx
import psutil
from websockets.asyncio.client import connect

CLOCK = time.perf_counter
BASE = '/api/simulation/scenario'
PROFILES = ('multi',) * 4 + ('manual',) * 2 + ('drone',) * 4 + ('vdt',) * 4 + ('sdc',) * 2


def distribution(values):
    if not values:
        return {}
    v = sorted(values)
    return {
        p: round(v[math.ceil(len(v) * q) - 1], 2)
        for p, q in (('median', 0.5), ('p95', 0.95), ('p99', 0.99), ('max', 1))
    }


def scenario(count, index):
    path = Path('data/simulation/examples/seoul_uam/examples/fpl_all.csv')
    with path.open(encoding='utf-8-sig') as src:
        rows = csv.DictReader(src)
        body = io.StringIO()
        out = csv.DictWriter(body, fieldnames=rows.fieldnames)
        out.writeheader()
        for n, row in enumerate(rows):
            if n >= count:
                break
            row['aircraft_id'] = f"W{index:02d}" + row['aircraft_id']
            out.writerow(row)
    return body.getvalue().encode()


class User:
    def __init__(self, index, mode, options):
        self.i, self.mode, self.options = index, mode, options
        self.base = 'http://127.0.0.1:' + str(options.port)
        self.client = httpx.AsyncClient(base_url=self.base, timeout=90, trust_env=False)
        self.events, self.latency, self.phases, self.errors = [], [], set(), []
        self.ident, self.last, self.ack = None, None, []
        self.socket = None

    async def call(self, path, value=None, *, content=None):
        if value is None and content is None:
            reply = await self.client.get(path)
        elif content:
            reply = await self.client.post(path, content=content, headers={'content-type': 'text/csv'})
        else:
            reply = await self.client.post(path, json=value)
        if not reply.is_success:
            raise RuntimeError(f'{path}: {reply.status_code} {reply.text[:140]}')
        return reply.json()

    async def join(self):
        began = CLOCK()
        (await self.client.get('/')).raise_for_status()
        self.client.headers.update({'X-AeroDT-Workspace': 't0', 'X-AeroDT-Console': 'same-console'})
        check = await self.client.get('/api/health')
        if check.headers.get('X-AeroDT-Workspace') != 't0':
            raise RuntimeError(f'No private workspace ({check.status_code})')
        self.open_ms = round((CLOCK() - began) * 1000)

    async def ws(self, path):
        uri = self.base.replace('http:', 'ws:') + path + ('&' if '?' in path else '?') + 'adt_workspace=t0'
        self.socket = await connect(
            uri,
            origin=self.base,
            max_size=16 * 1024 * 1024,
            additional_headers={'Cookie': 'aerodt_profile=' + self.client.cookies['aerodt_profile']},
            open_timeout=60,
            ping_timeout=60,
            close_timeout=4,
            proxy=None,
        )

    async def send(self, **message):
        await self.socket.send(json.dumps(message))

    async def receive(self):
        data = json.loads(await self.socket.recv())
        if data.get('type') in ('error', 'notice'):
            raise ValueError(data.get('message'))
        return data

    async def prepare(self):
        began = CLOCK()
        if self.mode == 'multi':
            obj = await self.call(BASE, content=scenario(self.options.flights, self.i))
            self.ident = obj['scenario_id']
            await self.call(BASE + '/control', {'action': 'open_control'})
            await self.ws('/ws/live?scope=uam')
        elif self.mode == 'manual':
            plan = await self.call(
                '/api/simulation/plans',
                dict(
                    from_vertiport='VP001',
                    to_vertiport='VP015' if self.i % 2 else 'VP013',
                    passengers=2,
                    control_mode='manual',
                ),
            )
            ports = (await self.call('/api/simulation/vertiports'))['vertiports']
            p = next(port for port in ports if port['id'] == 'VP001')
            ring = [
                [
                    p['longitude'] + x / 111195 / math.cos(math.radians(p['latitude'])),
                    p['latitude'] + y / 111195,
                ]
                for x, y in p['layout']['platform']['corners_m']
            ]
            await self.ws('/api/simulation/manual')
            await self.send(
                plan_id=plan['plan_id'],
                altitude_m=80,
                contact_decks=[dict(id='VP001', height_m=80, outline=ring)],
            )
        elif self.mode == 'sdc':
            await self.call('/api/sdc/run/step', dict(value=self.i + 1))
        else:
            vdt = self.mode == 'vdt'
            model = ('kp2a_v04' if self.i % 2 else 'kp2c_v21') if vdt else 'camera'
            await self.ws('/api/v1/uam/vehicle-twin/vdt/flight' if vdt else '/api/v1/drone/flight')
            await self.send(
                type='start',
                model=model,
                scenario='free',
                **({'setup': {'version': 1, 'model': model}} if vdt else {}),
            )
        if self.mode in ('manual', 'drone', 'vdt'):
            ready = await asyncio.wait_for(self.receive(), 75)
            if ready.get('type') != 'ready':
                raise RuntimeError('not ready')
            self.ident = ready.get('run_id')
        self.ready_ms = round((CLOCK() - began) * 1000)

    async def begin(self):
        if self.mode == 'multi':
            await self.call(BASE + '/control', {'action': 'play', 'speed': self.options.speed})
        elif self.mode == 'manual':
            await self.send(type='resume')
            while (await self.receive())['type'] != 'resumed':
                pass
        elif self.mode == 'sdc':
            await self.call('/api/sdc/run/start', {})
        elif self.mode in ('drone', 'vdt'):
            await self.send(type='action', action='takeoff')

    def record(self, stamp, state, frame=None):
        now = CLOCK()
        self.phases.add(str(state.get('phase', state.get('flight_phase', '-'))))
        if self.last is not None and stamp is not None and stamp < self.last - 1e-5:
            self.errors.append('backwards clock')
        self.last = stamp
        self.events.append((now, stamp, frame))

    async def read(self):
        seq = 0
        deadline = CLOCK()
        while True:
            if self.mode == 'manual':
                start = CLOCK()
                seq += 1
                await self.send(sequence=seq, throttle=0.36, roll=0, pitch=0, flight_mode='multirotor')
                packet = await self.receive()
                if packet.get('type') != 'state':
                    raise ValueError(str(packet)[:150])
                self.ack.append((CLOCK(), 1000 * (CLOCK() - start)))
                self.record(packet['sample']['time_s'], packet['sample'], seq)
                deadline = max(deadline + 0.05, CLOCK())
                await asyncio.sleep(max(0, deadline - CLOCK()))
            elif self.mode in ('vdt', 'drone'):
                packet = await self.receive()
                state = packet['state']
                self.record(state['time_s'], state, packet['frame'])
            elif self.mode == 'multi':
                packet = await self.receive()
                fleet = [x['entity_id'] for x in packet['entities'] if x['source'] == 'scenario']
                if not fleet:
                    continue
                if not all(key.startswith(f'scenario:W{self.i:02d}') for key in fleet):
                    raise ValueError('mixed aircraft')
                self.record(packet['state_time'], packet)
            else:
                start = CLOCK()
                data = (await self.call('/api/sdc'))['run']
                self.latency.append((CLOCK(), 1000 * (CLOCK() - start)))
                self.record(data['sequence'], data)
                await asyncio.sleep(max(0.01, 0.25 - (CLOCK() - start)))

    async def poll(self):
        while True:
            start = CLOCK()
            if self.mode == 'multi':
                result = await self.call(BASE + '/status')
                if not self.latency:
                    print('day', self.i, result.get('state'), result.get('epoch_time'), flush=True)
                if result.get('scenario_id') != self.ident:
                    raise ValueError('scenario switched')
            else:
                await self.call('/api/health')
            self.latency.append((CLOCK(), 1000 * (CLOCK() - start)))
            await asyncio.sleep(max(0.01, (0.25 if self.mode == 'multi' else 1) - (CLOCK() - start)))

    async def finish(self):
        if self.socket:
            await self.socket.close()
        if self.mode == 'multi' and self.ident:
            await self.call(BASE + '/control', {'action': 'close_control'})
            rows = (await self.call('/api/simulation/analysis/records'))['records']
            if {r['scenario_id'] for r in rows} != {self.ident}:
                raise ValueError('missing or foreign record')
        if self.mode == 'sdc' and hasattr(self, 'ready_ms'):
            await self.call('/api/sdc/run/pause', {})

    def result(self, start, stop):
        events = [(t, v, n) for t, v, n in self.events if start <= t <= stop]
        gaps = [1000 * (b[0] - a[0]) for a, b in zip(events, events[1:])]
        frames = [n for t, v, n in events if n is not None]
        clock = [v for t, v, n in events if v is not None]
        elapsed = events[-1][0] - events[0][0] if len(events) > 1 else 0
        if not elapsed or not clock or clock[-1] == clock[0]:
            self.errors.append('no simulation progress')
        return dict(
            user=self.i,
            kind=self.mode,
            open_ms=self.open_ms,
            ready_ms=self.ready_ms,
            hz=round(len(events) / (stop - start), 2),
            gap_ms=distribution(gaps),
            over100=sum(g > 100 for g in gaps),
            over200=sum(g > 200 for g in gaps),
            step_rate=round((clock[-1] - clock[0]) / elapsed, 3) if elapsed and clock else 0,
            skips=sum(max(b - a - 1, 0) for a, b in zip(frames, frames[1:])),
            http_ms=distribution([n for t, n in self.latency if start <= t <= stop]),
            ack_ms=distribution([n for t, n in self.ack if start <= t <= stop]),
            phases=sorted(self.phases),
            errors=self.errors[:4],
            stalls=[
                (round(a[0] - start, 2), round(1000 * (b[0] - a[0]), 1))
                for a, b in zip(events, events[1:])
                if (b[0] - a[0]) > (0.16 if self.mode == 'multi' else 0.1) and self.mode != 'sdc'
            ][:35],
        )


async def check_controls(users, readers):
    """Change one console at a time after sampling so this cannot inflate measured gaps."""
    remaining = list(users)
    checks = []

    async def advancing(action, others):
        before = {c: c.last for c in others}
        until = CLOCK() + 5
        while pending := [c.i for c in others if c.last is None or c.last <= before[c]]:
            if CLOCK() >= until:
                raise RuntimeError(action, 'other clocks stalled', pending)
            await asyncio.sleep(0.05)
        checks.append(dict(action=action, other_clocks_advanced=len(others)))
        print(action, len(others), 'other clocks advanced', flush=True)

    day = next(c for c in users if c.mode == 'multi')
    await day.call(BASE + '/control', {'action': 'pause'})
    first = await day.call(BASE + '/status')
    await advancing('pause multi', [c for c in users if c != day])
    second = await day.call(BASE + '/status')
    if second['state'] != 'paused' or second['epoch_time'] != first['epoch_time']:
        raise RuntimeError('selected clock did not pause')
    await day.begin()

    for mode in ('drone', 'vdt', 'manual'):
        closing = next(c for c in remaining if c.mode == mode)
        remaining.remove(closing)
        readers[closing].cancel()
        await asyncio.gather(readers[closing], return_exceptions=True)
        await closing.socket.close()
        await advancing('disconnect ' + mode, remaining)
    satellite = next(c for c in remaining if c.mode == 'sdc')
    remaining.remove(satellite)
    await satellite.call('/api/sdc/run/pause', {})
    first = (await satellite.call('/api/sdc'))['run']
    await advancing('pause sdc', remaining)
    second = (await satellite.call('/api/sdc'))['run']
    if second['sequence'] != first['sequence']:
        raise RuntimeError('selected satellite clock did not pause')
    return checks


async def main(opts):
    users = [User(i, mode, opts) for i, mode in enumerate(PROFILES) if not (opts.reserve_vdt and i == 13)]

    async def all_users(method):
        replies = await asyncio.gather(*(getattr(c, method)() for c in users), return_exceptions=True)
        errors = [(i, repr(r)[:175]) for i, r in enumerate(replies) if isinstance(r, BaseException)]
        if errors:
            raise RuntimeError(method, errors)

    async def watch(c, method):
        try:
            await getattr(c, method)()
        except Exception as e:
            c.errors.append(repr(e)[:140])
            print('error', c.i, c.mode, c.errors[-1], flush=True)

    jobs = []
    server = psutil.Process(opts.pid)
    if not any(
        link.status == psutil.CONN_LISTEN and link.laddr.port == opts.port
        for link in server.net_connections(kind='tcp')
    ):
        raise RuntimeError('Supply the PID of the listening dashboard server')

    def memory():
        return round(server.memory_info().rss / 2**20)

    initial = memory()
    opts.output.parent.mkdir(parents=True, exist_ok=True)
    try:
        await all_users('join')
        print('join', distribution([c.open_ms for c in users]), memory(), flush=True)
        await all_users('prepare')
        ids = [c.ident for c in users if c.ident]
        if len(ids) != sum(c.mode != 'sdc' for c in users) or len(set(ids)) != len(ids):
            raise ValueError('duplicate run')
        print(
            'ready', distribution([c.ready_ms for c in users]), 'distinct', len(ids), memory(), flush=True
        )
        await all_users('begin')
        readers = {c: asyncio.create_task(watch(c, 'read')) for c in users}
        jobs.extend(readers.values())
        for c in users:
            if c.mode != 'sdc':
                jobs.append(asyncio.create_task(watch(c, 'poll')))
        await asyncio.sleep(opts.warm)
        start = CLOCK()
        server.cpu_percent()
        timer = []
        usage = []
        while CLOCK() - start < opts.seconds:
            before = CLOCK()
            await asyncio.sleep(0.1)
            timer.append((CLOCK() - before - 0.1) * 1000)
            if len(timer) % 10 == 0:
                usage.append([server.cpu_percent(), memory()])
        stop = CLOCK()
        results = [c.result(start, stop) for c in users]
        report = dict(
            seconds=stop - start,
            flights=opts.flights,
            speed=opts.speed,
            users=results,
            server_cpu=distribution([u[0] for u in usage]),
            rss_mb=distribution([u[1] for u in usage]),
            initial_rss_mb=initial,
            client_lag_ms=distribution(timer),
        )
        opts.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(
            'server', report['server_cpu'], report['rss_mb'], 'client', report['client_lag_ms'], flush=True
        )
        for r in results:
            print(
                r['user'],
                r['kind'],
                r['hz'],
                r['step_rate'],
                r['gap_ms'],
                'http',
                r['http_ms'].get('p95'),
                'ack',
                r['ack_ms'].get('p95'),
                'skip',
                r['skips'],
                'phases',
                r['phases'],
                r['errors'],
                flush=True,
            )
        if any(c.errors for c in users):
            raise RuntimeError('errors detected')
        report['isolation'] = await check_controls(users, readers)
        if any(c.errors for c in users):
            raise RuntimeError('errors during independent controls')
        opts.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    finally:
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
        try:
            await all_users('finish')
        finally:
            await asyncio.gather(*(c.client.aclose() for c in users))
    print('PASS', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument(
        '--reserve-vdt', action='store_true', help='Leave one slot free for an interactive VDT browser'
    )
    parser.add_argument('--port', type=int, default=18916)
    parser.add_argument('--pid', type=int, required=True)
    parser.add_argument('--seconds', type=int, default=35)
    parser.add_argument('--warm', type=float, default=5)
    parser.add_argument('--flights', type=int, default=12)
    parser.add_argument('--speed', type=int, default=1)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.seconds < 5 or args.warm < 0 or args.flights < 1:
        parser.error('Use at least 5 seconds, one flight, and a nonnegative warmup')
    asyncio.run(main(args))
