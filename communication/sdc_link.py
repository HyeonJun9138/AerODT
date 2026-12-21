"""SDC operations link, wire version 1: the twin's end of the line to one execution target.

An execution target is whatever runs a satellite's operating functions outside this
process: an engineering model (EM) or a verification PC. It only computes. The twin tells
it the satellite's situation and it answers with commands. One TCP connection per target,
opened by the twin, UTF-8 JSON one object per line in both directions:

    twin   -> {"type":"hello","protocol":"sdc-ops-link","version":1,"satellite_id":"SAT-01"}
    target -> {"type":"hello","name":"EM-1","software":"...","functions":[...]}
    twin   -> {"type":"input","seq":7,"injected":false,"step":120, ...the satellite's view...}
    target -> {"type":"result","seq":7,"commands":[...],"status":{...}}
    twin   -> {"type":"ack","seq":7,"accepted":[0,1],"rejected":[{"index":2,"reason":"no_link"}]}
    target -> {"type":"status","cpu_load":0.4,"memory_mb":512,"temperature_c":41.0,"clock_unix_ms":...}

There is no authentication and no encryption: laboratory networks only. This file holds no
twin state and interprets no command; it carries lines and measures the line.
The full description handed to the other teams is
user_application/web/domains/satellite/sdc/kit/sdc_ops_link_v1.md.
"""
import asyncio
import json
import time
from collections import deque

PROTOCOL, VERSION = 'sdc-ops-link', 1
MAX_LINE_BYTES = 262144
ANSWER_TIMEOUT_S = 5.0
RETRY_S = 2.0
STATUS_KEYS = ('cpu_load', 'memory_mb', 'temperature_c', 'clock_unix_ms')


class OperationsLink:
    def __init__(self, satellite_id, kind, host, port, on_event=lambda text: None, clock=time.time):
        self.satellite_id, self.kind, self.host, self.port = satellite_id, kind, host, port
        self.on_event, self.clock = on_event, clock
        self.state, self.error = 'closed', None
        self.name, self.software, self.functions = None, None, []
        self.sequence = 0
        self.sent = self.received = self.missing = self.late = 0
        self.latencies_ms = deque(maxlen=500)
        self.pending = {}            # seq -> (sent at, injected)
        self.results = []            # arrived and not yet taken by the run
        self.status, self.status_at = {}, None
        self.clock_offset_ms = None
        self.last_input = self.last_result = self.last_injected = None
        self.writer = self.task = None

    # ---- lifecycle
    def open(self):
        if self.task is None:
            self.state = 'connecting'
            self.task = asyncio.create_task(self._run())

    async def close(self):
        task, self.task = self.task, None
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._drop()
        self.state = 'closed'

    def _drop(self):
        writer, self.writer = self.writer, None
        if writer:
            writer.close()

    async def _run(self):
        """Connect, speak, and on any failure wait and connect again until closed."""
        while True:
            try:
                reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(self.host, self.port, limit=MAX_LINE_BYTES), 3.0)
                self.writer, self.state, self.error = writer, 'connected', None
                self.on_event(f'{self.satellite_id} 실행 대상 연결됨 {self.host}:{self.port}')
                self._write({'type': 'hello', 'protocol': PROTOCOL, 'version': VERSION, 'satellite_id': self.satellite_id})
                while True:
                    line = await reader.readline()
                    if not line:
                        raise ConnectionError('closed by target')
                    self._read(line)
            except asyncio.CancelledError:
                raise
            except (OSError, asyncio.TimeoutError, ConnectionError, ValueError) as error:
                was = self.state
                self._drop()
                self.state, self.error = 'error', f'{type(error).__name__}: {error}'[:160]
                if was == 'connected':
                    self.on_event(f'{self.satellite_id} 실행 대상 연결 끊김')
            await asyncio.sleep(RETRY_S)
            self.state = 'connecting'

    # ---- the line
    def _write(self, message):
        if self.writer is None:
            return False
        self.writer.write(json.dumps(message, ensure_ascii=False, separators=(',', ':')).encode() + b'\n')
        return True

    def _read(self, line):
        message = json.loads(line)
        if not isinstance(message, dict):
            raise ValueError('not an object')
        kind = message.get('type')
        if kind == 'hello':
            self.name = str(message.get('name', ''))[:64] or None
            self.software = str(message.get('software', ''))[:64] or None
            self.functions = [str(name)[:40] for name in message.get('functions', [])][:16] \
                if isinstance(message.get('functions'), list) else []
        elif kind == 'status':
            self._status(message, self.clock())
        elif kind == 'result':
            self._result(message)
        # Anything else is ignored: a newer target may say more than this version knows.

    def _status(self, message, now):
        self.status = {key: message[key] for key in STATUS_KEYS
                       if isinstance(message.get(key), (int, float)) and not isinstance(message.get(key), bool)}
        self.status_at = now
        if 'clock_unix_ms' in self.status:
            self.clock_offset_ms = round(self.status['clock_unix_ms'] - now * 1000.0, 1)

    def _result(self, message):
        now, sequence = self.clock(), message.get('seq')
        commands = message.get('commands')
        if not isinstance(commands, list):
            raise ValueError('result without commands')
        if isinstance(message.get('status'), dict):
            self._status(message['status'], now)
        asked = self.pending.pop(sequence, None)
        record = {'seq': sequence, 'commands': commands[:64], 'at_unix_ms': int(now * 1000)}
        if asked is None:
            self.late += 1      # answered after it was given up on, or never asked
            return
        sent_at, injected = asked
        record['latency_ms'] = round((now - sent_at) * 1000.0, 1)
        if injected:
            self.last_injected = record   # shown to the person who injected it; never run
            return
        self.received += 1
        self.latencies_ms.append(record['latency_ms'])
        self.last_result = record
        self.results.append(record)

    def send_input(self, view, injected=False):
        """Send one satellite's view. Answers the message number, or None when not connected."""
        now = self.clock()
        for sequence, (sent_at, was_injected) in list(self.pending.items()):
            if now - sent_at > ANSWER_TIMEOUT_S:
                del self.pending[sequence]
                if not was_injected:
                    self.missing += 1
        if self.state != 'connected':
            return None
        self.sequence += 1
        body = {key: value for key, value in view.items() if key != 'seq'}
        message = {'type': 'input', 'seq': self.sequence, 'injected': bool(injected), 'step': view.get('seq'), **body}
        if not self._write(message):
            return None
        self.pending[self.sequence] = (now, bool(injected))
        if not injected:
            self.sent += 1
        self.last_input = {'seq': self.sequence, 'injected': bool(injected), 'at_unix_ms': int(now * 1000), 'message': message}
        return self.sequence

    def take_results(self):
        """Results that arrived since last asked, oldest first."""
        results, self.results = self.results, []
        return results

    def acknowledge(self, sequence, outcome):
        self._write({'type': 'ack', 'seq': sequence, 'accepted': outcome['accepted'], 'rejected': outcome['rejected']})

    def describe(self):
        latencies = sorted(self.latencies_ms)
        return {'satellite_id': self.satellite_id, 'kind': self.kind, 'host': self.host, 'port': self.port,
                'state': self.state, 'error': self.error, 'name': self.name, 'software': self.software,
                'functions': self.functions, 'sent': self.sent, 'received': self.received, 'missing': self.missing,
                'late': self.late, 'waiting': len(self.pending),
                'latency_ms': {'last': latencies and self.latencies_ms[-1] or None,
                               'p95': latencies[min(len(latencies) - 1, int(0.95 * len(latencies)))] if latencies else None},
                'clock_offset_ms': self.clock_offset_ms, 'status': dict(self.status),
                'status_age_s': None if self.status_at is None else round(self.clock() - self.status_at, 1),
                'last_input': self.last_input, 'last_result': self.last_result, 'last_injected': self.last_injected}
