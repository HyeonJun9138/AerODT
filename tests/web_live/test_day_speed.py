"""How much of its speed the played day keeps beside busy Python threads. A measurement: only with AERODT_MEASURE=1 and a quiet computer."""
import os
import threading
import time

import pytest

from tests.web_live.test_day_thread import make
from tests.web_live.test_scenario_session import CSV

pytestmark = pytest.mark.skipif(os.environ.get('AERODT_MEASURE') != '1', reason='a measurement: AERODT_MEASURE=1')
SECONDS = 6.


def reached(sessions, busy):
    """Seconds of the day per second of the clock, of every session, beside `busy` Python threads that never rest."""
    end = threading.Event()

    def work():
        while not end.is_set():
            sum(range(1000))
    threads = [threading.Thread(target=work, daemon=True) for _ in range(busy)]
    for thread in threads:
        thread.start()
    try:
        time.sleep(1.)
        before, began = [session.look_at_view().epoch for session in sessions], time.perf_counter()
        time.sleep(SECONDS)
        after, spent = [session.look_at_view().epoch for session in sessions], time.perf_counter() - began
        return [(b - a) / spent for a, b in zip(before, after)]
    finally:
        end.set()
        for thread in threads:
            thread.join()


@pytest.mark.parametrize('days', [1, 4, 16])
def test_days_keep_their_speed_beside_busy_threads(days):
    sessions = [make() for _ in range(days)]
    try:
        for session in sessions:
            assert session.start_flying(.1)
            session.load(CSV); session.open_control(); session.set_speed(8); session.play()
        speeds = {busy: reached(sessions, busy) for busy in (0, 1, 3)}
        print(days, 'days, slowest and fastest:', {busy: (round(min(all_), 2), round(max(all_), 2)) for busy, all_ in speeds.items()})
        for busy in (1, 3):
            assert min(speeds[busy]) >= .95 * min(speeds[0])
    finally:
        for session in sessions:
            session.close(release_day=True)
