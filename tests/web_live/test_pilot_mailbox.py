"""The mailbox between the cockpits and a played day (pilot_mailbox.hpp, played_day_by_hand.cpp): the thread of the day empties it
without the lock of Python, and what a pilot was told stays true until he is told again."""
import ctypes
import sys
import time

import pytest

from tests.web_live.test_day_thread import BEAT_S, make as make_flying, wait_for
from tests.web_live.test_scenario_manual_pump import POSE, flying
from tests.web_live.test_scenario_session import CSV


@pytest.mark.skipif(sys.platform != 'win32', reason='Sleep of Windows holds the lock when it is called through PyDLL')
@pytest.mark.parametrize('paused', (False, True))
def test_a_pose_lands_and_the_pilot_is_told_while_somebody_holds_the_lock_of_python(paused):
    session = make_flying()
    try:
        session.load(CSV); session.open_control(); session.play()
        name = session.assign_manual(vertiport='VP1')['aircraft_id']
        session.manual_watch(name)
        if paused:
            session.pause()
        session.start_flying(BEAT_S)
        wait_for(lambda: len(session.look_at_view().passed) > 2 or paused)
        time.sleep(1.2)  # after a command the seats of the engine are looked at once more, with the lock
        for index in range(3):
            session.place_manual(name, **{**POSE, 'latitude': 37.53 + index * 1e-4, 'altitude': 200. + index})
            ctypes.PyDLL('kernel32').Sleep(1500)  # nobody else gets the lock meanwhile
            assert not session._manual_poses, 'the thread has taken it'
            with session._lock:
                aircraft = session.engine.aircraft[name]
                assert aircraft.latitude == pytest.approx(37.53 + index * 1e-4) and aircraft.altitude == pytest.approx(200. + index)
            advice = session.manual_advice(name)
            assert advice['airborne'] is True and advice['clock']['state'] == ('paused' if paused else 'playing')
            assert [row['kind'] for row in advice['violations']] == ['departure_unauthorised']
            time.sleep(.3)  # this test has had the day's own lock: the thread looks at the seats again before its next step
    finally:
        session.close(release_day=True)


def test_advice_that_is_kept_shows_when_a_violation_was_seen_last():
    session, clock, name = flying()
    try:
        session.place_manual(name, **POSE)
        clock.tick(.5); session.tick()
        first = session.manual_watch(name)
        seen_s = first['violations'][0]['time_s']
        assert session.manual_advice(name) is first, 'one object as long as it is the same advice'
        clock.tick(.6); session.tick()  # not due yet
        assert session.manual_advice(name) is first
        fresh = session.manual_advisory(name)  # somebody else looks, and the violation goes on
        kept = session.manual_advice(name)
        assert fresh['violations'][0]['time_s'] > seen_s
        assert kept['violations'][0]['time_s'] == fresh['violations'][0]['time_s'] and kept['time_s'] == first['time_s']
    finally:
        session.close()


def test_a_pose_nobody_can_read_takes_the_place_of_the_one_before_and_leaves_the_others():
    session, clock, first = flying()
    try:
        second = session.assign_manual(vertiport='VP1')['aircraft_id']
        parked = session.engine.aircraft[first].latitude
        assert session.place_manual(first, **POSE) is True
        assert session.place_manual(first, **POSE, colour='red') is True, 'the door looks at the place only'
        assert session.place_manual(second, **POSE) is True
        clock.tick(.2); session.tick()
        assert session.engine.aircraft[first].latitude == parked
        assert session.engine.aircraft[second].latitude == pytest.approx(POSE['latitude'])
        assert not session._manual_poses
    finally:
        session.close()


def test_its_faces_are_live():
    session, clock, name = flying()
    try:
        poses, watched, advice = session._manual_poses, session._manual_watch, session._manual_advice
        session.place_manual(name, **POSE)
        assert poses[name] == POSE and dict(poses) == {name: POSE} and list(poses) == [name] and name in poses
        with pytest.raises(KeyError):
            poses['nobody']
        assert poses.pop(name)['step'] == POSE['step'] and poses == {} and poses.get(name) is None
        session.manual_watch(name)
        assert watched == {name} and set(watched) == {name} and dict(advice) == {name: session.manual_advice(name)}
        session.manual_unwatch(name)
        assert not watched and not advice
    finally:
        session.close()


def test_a_function_in_the_place_of_the_advice_may_speak_without_a_day():
    session, clock, name = flying()
    try:
        session.close_control(); session.clear()
        session._advice_now = lambda aircraft_id: {'told': aircraft_id}
        assert session.manual_watch(name) == {'told': name} == session.manual_advice(name)
        assert session.tick() is False
    finally:
        session.close()
