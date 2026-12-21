"""How fast this computer can play the day, and the speed the day is played at.

The operator picks a speed. The server can only fly as many simulated seconds a
second as the engine and the heartbeat around it leave time for, and that
changes over the day with the traffic: measured 2026-11-23 on the development
PC (32 threads), about 17x with up to 19 aircraft airborne and about 5x with
40-46, engine alone, less with a browser watching. A speed above that is not
played. The day falls behind it, and the map, told the picked speed, runs ahead
of the newest state, stops, and runs again.

The session reports every heartbeat: the wall seconds since the last one, the
simulated seconds accepted up to the playback limit (including the change
in the fraction waiting for a full decision tick), the engine's wall seconds
and the wall seconds the heartbeat was busy. Over the last WINDOW_S of heartbeats (those of
the first WARMUP_S after a change of speed are left out: they still catch up
with the old one) the middle of the heartbeats' own rates (simulated per wall
second) is what the day achieved: one heartbeat held up for a second (a burst
of ground clearances) does not move it, heartbeats that are all slow do.

- Down, measured: when the day has achieved less than BEHIND of the speed it
  plays at for LOWER_AFTER_S, it is played at the fastest level not above what
  it achieved, and speeds from there up are not offered for RETRY_AFTER_S. The
  levels are finer than the operator's steps (LEVELS: x3, x3.5 between x2 and
  x4): measured 2026-11-23 a day that achieved x3.4 at x4 was otherwise played
  at x2.
- Up, worked out: a heartbeat busy for `rest` besides the engine, whose engine
  takes `engine` per simulated second, flies speed s in heartbeats of
  T = (rest + GAP_S) / (1 - s * engine); a heartbeat flies at most MAX_SLICE_S
  (`slice_s`), so s is kept up while s * T fits in that (`keeps_up`, both costs
  taken as 1/DUTY of what was measured). A faster step, never above the
  operator's, is played once it has been kept up that way for RAISE_AFTER_S.
  The working out only ever raises: a speed is lowered only on what was
  achieved. (A first version also lowered on it and on 2026-11-23 read x0.5-x2
  where the server flew x8: its first heartbeat, opening the day, cost seconds,
  and a 10 Hz heartbeat was assumed where a busy server's heartbeats run longer.)

The session flies each heartbeat `slice_for(speed, usual)` simulated seconds:
the usual slice (scenario_session.py, 0.6 s at x4) or, when the heartbeats of
the window have taken longer than that slice stands for at that speed (their
middle one, so one late heartbeat changes nothing), the simulated seconds that
middle heartbeat stands for, up to MAX_SLICE_S. A heartbeat's own cost is then
paid once per larger slice instead of once per usual one: at about 75 ms a
heartbeat (measured with a browser watching) x4 was not kept up in 0.6 s slices
and was in 1-2 s ones. A day that keeps up in the usual slices is flown exactly
as before. If the engine itself is consistently too slow, a larger batch
cannot recover the rate. Bound its work while the speed controller settles.

Wall time only. Nothing here is read by the simulation; the day flies the same
whatever speed it is played at (the slices split it into the same 0.2 s steps).
"""
import math
from collections import deque
from itertools import islice

WINDOW_S = 6.0        # wall seconds of heartbeats the rates are read over
WARMUP_S = 2.0        # after a change of speed, wall seconds left out of the window
SETTLE_S = 5.0        # after a change of speed, wall seconds before it is judged
BEHIND = .9           # achieved less than this share of the speed: not kept up
LOWER_AFTER_S = 3.0   # not kept up this long: down to the step achieved
RETRY_AFTER_S = 60.0  # steps above one not kept up are not offered again sooner
GAP_S = .005          # the shortest wait between two heartbeats (application.py)
DUTY = .9             # the share of the time the measured work may take, going up
MAX_SLICE_S = 2.0     # the most simulated seconds one heartbeat flies
VIEW_ENGINE_S = .16   # wall time budget inside a saturated dashboard's fleet lock
RAISE_AFTER_S = 10.0  # a faster level kept up this long: up to it
# The speeds the day may be played at below the operator's (any of the operator's steps too).
LEVELS = (1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10)


class PlaybackCapacity:
    def __init__(self, speeds):
        self.speeds = tuple(sorted(speeds))
        self.levels = tuple(sorted({*self.speeds, *(level for level in LEVELS
                                                    if self.speeds[0] <= level <= self.speeds[-1])}))
        self.reset()

    def reset(self):
        """A new day, or the same day from its start: nothing measured yet."""
        self.pause()
        self.failed = {}            # step -> (wall time it was not kept up, what was achieved)

    def pause(self):
        """The day stopped playing: the window starts again when it plays."""
        self.beats = deque()        # (wall time, wall s, simulated s, engine s, busy s or None)
        self.speed = None           # the speed the window is about
        self.since = None           # wall time that speed began
        self._over_since = self._room_since = None

    def observe(self, now, wall_s, simulated_s, engine_s, busy_s, speed):
        """One heartbeat while the day plays at `speed`."""
        if speed != self.speed:
            self.pause()
            self.speed, self.since = speed, now
        if now - self.since < WARMUP_S:
            return
        values = (wall_s, simulated_s, engine_s)
        if any(value is None or not math.isfinite(value) or value < 0 for value in values) or wall_s <= 0:
            return
        busy = busy_s if busy_s is not None and math.isfinite(busy_s) and engine_s <= busy_s else None
        self.beats.append((now, wall_s, simulated_s, engine_s, busy))
        while self.beats and now - self.beats[0][0] > WINDOW_S:
            self.beats.popleft()

    def judged(self, now):
        """Whether the speed playing has been played long enough to say how it goes."""
        return (self.since is not None and now - self.since >= SETTLE_S
                and sum(beat[1] for beat in self.beats) >= WINDOW_S / 2)

    @property
    def achieved(self):
        """The middle heartbeat's simulated seconds per wall second over the window, or None."""
        if not self.beats:
            return None
        rates = sorted(beat[2] / beat[1] for beat in self.beats)
        return rates[len(rates) // 2]

    def costs(self):
        """(engine wall s per simulated s, wall s a heartbeat is busy besides the engine), or None."""
        simulated = sum(beat[2] for beat in self.beats)
        busy = [beat for beat in self.beats if beat[4] is not None]
        if simulated <= 0 or len(busy) < 5:
            return None
        engine = sum(beat[3] for beat in self.beats) / simulated
        rest = sum(beat[4] - beat[3] for beat in busy) / len(busy)
        return engine, rest

    def slice_for(self, speed, usual):
        """Bound engine work during saturation, otherwise amortize view overhead."""
        if speed != self.speed or len(self.beats) < 5:
            return usual
        cycles = sorted(beat[1] for beat in self.beats)
        needed = speed * cycles[len(cycles) // 2]
        limit = max(usual, min(MAX_SLICE_S, math.ceil(needed / .2 - 1e-9) * .2))
        if speed <= 1:
            return limit
        # Batching can amplify a brief overload: a slow advance asks for a
        # larger one, delaying the controls again. Estimate only physics time,
        # so a slow connection, a lone pause or offline stepping cannot trigger
        # the cap. Keep at least one complete 200 ms simulation step.
        costs = [engine / simulated
                 for _, _, simulated, engine, busy in islice(reversed(self.beats), 5)
                 if busy is not None and simulated >= .2 - 1e-9]
        if len(costs) == 5:
            cost = sorted(costs)[2]
            if limit * cost > VIEW_ENGINE_S:
                steps = max(1, math.floor(VIEW_ENGINE_S / (cost * .2) + 1e-9))
                return min(limit, steps * .2)
        return limit

    def keeps_up(self, speed):
        """Whether `speed` would be kept up, worked out from the measured costs (None: not known)."""
        costs = self.costs()
        if costs is None:
            return None
        engine, rest = costs[0] / DUTY, costs[1] / DUTY
        load = speed * engine
        if load >= 1.0:
            return False
        return speed * max(.1, (rest + GAP_S) / (1.0 - load)) <= MAX_SLICE_S + 1e-9

    def _behind(self, now):
        achieved = self.achieved
        return self.judged(now) and achieved is not None and achieved < self.speed * BEHIND

    @staticmethod
    def _at_most(values, rate):
        fits = [value for value in values if value <= rate + 1e-9]
        return fits[-1] if fits else values[0]

    def ceiling(self, now):
        """The fastest level the day may be played at now, or None while nothing limits it:
        below the levels not kept up lately and, while behind, not above what was achieved."""
        recent = [level for level, (at, _) in self.failed.items() if now - at < RETRY_AFTER_S]
        below = None
        if recent:
            levels = [level for level in self.levels if level < min(recent)]
            below = levels[-1] if levels else self.levels[0]
        if self._behind(now):
            achieved = self._at_most(self.levels, self.achieved)
            return achieved if below is None else min(achieved, below)
        return below

    def allowed(self, now):
        """The fastest of the operator's steps offered now, or None while nothing limits it."""
        ceiling = self.ceiling(now)
        return None if ceiling is None else self._at_most(self.speeds, ceiling)

    def capacity(self, now):
        """The speed this computer is reckoned to keep up now, for the console, or None."""
        if self._behind(now):
            return self.achieved
        recent = [(speed, achieved) for speed, (at, achieved) in self.failed.items() if now - at < RETRY_AFTER_S]
        if recent:
            return min(recent)[1]
        if not self.judged(now) or self.keeps_up(self.speed) is None:
            return None
        fastest = self.speed
        for tenth in range(int(self.speed * 10) + 1, 201):
            if not self.keeps_up(tenth / 10):
                break
            fastest = tenth / 10
        return fastest

    def limit(self, requested, current, now):
        """The speed to play at `now`, given the operator's and the one playing."""
        if current != self.speed or not self.judged(now):
            self._over_since = self._room_since = None
            return current
        if self._behind(now):
            self._room_since = None
            self.failed[current] = (now, self.achieved)
            if self._over_since is None:
                self._over_since = now
            if now - self._over_since >= LOWER_AFTER_S and current > self.levels[0]:
                self._over_since = None
                return min(requested, current, self._at_most(self.levels, self.achieved))
            return current
        self._over_since = None
        ceiling = self.ceiling(now)
        up = next((level for level in self.levels if level > current), None)
        if up is not None and up <= requested and (ceiling is None or up <= ceiling) and self.keeps_up(up):
            if self._room_since is None:
                self._room_since = now
            if now - self._room_since >= RAISE_AFTER_S:
                self._room_since = None
                return up
            return current
        self._room_since = None
        return current
