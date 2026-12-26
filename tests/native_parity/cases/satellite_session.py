"""platform/server/web_dashboard/sdc_session.py over the C++ run: what a person sees who starts, watches and disturbs runs and
scenarios, with some satellites run outside by a target that answers with commands of all sorts."""
import asyncio
import json
import random

ACTIONS = ('step', 'watch', 'choose', 'configure', 'fault', 'clear', 'bind', 'unbind', 'inject', 'reset', 'speed', 'wrong')


def cases(rng, count):
    while True:
        yield {'seed': rng.randrange(10**6), 'story': rng.choice((None, None, 'n1', 'n2', 'a1', 'a3')),
               'script': rng.choices(ACTIONS, (30, 12, 3, 3, 10, 4, 7, 2, 4, 1, 2, 2), k=rng.randrange(4, 16))}


class Clock:
    """A tenth of a second later each time it is read."""

    def __init__(self):
        self.now = 0.0

    def __call__(self):
        self.now += .1
        return self.now


def target_of(rng, told):
    class Target:
        """Stands where communication/sdc_link's OperationsLink stands: answers in the step after, or not at all."""

        def __init__(self, satellite, kind, host, port, on_event=None):
            self.satellite, self.kind, self.host, self.port = satellite, kind, host, port
            self.sent, self.missing, self.latencies_ms, self.views = 0, 0, [], []

        def open(self):
            told.append(('open', self.satellite))

        async def close(self):
            told.append(('close', self.satellite))

        def describe(self):
            return {'satellite': self.satellite, 'kind': self.kind, 'sent': self.sent, 'missing': self.missing}

        def send_input(self, view, injected=False):
            self.sent += 1
            told.append((self.satellite, self.sent, json.dumps(view)))
            if not injected:
                self.views.append((self.sent, view))
            return self.sent

        def take_results(self):
            views, self.views, results = self.views, [], []
            for sequence, view in views:
                if rng.random() < .2:
                    self.missing += 1
                    continue
                self.latencies_ms.append(rng.uniform(1, 900))
                results.append({'seq': sequence, 'commands': self.decide(view) if rng.random() < .97 else 'nothing'})
            return results

        def decide(self, view):
            commands, reached = [], [link['to'] for link in view['links'] if link['available']]
            for datum in view['data'][:5]:
                if datum['state'] == 'raw':
                    commands.append({'function': 'observation_analysis', 'command': 'analyse', 'data_id': datum['id'], 'keep': rng.random() < .8,
                                     'alert': rng.choice(('urgent', None, None))})
                elif reached and rng.random() < .8:
                    commands.append({'function': 'transmission_control', 'command': rng.choice(('send', 'replicate')), 'data_id': datum['id'], 'to': rng.choice(reached)})
                else:
                    commands.append({'command': rng.choice(('drop', 'launch')), 'data_id': datum['id']})
            return commands

        def acknowledge(self, sequence, outcome):
            told.append((self.satellite, sequence, json.dumps(outcome)))

    return Target


async def played(case, module):
    rng, told = random.Random(case['seed']), []
    module.OperationsLink, module.new_run_id, module.TICK_S = target_of(rng, told), lambda: 'SDC-1', 0
    session = module.SdcSession(clock=Clock())
    config = session.configuration()
    config['parameters']['observation'].update(capture_interval_s=60, min_sun_elevation_deg=0)
    for target in config['targets']:
        target['radius_km'] = 3000

    def order():
        return session.run.order

    async def act(action):
        if action == 'step':
            return await session.control('step', rng.choice((None, 1, 5, 25, 40)))
        if action == 'watch':
            await session.control('start')
            for _ in range(rng.randrange(2, 12)):
                await asyncio.sleep(0)
            return await session.control('pause')
        if action == 'choose':
            return await session.choose(rng.choice((None, 'n1', 'n2', 'a1', 'a3', 'a9')))
        if action == 'configure':
            config['scenario'].update(step_s=rng.choice((5, 10, 2.5)), duration_s=rng.choice((60, 1800)))
            return await session.configure(config)
        if action == 'fault':
            kind = rng.choice(('node', 'link', 'station', 'nothing'))
            target = {'node': rng.choice(order()), 'station': session.run.config['stations'][0]['id'], 'nothing': None}.get(kind) or rng.choice(session.run.links)['id']
            return await session.fault(kind, target, rng.choice((20, 60.5, '5')))
        if action == 'clear':
            return await session.clear_fault('F-001')
        if action == 'bind':
            return await session.bind(rng.choice((*order(), 'nobody')), rng.choice(('em', 'sw')), '127.0.0.1', 5000)
        if action == 'unbind':
            return await session.unbind(rng.choice(sorted(session.links) or ['nobody']))
        if action == 'inject':
            return await session.inject(rng.choice(sorted(session.links) or ['nobody']), rng.choice(({'battery_soc': .3, 'scene': {'objects': 4}, 'ground_in_view': True}, {'compute_busy': True, 'next_ground_contact_s': 5}, {'sunlit': 1}, {'more': 1})))
        if action == 'reset':
            return await session.control('reset')
        if action == 'speed':
            return await session.control('speed', rng.choice((1, 60, 1200, 7)))
        return await session.control(*rng.choice((('step', 0), ('step', True), ('fly', None))))

    def shown(answer):
        return json.dumps({**answer, 'notes': [note['message'] for note in answer.get('notes', ())]}, ensure_ascii=False)

    try:
        if case['story']:
            await session.choose(case['story'])
        else:
            await session.configure(config)
        for action in case['script']:
            try:
                told.append((action, shown(await act(action))))
            except ValueError as error:
                told.append((action, str(error)))
        told.append((shown(session.status()), json.dumps(session.record(), ensure_ascii=False)))
    finally:
        await session.close()
    return told


def run(case):
    from server.web_dashboard import sdc_session
    return asyncio.run(played(case, sdc_session))
