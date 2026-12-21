"""A steady clock fine enough to pace a simulation step, and the schedule of a fixed step.

Before Python 3.13, `time.monotonic()` on Windows is `GetTickCount64()`: it moves in steps of
15.6 ms whatever the system timer is set to, and asyncio's `loop.time()` is the same clock. A loop
that asks it "has the next 40 ms step come?" is answered in those steps. Measured 2026-11-21 on the
dashboard server (Python 3.12, 1 ms system timer):

- the drone flight stepped every 46.9 ms (three ticks) instead of every 40, by 45 to 48 ms of
  flight a step, and its reports reached the browser 30 to 66 ms apart;
- a hand-flown UAM that sent a control message every 50.0 ms had its flight advanced by 44, 48, 60
  or 64 ms a message (28% of them more than 6 ms off).

The picture of a flight is drawn from those reports, so the unevenness is seen as the aircraft
surging and hesitating however evenly the page itself draws.

`steady_seconds` is the performance counter: steady, and read to well under a millisecond on every
platform. Like the clock it stands in for it measures elapsed time only; its zero means nothing.
"""
import time


def steady_seconds():
    """Seconds on a clock that never goes back, read to well under a millisecond."""
    return time.perf_counter()


class FixedStepSchedule:
    """When the steps of a fixed period are due.

    A simulation stepped this way covers the same amount of its own time in every step, on a
    schedule laid out from its start rather than from when each step happened to finish. A step
    that runs a little late does not push the ones after it, and how long a step takes to compute
    does not change how much time it covers. Whatever draws the simulation is told the time each
    step is for and draws between steps at its own rate: neither sets the other's pace.

    A stall of more than `catch_up` periods is not run after. That many steps are made up at once
    and the schedule starts again from now, so the simulation falls behind the wall clock by the
    rest instead of racing to recover it.
    """

    def __init__(self, period_s, *, catch_up=3, now=steady_seconds):
        if not period_s > 0:
            raise ValueError("A step period must be positive.")
        if catch_up < 1:
            raise ValueError("At least one step must be allowed at a time.")
        self.period_s = float(period_s)
        self.catch_up = int(catch_up)
        self._now = now
        self.restart()

    def restart(self):
        """Lay the schedule out again from now: the next step is one period away."""
        self.next_s = self._now() + self.period_s

    def wait_s(self):
        """Seconds until the next step is due; 0 when one already is."""
        return max(0., self.next_s - self._now())

    def due(self):
        """How many steps are due now, counted off the schedule; 0 when it is not time yet."""
        late = self._now() - self.next_s
        if late < 0:
            return 0
        steps = 1 + int(late / self.period_s)
        if steps > self.catch_up:
            self.restart()
            return self.catch_up
        self.next_s += steps * self.period_s
        return steps
