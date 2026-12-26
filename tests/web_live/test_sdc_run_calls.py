"""Many steps of a run in one call are the same steps, and a design is counted the same however it is shared out."""
import asyncio

import pytest
from server.web_dashboard.sdc_session import SdcSession
from solutions.satellite.mission_simulation import missions
from solutions.satellite.mission_simulation.configuration import default_configuration
from solutions.satellite.verification.runtime.run import SdcRun


def _config(duration_s):
    config = default_configuration()
    config['scenario']['duration_s'] = duration_s
    return config


def test_advance_takes_the_same_steps_and_stops_at_the_end():
    once, one_by_one = SdcRun(_config(600), 'R'), SdcRun(_config(600), 'R')
    once.advance(40)
    for _ in range(40):
        one_by_one.step()
    assert once.snapshot() == one_by_one.snapshot() and once.sequence == 40
    once.advance(10**6)
    assert once.finished and once.time_s == once.duration_s


@pytest.mark.parametrize('story', list(missions.SCENARIOS))
def test_a_told_mission_ends_where_its_story_ends(story):
    told, played = missions.begin(story), missions.play(story)
    told.tell(3)
    assert told.run.sequence - round(told.start_s) == 3
    told.tell(1000)
    assert told.done and told.run.finished and told.run.duration_s == told.told_s == played.told_s
    assert told.digest() == played.digest() and told.entry() == played.entry()


@pytest.mark.parametrize('story', [None, 'a1'])
def test_the_session_tells_the_same_run_with_and_without_the_single_call(story):
    sessions = SdcSession(), SdcSession()
    for session in sessions:
        session._begin(story)
    sessions[0]._steps(30)
    for _ in range(30):
        if not sessions[1].run.finished:
            sessions[1]._step()
    first, second = (session.run.snapshot() for session in sessions)
    for snapshot in (first, second):
        snapshot['run'].pop('id')
    assert first == second
    assert story is None or sessions[0].mission.live() == sessions[1].mission.live()


def test_what_a_run_shows_is_a_copy():
    run = SdcRun(_config(600), 'R')
    run.advance(20)
    run.events.clear()
    run.states.clear()
    run.soc[run.order[0]] = 0.0
    assert len(run.events) == run.event_total and set(run.states) == set(run.order) and run.soc[run.order[0]] > 0.0
    with pytest.raises(TypeError):
        run.models['satellite'] = None


def test_a_step_that_fails_stops_the_playing_and_says_why(monkeypatch):
    async def play():
        session = SdcSession()
        steps, whole = [], session._steps

        def broken(count):
            steps.append(count)
            raise ValueError('배터리 계산')
        try:
            await session.control('speed', 1200)
            monkeypatch.setattr(session, '_steps', broken)
            await session.control('start')
            for _ in range(100):
                if not session.playing:
                    break
                await asyncio.sleep(.05)
            status = session.status()
            assert steps and status['run']['state'] in ('ready', 'paused')
            assert status['notes'][-1]['message'] == '계산 오류로 일시정지: 배터리 계산'
            count = len(steps)
            await asyncio.sleep(.25)
            assert len(steps) == count and not session.task.done()
            # Whoever starts again is heard.
            monkeypatch.setattr(session, '_steps', whole)
            await session.control('start')
            for _ in range(100):
                if session.run.sequence:
                    break
                await asyncio.sleep(.05)
            assert session.run.sequence and session.playing
        finally:
            await session.close()
    asyncio.run(play())
