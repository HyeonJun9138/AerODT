"""One SDC verification run: its clock, its current state and the order things happen in.

The run is the only owner of its state. Models are asked and operating functions are
asked; neither holds a copy. What leaves is a snapshot (plain values) for display and
recording, and one satellite's view for its operating functions.

Order of one step, fixed so that the same configuration always gives the same run:

    clock advance
    -> faults that have run out are cleared
    -> satellite model: every satellite's position and power, from the last step's load
    -> communication model: every link, with faults applied
    -> observation model: scenes taken during the step are stored where they were taken
    -> mission execution: analyses and transfers under way move on by one step, urgent data
       first on a link several transfers want
    -> operating functions: each living satellite is shown its view and its commands are
       carried out; a satellite run outside this process has the commands that arrived
       for it applied instead, and its view is handed back to be sent
    -> the load each satellite draws in the next step, and the samples verification uses

A satellite run outside (an engineering model or a verification PC) only computes: it is
told the situation and answers with commands. The twin still moves the satellite, its
links, its storage and its data.
"""
import hashlib
import heapq
import json
from collections import Counter, deque
from datetime import datetime, timezone

from engine.contracts.sdc import COMMANDS, FUNCTIONS, SOURCE_SIMULATION, SOURCES
from solutions.satellite.mission_simulation import verification
from solutions.satellite.mission_simulation.configuration import epoch_unix_s, validate
from solutions.satellite.mission_simulation.orbit import members_of, ring_points
from solutions.satellite.mission_simulation.standin_functions import StandInOperatingFunctions
from solutions.satellite.mission_simulation.standin_models import build_models

FAULT_KINDS = ('node', 'link', 'station')
LOW_BATTERY = 0.1
EVENT_LIMIT = 5000
# A datum's priority, in the order a shared link serves them.
PRIORITIES = ('urgent', 'normal')
RANK = {priority: index for index, priority in enumerate(PRIORITIES)}
# An alert an analysis raises (an `alert` in its verdict): place, time and kind of the event, a thumbnail.
ALERT_MB = 0.05


class SdcRun:
    def __init__(self, config, run_id, functions=None, routes=False):
        self.config, self.run_id = validate(config), run_id
        scenario, shell = self.config['scenario'], self.config['constellation']
        self.epoch = epoch_unix_s(self.config)
        self.members = members_of(shell)
        # A satellite placed one by one may carry a name of its own (위성 A); one of a Walker pattern is its id.
        self.names = {item['id']: item['name'] for item in shell['orbits']} if shell['layout'] == 'orbits' else {}
        self.order = [identifier for identifier, _p, _s, _o in self.members]
        self.place = {identifier: (plane, slot) for identifier, plane, slot, _o in self.members}
        self.models = build_models(self.config, self.members, self.epoch)
        self.functions = functions or StandInOperatingFunctions()
        self.stations = {station['id'] for station in self.config['stations']}
        self.step_s, self.duration_s = float(scenario['step_s']), float(scenario['duration_s'])
        self.time_s, self.sequence = 0.0, 0
        power = self.config['parameters']['power']
        self.soc = {identifier: power['initial_soc'] for identifier in self.order}
        self.load = {identifier: self.models['mission_execution'].load_w(False, False) for identifier in self.order}
        self.busy_share = {identifier: 0.0 for identifier in self.order}
        self.states, self.links, self.link_of = {}, [], {}
        self.data, self.data_seq = {}, 0
        self.holdings = {identifier: [] for identifier in self.order}
        self.analyses, self.transfers = {}, []
        self.faults, self.fault_seq = [], 0
        self.events, self.event_total = deque(maxlen=EVENT_LIMIT), 0
        self.recent = {identifier: [] for identifier in self.order}
        self.counts = Counter()
        self.samples = {'steps': 0, 'battery_min': power['initial_soc'], 'isl_up': 0, 'isl_total': 0, 'overflows': 0}
        self.low_battery = set()
        # What became of the commands applied for satellites run outside, in the last step.
        self.outcomes = {}
        # Routes cost a search each step, so views carry them only when the functions want them.
        self.route_views, self._routes = bool(routes), (None, {})
        self.carried_mb = {'isl': 0.0, 'ground': 0.0}
        self.peers = {identifier: set() for identifier in self.order}
        for a, b in self.models['communication'].pairs:
            self.peers[a].add(b)
            self.peers[b].add(a)
        self._observe(0.0)

    # ---- the clock and the step
    @property
    def finished(self):
        return self.time_s >= self.duration_s

    def utc(self, time_s=None):
        moment = datetime.fromtimestamp(self.epoch + (self.time_s if time_s is None else time_s), timezone.utc)
        return moment.isoformat(timespec='seconds').replace('+00:00', 'Z')

    def step(self, external=frozenset(), incoming=None):
        """Advance by one step. `external` are satellites whose functions run outside this
        process, `incoming` the commands that arrived for them as (commands, source) pairs.
        Answers each external satellite's view, to be sent to whatever runs it."""
        incoming = incoming or {}
        self.outcomes = {}
        self.time_s += self.step_s
        self.sequence += 1
        self._expire_faults()
        dead = self.dead()
        self._observe(self.step_s)
        alive = {identifier: state for identifier, state in self.states.items() if identifier not in dead}
        for scene in self.models['observation'].scenes(self.time_s, self.step_s, alive):
            self._capture(scene)
        self._advance_analyses(dead)
        self._advance_transfers()
        views = {}
        for identifier in self.order:
            if identifier in dead:
                continue
            if identifier in external:
                for commands, source in incoming.get(identifier, ()):
                    self.outcomes.setdefault(identifier, []).append(self.apply(identifier, commands, source))
                views[identifier] = self.view(identifier)
            else:
                self.apply(identifier, self.functions.decide(self.view(identifier)), SOURCE_SIMULATION)
            self.recent[identifier].clear()
        sending = {transfer['from'] for transfer in self.transfers if transfer.get('active')}
        mission = self.models['mission_execution']
        for identifier in self.order:
            computing = identifier in self.analyses and identifier not in dead
            self.load[identifier] = mission.load_w(computing, identifier in sending)
            self.busy_share[identifier] += 0.1 * ((1.0 if computing else 0.0) - self.busy_share[identifier])
        self._sample()
        return views

    def _observe(self, step_s):
        """Satellite and communication models at the current time."""
        satellite = self.models['satellite']
        for identifier in self.order:
            state = satellite.state(identifier, self.time_s, step_s, self.load[identifier], self.soc[identifier])
            self.soc[identifier] = state['battery_soc']
            self.states[identifier] = state
            low = state['battery_soc'] < LOW_BATTERY
            if low and identifier not in self.low_battery:
                self._event('power.low', satellite=identifier, battery_pct=round(100 * state['battery_soc'], 1))
            (self.low_battery.add if low else self.low_battery.discard)(identifier)
        dead = self.dead()
        cut = {fault['target'] for fault in self.faults if fault['kind'] == 'link'}
        down = {fault['target'] for fault in self.faults if fault['kind'] == 'station'}
        self.links = []
        for link in self.models['communication'].links(self.time_s, self.states):
            failed = link['a'] in dead or link['b'] in dead or link['b'] in down or link['id'] in cut \
                or (link['kind'] == 'isl' and (link['a'] in cut or link['b'] in cut))
            if failed:
                link = {**link, 'available': False, 'loss': 1.0, 'capacity_mbps': 0.0, 'fault': True}
            self.links.append(link)
        self.link_of = {(link['a'], link['b']): link for link in self.links}

    def _link(self, a, b):
        return self.link_of.get((a, b)) or self.link_of.get((b, a))

    def _sample(self):
        samples = self.samples
        samples['steps'] += 1
        samples['battery_min'] = min(samples['battery_min'], min(self.soc.values()))
        for link in self.links:
            if link['kind'] == 'isl' and not link.get('fault'):
                samples['isl_total'] += 1
                samples['isl_up'] += 1 if link['available'] else 0

    # ---- the record
    def _event(self, event_type, **detail):
        self.event_total += 1
        self.counts[event_type] += 1
        self.events.append({'seq': self.event_total, 'time_s': self.time_s, 'type': event_type, **detail})

    def _tell(self, satellite, event_type, **detail):
        """Something a satellite's functions should hear about in its next view."""
        if satellite in self.recent:
            self.recent[satellite].append({'type': event_type, 'time_s': self.time_s, **detail})

    # ---- faults
    def dead(self):
        return {fault['target'] for fault in self.faults if fault['kind'] == 'node'}

    def inject_fault(self, kind, target, duration_s):
        known = set(self.order) | self.stations | {link['id'] for link in self.links} \
            | {f'{a}|{b}' for a, b in self.models['communication'].pairs}
        if kind not in FAULT_KINDS or target not in known:
            raise ValueError('장애 대상이나 종류가 올바르지 않습니다.')
        if kind == 'node' and target not in self.order or kind == 'station' and target not in self.stations:
            raise ValueError('장애 종류와 대상이 맞지 않습니다.')
        if isinstance(duration_s, bool) or not isinstance(duration_s, (int, float)) or not 1 <= duration_s <= 86400:
            raise ValueError('장애 지속 시간: 1~86400초여야 합니다.')
        self.fault_seq += 1
        fault = {'id': f'F-{self.fault_seq:03d}', 'kind': kind, 'target': target, 'from_s': self.time_s,
                 'until_s': self.time_s + float(duration_s)}
        self.faults.append(fault)
        self._event('fault.injected', fault=fault['id'], kind=kind, target=target, duration_s=float(duration_s))
        return fault

    def clear_fault(self, fault_id):
        for fault in self.faults:
            if fault['id'] == fault_id:
                self.faults.remove(fault)
                self._event('fault.cleared', fault=fault_id, kind=fault['kind'], target=fault['target'])
                return True
        return False

    def _expire_faults(self):
        for fault in [fault for fault in self.faults if fault['until_s'] <= self.time_s]:
            self.clear_fault(fault['id'])

    def restart(self, satellite, recovered):
        """A restart of a failed satellite and how it ended, as the scenario gives it. One that
        recovers has its node faults cleared; one that does not stays down."""
        faults = [fault for fault in self.faults if fault['kind'] == 'node' and fault['target'] == satellite]
        if not faults:
            raise ValueError('재시작할 장애 위성이 아닙니다.')
        self._event('node.restart', satellite=satellite, recovered=bool(recovered))
        if recovered:
            for fault in faults:
                self.clear_fault(fault['id'])
        return bool(recovered)

    # ---- data, storage, analyses and transfers
    def used_mb(self, satellite):
        return sum(self.data[identifier]['size_mb'] for identifier in self.holdings[satellite])

    def _free_mb(self, satellite):
        return self.models['resource'].capacity(satellite)['storage_mb'] - self.used_mb(satellite)

    @staticmethod
    def _digest(datum):
        """sha256 of what a datum holds, taken when it is made and again when it reaches the ground."""
        content = {key: datum[key] for key in ('origin', 'target_id', 'created_s', 'size_mb', 'scene', 'source')}
        return hashlib.sha256(json.dumps(content, sort_keys=True, separators=(',', ':')).encode()).hexdigest()

    def _new_datum(self, origin, target_id, size_mb, scene, created_s, priority='normal', source=None):
        self.data_seq += 1
        identifier = f'D-{self.data_seq:05d}'
        datum = {'id': identifier, 'origin': origin, 'target_id': target_id, 'created_s': created_s,
                 'size_mb': size_mb, 'scene': scene, 'holders': [], 'analysed_s': None,
                 'analysed_by': None, 'keep': None, 'verdict': None, 'delivered_s': None, 'station': None, 'lost': False,
                 'priority': priority, 'source': source}
        datum['hash'] = self._digest(datum)
        self.data[identifier] = datum
        return datum

    def _capture(self, scene):
        satellite = scene['satellite_id']
        datum = self._new_datum(satellite, scene['target_id'], scene['size_mb'], scene['scene'], scene['time_s'])
        identifier = datum['id']
        self.counts['captured'] += 1
        if self._free_mb(satellite) < datum['size_mb']:
            datum['lost'] = True
            self.samples['overflows'] += 1
            self._event('storage.overflow', satellite=satellite, data=identifier, reason='capture')
            return
        self._hold(satellite, identifier)
        self._event('data.captured', satellite=satellite, data=identifier, target=scene['target_id'])

    def seed(self, holders, size_mb, target_id='SEEDED', priority='normal', delivered=False, origin=None):
        """Data already on board when a mission starts, as its situation describes them: analysed,
        kept and held by `holders`, the first of them holding the original unless `origin` names
        another. `delivered` is one that reached the ground earlier and is kept in orbit."""
        holders = list(holders)
        origin = holders[0] if origin is None and holders else origin
        if not holders or len(set(holders)) != len(holders) or any(h not in self.holdings for h in [*holders, origin]):
            raise ValueError('데이터를 둘 위성이 올바르지 않습니다.')
        if isinstance(size_mb, bool) or not isinstance(size_mb, (int, float)) or not 0 < size_mb <= 1e6:
            raise ValueError('데이터 크기: 0보다 큰 MB여야 합니다.')
        if priority not in PRIORITIES:
            raise ValueError('우선순위: urgent 또는 normal이어야 합니다.')
        if any(self._free_mb(holder) < size_mb for holder in holders):
            raise ValueError('저장 공간이 모자랍니다.')
        datum = self._new_datum(origin, target_id, float(size_mb), None, self.time_s, priority=priority)
        datum.update(analysed_s=self.time_s, analysed_by=origin, keep=True, delivered_s=self.time_s if delivered else None)
        for holder in holders:
            self._hold(holder, datum['id'])
        self._event('data.seeded', data=datum['id'], holders=holders, size_mb=datum['size_mb'], priority=priority,
                    delivered=bool(delivered))
        return datum['id']

    def _raise_alert(self, satellite, scene, priority):
        """An event found in a scene: a small datum of its own, held where the scene was analysed."""
        datum = self._new_datum(satellite, scene['target_id'], ALERT_MB, None, self.time_s, priority=priority,
                                source=scene['id'])
        datum.update(analysed_s=self.time_s, analysed_by=satellite, keep=True)
        if self._free_mb(satellite) < datum['size_mb']:
            datum['lost'] = True
            self.samples['overflows'] += 1
            self._event('storage.overflow', satellite=satellite, data=datum['id'], reason='alert')
            return
        self._hold(satellite, datum['id'])
        self._event('data.alert', satellite=satellite, data=datum['id'], source=scene['id'], priority=priority)

    def _hold(self, satellite, identifier):
        self.holdings[satellite].append(identifier)
        self.data[identifier]['holders'].append(satellite)

    def _release(self, satellite, identifier):
        datum = self.data[identifier]
        if identifier in self.holdings[satellite]:
            self.holdings[satellite].remove(identifier)
            datum['holders'].remove(satellite)
        if not datum['holders'] and datum['delivered_s'] is None and datum['keep'] is not False and not datum['lost']:
            datum['lost'] = True
            self._event('data.lost', satellite=satellite, data=identifier)

    def _finish_analysis(self, satellite, identifier, verdict, source):
        datum = self.data[identifier]
        datum.update(analysed_s=self.time_s, analysed_by=satellite, keep=bool(verdict['keep']),
                     verdict={'cloud_fraction': verdict.get('cloud_fraction'), 'objects': verdict.get('objects'), 'source': source})
        self.counts['analysed'] += 1
        self.counts['kept' if datum['keep'] else 'rejected'] += 1
        self._event('data.analysed', satellite=satellite, data=identifier, keep=datum['keep'], source=source)
        if verdict.get('alert') in PRIORITIES:
            self._raise_alert(satellite, datum, verdict['alert'])

    def _advance_analyses(self, dead):
        for satellite, job in list(self.analyses.items()):
            if satellite in dead or self.soc[satellite] < LOW_BATTERY:
                continue
            if job['data_id'] not in self.holdings[satellite]:
                del self.analyses[satellite]
                continue
            job['remaining_s'] -= self.step_s
            if job['remaining_s'] <= 0:
                del self.analyses[satellite]
                self._finish_analysis(satellite, job['data_id'], job['verdict'], SOURCE_SIMULATION)

    def _advance_transfers(self):
        mission, timeout = self.models['mission_execution'], self.config['parameters']['mission']['transfer_timeout_s']
        busy, kept = set(), []
        # Urgent data first; the sort is stable, so otherwise in the order asked.
        for transfer in sorted(self.transfers, key=lambda t: RANK[self.data[t['data_id']]['priority']]):
            transfer['active'] = False
            source, target, identifier = transfer['from'], transfer['to'], transfer['data_id']
            if identifier not in self.holdings[source]:
                continue  # released while under way
            link = self._link(source, target)
            pair = tuple(sorted((source, target)))
            if link is None or not link['available']:
                transfer['waited_s'] += self.step_s
                # A link cut by a fault does not come back as the orbit turns: the sender hears at
                # once, still holding what it sent, and may go round it.
                if transfer['waited_s'] > timeout or link is not None and link.get('fault'):
                    self._event('transfer.aborted', data=identifier, source=source, target=target, reason='link')
                    self._tell(source, 'transfer.aborted', data_id=identifier, to=target)
                    continue
                kept.append(transfer)
                continue
            if pair in busy:
                kept.append(transfer)  # one transfer at a time on a link
                continue
            busy.add(pair)
            transfer['active'], transfer['waited_s'] = True, 0.0
            carried = mission.transfer_megabytes(link, self.step_s)
            self.carried_mb[link['kind']] += min(carried, max(0.0, transfer['remaining_mb']))
            transfer['remaining_mb'] -= carried
            if transfer['remaining_mb'] > 0:
                kept.append(transfer)
                continue
            self._arrive(transfer)
        self.transfers = kept

    def _arrive(self, transfer):
        source, target, identifier = transfer['from'], transfer['to'], transfer['data_id']
        datum = self.data[identifier]
        if target in self.stations:
            if datum['delivered_s'] is None:
                datum['delivered_s'], datum['station'] = self.time_s, target
                self.counts['delivered'] += 1
                self._event('data.delivered', data=identifier, station=target, satellite=source,
                            latency_s=round(self.time_s - datum['created_s'], 1),
                            hash_match=self._digest(datum) == datum['hash'])
            else:
                self._event('data.duplicate', data=identifier, station=target, satellite=source)
            self._release(source, identifier)
            return
        if target in datum['holders']:
            if transfer['kind'] == 'move':
                self._release(source, identifier)
            return
        if self._free_mb(target) < datum['size_mb']:
            self.samples['overflows'] += 1
            self._event('storage.overflow', satellite=target, data=identifier, reason='transfer')
            self._tell(source, 'transfer.aborted', data_id=identifier, to=target)
            return
        self._hold(target, identifier)
        if transfer['kind'] == 'move':
            # Custody passes on: the receiver holds it before the sender lets go.
            self._release(source, identifier)
        self._event('data.replicated' if transfer['kind'] == 'copy' else 'data.forwarded',
                    data=identifier, source=source, target=target)

    # ---- commands
    def apply(self, satellite, commands, source):
        """Carry out one satellite's commands. Answers which were accepted and which were
        refused, with the reason; a refused command changes nothing."""
        accepted, rejected = [], []
        if source not in SOURCES or not isinstance(commands, (list, tuple)):
            return {'accepted': accepted, 'rejected': [{'index': None, 'reason': 'invalid_commands'}]}
        for index, command in enumerate(commands[:64]):
            reason = self._carry_out(satellite, command, source)
            if reason:
                rejected.append({'index': index, 'command': command.get('command') if isinstance(command, dict) else None,
                                 'reason': reason})
                self._event('command.rejected', satellite=satellite, source=source, reason=reason,
                            command=command.get('command') if isinstance(command, dict) else None)
            else:
                accepted.append(index)
                function = command.get('function')
                self.counts[f'function.{function if function in FUNCTIONS else "unattributed"}'] += 1
        return {'accepted': accepted, 'rejected': rejected}

    def _carry_out(self, satellite, command, source):
        if not isinstance(command, dict) or command.get('command') not in COMMANDS:
            return 'unknown_command'
        name = command['command']
        if any(key not in command for key in COMMANDS[name]):
            return 'missing_field'
        identifier = command['data_id']
        if identifier not in self.data or identifier not in self.holdings[satellite]:
            return 'not_held'
        datum = self.data[identifier]
        moving = any(t['from'] == satellite and t['data_id'] == identifier and t['kind'] == 'move' for t in self.transfers)
        if name == 'analyse':
            if datum['analysed_s'] is not None or any(job['data_id'] == identifier for job in self.analyses.values()):
                return 'already_analysed'
            if not isinstance(command['keep'], bool) or command.get('alert') not in (None, *PRIORITIES):
                return 'invalid_verdict'
            if source != SOURCE_SIMULATION:
                # The computing was done where the functions run; the verdict takes effect now.
                self._finish_analysis(satellite, identifier, command, source)
                return None
            if satellite in self.analyses:
                return 'busy'
            self.analyses[satellite] = {'data_id': identifier, 'verdict': command,
                                        'remaining_s': self.models['mission_execution'].analysis_seconds(satellite, datum['size_mb'])}
            return None
        if name == 'drop':
            self.transfers = [t for t in self.transfers if not (t['from'] == satellite and t['data_id'] == identifier)]
            if self.analyses.get(satellite, {}).get('data_id') == identifier:
                del self.analyses[satellite]
            self._release(satellite, identifier)
            return None
        target = command['to']
        if moving:
            return 'already_moving'
        if self.analyses.get(satellite, {}).get('data_id') == identifier:
            return 'analysing'
        if name == 'replicate' and (target not in self.holdings or target == satellite):
            return 'invalid_target'
        if name == 'send' and (target not in self.holdings and target not in self.stations or target == satellite):
            return 'invalid_target'
        if target in datum['holders'] and name == 'replicate':
            return 'already_there'
        link = self._link(satellite, target)
        if link is None or not link['available']:
            return 'no_link'
        if any(t['from'] == satellite and t['to'] == target and t['data_id'] == identifier for t in self.transfers):
            return 'already_under_way'
        self.transfers.append({'data_id': identifier, 'from': satellite, 'to': target, 'remaining_mb': datum['size_mb'],
                               'kind': 'copy' if name == 'replicate' else 'move', 'waited_s': 0.0, 'active': False,
                               'asked_s': self.time_s})
        return None

    # ---- what a satellite's operating functions are shown
    def _data_state(self, satellite, datum):
        if self.analyses.get(satellite, {}).get('data_id') == datum['id']:
            return 'analysing'
        return 'raw' if datum['analysed_s'] is None else 'kept' if datum['keep'] else 'rejected'

    def view(self, satellite):
        state, dead = self.states[satellite], self.dead()
        communication = self.models['communication']
        links = []
        for link in self.links:
            if satellite in (link['a'], link['b']):
                links.append({'to': link['b'] if link['a'] == satellite else link['a'], 'kind': link['kind'],
                              'available': link['available'], 'delay_ms': link['delay_ms'], 'loss': link['loss'],
                              'capacity_mbps': link['capacity_mbps'], 'range_km': link['range_km']})
        in_view = {link['a'] for link in self.links if link['kind'] == 'ground' and link['available']}
        neighbours = [{'id': other, 'alive': other not in dead, 'compute_busy': other in self.analyses,
                       'backlog': sum(1 for d in self.holdings[other] if self.data[d]['analysed_s'] is None),
                       'storage_free_mb': round(self._free_mb(other), 1), 'ground_in_view': other in in_view,
                       'next_ground_contact_s': communication.next_ground_contact_s(other, self.time_s)}
                      for other in sorted(self.peers[satellite])]
        data = []
        for identifier in self.holdings[satellite]:
            datum = self.data[identifier]
            condition = self._data_state(satellite, datum)
            outgoing = [t for t in self.transfers if t['from'] == satellite and t['data_id'] == identifier]
            item = {'id': identifier, 'size_mb': datum['size_mb'], 'created_s': datum['created_s'],
                    'target_id': datum['target_id'], 'state': condition, 'priority': datum['priority'],
                    'replicas': sorted(holder for holder in datum['holders'] if holder != satellite and holder not in dead),
                    'moving': any(t['kind'] == 'move' for t in outgoing), 'copying': any(t['kind'] == 'copy' for t in outgoing),
                    'delivered': datum['delivered_s'] is not None}
            if condition in ('raw', 'analysing'):
                item['scene'] = datum['scene']
            data.append(item)
        capacity = self.models['resource'].capacity(satellite)
        view = {'run_id': self.run_id, 'seq': self.sequence, 'sim_time_s': self.time_s, 'utc': self.utc(),
                'satellite': {'id': satellite, 'latitude_deg': state['latitude_deg'], 'longitude_deg': state['longitude_deg'],
                              'altitude_km': state['altitude_km'], 'position_ecef_m': state['position_ecef_m'],
                              'velocity_ecef_mps': state['velocity_ecef_mps'], 'sunlit': state['sunlit'],
                              'battery_soc': round(state['battery_soc'], 4)},
                'resources': {'compute_busy': satellite in self.analyses, 'storage_used_mb': round(self.used_mb(satellite), 1),
                              'storage_capacity_mb': capacity['storage_mb']},
                'links': links, 'neighbours': neighbours,
                'next_ground_contact_s': communication.next_ground_contact_s(satellite, self.time_s),
                'data': data, 'events': list(self.recent[satellite])}
        if self.route_views:
            view['routes'] = self.routes(satellite)
        return view

    def routes(self, satellite):
        """Fewest-hop paths from a satellite over the links that are up, both ends included: to
        each satellite it can reach and to each station one of those sees. A failed satellite is
        neither reached nor passed through, its links being down. Equal hops go to the shorter
        path in kilometres, then by name, so the same situation always gives the same path."""
        if self._routes[0] != self.sequence:
            self._routes = (self.sequence, self._search())
        return {target: list(path) for target, path in self._routes[1].get(satellite, {}).items()}

    def _search(self):
        graph, seen_by = {identifier: [] for identifier in self.order}, {}
        for link in self.links:
            if not link['available']:
                continue
            if link['kind'] == 'isl':
                graph[link['a']].append((link['b'], link['range_km']))
                graph[link['b']].append((link['a'], link['range_km']))
            else:
                seen_by.setdefault(link['b'], []).append((link['a'], link['range_km']))
        dead, found = self.dead(), {}
        for origin in self.order:
            if origin in dead:
                continue
            best, queue = {}, [(0, 0.0, (origin,))]
            while queue:
                hops, km, path = heapq.heappop(queue)
                if path[-1] in best:
                    continue
                best[path[-1]] = (hops, km, path)
                for other, length in graph[path[-1]]:
                    if other not in best:
                        heapq.heappush(queue, (hops + 1, round(km + length, 3), path + (other,)))
            paths = {node: path for node, (_h, _k, path) in best.items() if node != origin}
            for station, ends in sorted(seen_by.items()):
                ways = [(best[end][0] + 1, round(best[end][1] + length, 3), best[end][2] + (station,))
                        for end, length in ends if end in best]
                if ways:
                    paths[station] = min(ways)[2]
            found[origin] = paths
        return found

    # ---- what leaves
    def facts(self, targets=None):
        """What verification is computed from."""
        return {'run_id': self.run_id, 'time_s': self.time_s, 'steps': self.samples['steps'], 'events': self.event_total,
                'data': [{'created_s': d['created_s'], 'analysed_s': d['analysed_s'], 'keep': d['keep'],
                          'delivered_s': d['delivered_s'], 'lost': d['lost']} for d in self.data.values()],
                'overflows': self.samples['overflows'], 'battery_min': self.samples['battery_min'],
                'isl_up': self.samples['isl_up'], 'isl_total': self.samples['isl_total'],
                'models': dict(self.config['models']),
                'targets': targets or {'bound': 0, 'sent': 0, 'missing': 0, 'latencies_ms': []}}

    def verify(self, targets=None):
        return verification.evaluate(self.facts(targets), self.config['requirements'])

    def datum_state(self, datum):
        if datum['delivered_s'] is not None:
            return 'delivered'
        if datum['lost']:
            return 'lost'
        if datum['analysed_s'] is None:
            return 'analysing' if any(job['data_id'] == datum['id'] for job in self.analyses.values()) else 'raw'
        return 'kept' if datum['keep'] else 'rejected'

    def snapshot(self, sources=None, events=60, data=40):
        """The run as plain values. `sources` says who runs each satellite's functions."""
        sources, dead = sources or {}, self.dead()
        active = {tuple(sorted((t['from'], t['to']))) for t in self.transfers if t.get('active')}
        satellites = []
        for identifier in self.order:
            state, capacity = self.states[identifier], self.models['resource'].capacity(identifier)
            held = [self.data[d] for d in self.holdings[identifier]]
            satellites.append({
                'id': identifier, 'name': self.names.get(identifier, identifier),
                'plane': self.place[identifier][0], 'slot': self.place[identifier][1],
                'source': sources.get(identifier, SOURCE_SIMULATION), 'alive': identifier not in dead,
                'latitude_deg': state['latitude_deg'], 'longitude_deg': state['longitude_deg'],
                'altitude_km': state['altitude_km'], 'position_ecef_m': state['position_ecef_m'], 'sunlit': state['sunlit'],
                'battery_pct': round(100 * state['battery_soc'], 1), 'generation_w': state['generation_w'],
                'load_w': self.load[identifier], 'computing': identifier in self.analyses,
                'compute_share': round(self.busy_share[identifier], 3),
                'storage_used_mb': round(self.used_mb(identifier), 1), 'storage_capacity_mb': capacity['storage_mb'],
                'raw': sum(1 for d in held if d['analysed_s'] is None), 'kept': sum(1 for d in held if d['keep']),
                'held': len(held)})
        links = [{**link, 'active': tuple(sorted((link['a'], link['b']))) in active} for link in self.links]
        recent = sorted(self.data.values(), key=lambda d: d['created_s'])[-data:]
        rings, drawn = [], set()
        for _identifier, plane, _slot, orbit in self.members:
            if plane not in drawn:
                drawn.add(plane)
                rings.append({'plane': plane, 'points': ring_points(orbit, self.epoch, self.time_s)})
        waiting = sum(1 for d in self.data.values() if d['analysed_s'] is None and not d['lost'])
        return {
            'run': {'id': self.run_id, 'sim_time_s': self.time_s, 'utc': self.utc(), 'step_s': self.step_s,
                    'duration_s': self.duration_s, 'sequence': self.sequence, 'finished': self.finished,
                    'scenario': self.config['scenario'], 'models': self.config['models']},
            'constellation': self.config['constellation'],
            'satellites': satellites, 'links': links, 'stations': self.config['stations'], 'targets': self.config['targets'],
            'rings': rings,
            'mission': {'captured': self.counts['captured'], 'analysed': self.counts['analysed'], 'kept': self.counts['kept'],
                        'rejected': self.counts['rejected'], 'delivered': self.counts['delivered'],
                        'lost': sum(1 for d in self.data.values() if d['lost']), 'waiting': waiting,
                        'in_transit': len(self.transfers), 'rejected_commands': self.counts['command.rejected'],
                        'functions': {name: self.counts[f'function.{name}'] for name in FUNCTIONS}},
            'data': [{'id': d['id'], 'origin': d['origin'], 'target_id': d['target_id'], 'state': self.datum_state(d),
                      'holders': list(d['holders']), 'created_s': d['created_s'], 'analysed_s': d['analysed_s'],
                      'delivered_s': d['delivered_s'], 'station': d['station'], 'size_mb': d['size_mb']} for d in reversed(recent)],
            'transfers': [{'data_id': t['data_id'], 'from': t['from'], 'to': t['to'], 'kind': t['kind'],
                           'remaining_mb': round(max(0.0, t['remaining_mb']), 1), 'active': t.get('active', False)}
                          for t in self.transfers[:40]],
            'faults': [dict(fault) for fault in self.faults],
            'events': list(self.events)[-events:][::-1], 'event_total': self.event_total,
        }
