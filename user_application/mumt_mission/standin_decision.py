"""A stand-in for what DSS_KU decided after a detection, so a run goes on as it went on there.

In DSS_KU the SIM only found and followed a target. What came next was decided outside it: the
decision-option process (MOB) offered options (0701), the pilot chose one (0702), and the planner
(MMR) sent the LAH a plan with an attack waypoint (0903). None of these processes is brought over
(ADR 20261119_mumt_domain). The operator still chooses, on the execution page; this is the part
that turns a choice into orders, and that chooses by itself when the run is left to go on alone.

Who attacks follows DSS_KU's planner: the commander (LAH 1) is never the shooter; of the two
wingmen the nearer one that still has weapons goes, but not the one that attacked last when the
other can; one that cannot take the order is passed over for the next. The choice is a role's
judgement, so it lives here and not in the run (AGENTS.md 3).
"""
import math

TRACK_BEFORE_ATTACK_S = 20.0
RETRY_AFTER_S = 180.0
M_PER_DEG = 111_320.0
COMMANDER = 1
SHOOTERS = (2, 3)


def _distance_m(a, b):
    lat = math.radians((a['latitude'] + b['latitude']) / 2)
    return math.hypot((a['longitude'] - b['longitude']) * M_PER_DEG * math.cos(lat), (a['latitude'] - b['latitude']) * M_PER_DEG)


def _armed(agent):
    weapons = (agent.get('mannedInfo') or {}).get('weapons') or {}
    return any(isinstance(count, (int, float)) and count > 0 for count in weapons.values())


def attack_candidates(snapshot, target, last_shooter=None):
    """The wingmen that could attack the target, best first: [(aircraft, distance_m), ...]."""
    where = (target or {}).get('coordinate') or {}
    if not isinstance(where.get('latitude'), (int, float)):
        return []
    found = []
    for agent in snapshot.get('agentStateList') or []:
        number = int(agent.get('aircraftID') or 0)
        if agent.get('isUnmanned') or number not in SHOOTERS or int(agent.get('health') or 1) == 2 or not _armed(agent):
            continue
        here = agent.get('coordinate') or {}
        if isinstance(here.get('latitude'), (int, float)):
            found.append((number, _distance_m(here, where)))
    found.sort(key=lambda item: item[1])
    if len(found) > 1 and found[0][0] == last_shooter:
        found = found[1:] + found[:1]
    return found


class StandinDecision:
    def __init__(self, track_before_attack_s=TRACK_BEFORE_ATTACK_S, retry_after_s=RETRY_AFTER_S):
        self.track_before_attack_s, self.retry_after_s = float(track_before_attack_s), float(retry_after_s)
        self.reset()

    def reset(self):
        self.followed_since = {}
        self.ordered = {}
        self.last_shooter = None

    def attack(self, run, snapshot, target_id):
        """Order the best wingman to attack; the next is asked when one cannot. Returns the one
        that took the order, or None."""
        target = next((item for item in snapshot.get('targetList') or [] if int(item.get('targetID') or 0) == int(target_id)), None)
        for number, _distance in attack_candidates(snapshot, target, self.last_shooter):
            if run.assign_attack(number, int(target_id)):
                self.last_shooter = number
                return number
        return None

    def after(self, run, snapshot):
        """Look at the run's latest snapshot and give the orders due when no one is choosing.
        Returns the orders given as (LAH, target) pairs."""
        now = float(snapshot.get('simTimeS') or 0.0)
        followed = {}
        for agent in snapshot.get('agentStateList') or []:
            following = ((agent.get('unmannedInfo') or {}).get('targetFollowing') or {}).get('targetID')
            if following:
                followed.setdefault(int(following), int(agent['aircraftID']))
        for target_id in [key for key in self.followed_since if key not in followed]:
            del self.followed_since[target_id]
        targets = {int(target['targetID']): target for target in snapshot.get('targetList') or [] if 'targetID' in target}
        orders = []
        for target_id in followed:
            target = targets.get(target_id)
            if target is None or int(target.get('isDestroyed') or 0):
                continue
            since = self.followed_since.setdefault(target_id, now)
            if now - since < self.track_before_attack_s:
                continue
            last = self.ordered.get(target_id)
            if last is not None and now - last < self.retry_after_s:
                continue
            shooter = self.attack(run, snapshot, target_id)
            if shooter is not None:
                self.ordered[target_id] = now
                orders.append((shooter, target_id))
        return orders
