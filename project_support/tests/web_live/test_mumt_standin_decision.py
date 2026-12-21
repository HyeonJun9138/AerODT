"""The stand-in for DSS_KU's decision loop after a detection (standin_decision.py): a UAV that has
followed a target for a while gets it attacked by a wingman, chosen the way DSS_KU's planner chose."""
from user_application.mumt_mission.standin_decision import StandinDecision, attack_candidates


class Orders:
    def __init__(self, refuse=()):
        self.given, self.refuse = [], set(refuse)

    def assign_attack(self, aircraft_id, target_id, weapon_type=None):
        self.given.append((aircraft_id, target_id))
        return aircraft_id not in self.refuse


def lah(number, lat, lon, weapons=None, health=1):
    return {'aircraftID': number, 'isUnmanned': False, 'health': health, 'coordinate': {'latitude': lat, 'longitude': lon},
            'mannedInfo': {'weapons': {'type1': 2, 'type2': 0} if weapons is None else weapons}}


def uav(number, following=None):
    return {'aircraftID': number, 'isUnmanned': True, 'coordinate': {'latitude': 38.0, 'longitude': 127.4},
            'unmannedInfo': {'targetFollowing': {'targetID': following} if following else None}}


def snapshot(time_s, agents, destroyed=False):
    return {'simTimeS': time_s, 'agentStateList': agents,
            'targetList': [{'targetID': 7, 'targetType': 1, 'isDestroyed': int(destroyed), 'coordinate': {'latitude': 38.05, 'longitude': 127.40}}]}


TARGET = snapshot(0, [])['targetList'][0]


def test_the_commander_never_shoots_and_the_nearer_armed_wingman_goes_first():
    fleet = [lah(1, 38.05, 127.4), lah(2, 38.20, 127.4), lah(3, 38.10, 127.4)]
    assert [number for number, _ in attack_candidates(snapshot(0, fleet), TARGET)] == [3, 2]
    disarmed = [lah(1, 38.05, 127.4), lah(2, 38.20, 127.4), lah(3, 38.10, 127.4, weapons={'type1': 0})]
    assert [number for number, _ in attack_candidates(snapshot(0, disarmed), TARGET)] == [2]
    lost = [lah(2, 38.20, 127.4, health=2), lah(3, 38.10, 127.4)]
    assert [number for number, _ in attack_candidates(snapshot(0, lost), TARGET)] == [3]
    # The one that attacked last waits its turn while the other can go.
    assert [number for number, _ in attack_candidates(snapshot(0, fleet), TARGET, last_shooter=3)] == [2, 3]


def test_an_order_waits_for_twenty_seconds_of_following_and_passes_to_the_next_when_refused():
    decision, run = StandinDecision(track_before_attack_s=20), Orders(refuse={3})
    fleet = [lah(1, 38.05, 127.4), lah(2, 38.20, 127.4), lah(3, 38.10, 127.4), uav(5, following=7)]
    assert decision.after(run, snapshot(100, fleet)) == []
    assert decision.after(run, snapshot(110, fleet)) == [], 'not before 20 s of following'
    assert decision.after(run, snapshot(121, fleet)) == [(2, 7)]
    assert run.given == [(3, 7), (2, 7)], '3 was nearer but could not take it'


def test_an_order_is_given_once_and_again_only_if_the_target_survives_a_long_while():
    decision, run = StandinDecision(track_before_attack_s=20, retry_after_s=180), Orders()
    fleet = [lah(2, 38.06, 127.4), lah(3, 38.30, 127.4), uav(5, following=7)]
    decision.after(run, snapshot(0, fleet))
    decision.after(run, snapshot(30, fleet))
    decision.after(run, snapshot(100, fleet))
    assert run.given == [(2, 7)]
    decision.after(run, snapshot(211, fleet))
    assert run.given == [(2, 7), (3, 7)], 'the target outlived the first attack; the other wingman goes'
    decision.after(run, snapshot(400, fleet, destroyed=True))
    assert len(run.given) == 2, 'a destroyed target is left alone'


def test_following_that_stops_starts_the_clock_again():
    decision, run = StandinDecision(track_before_attack_s=20), Orders()
    decision.after(run, snapshot(0, [lah(2, 38.06, 127.4), uav(5, following=7)]))
    decision.after(run, snapshot(15, [lah(2, 38.06, 127.4), uav(5)]))
    decision.after(run, snapshot(30, [lah(2, 38.06, 127.4), uav(5, following=7)]))
    assert run.given == [], 'the 20 s start again when following resumes'
    decision.after(run, snapshot(51, [lah(2, 38.06, 127.4), uav(5, following=7)]))
    assert run.given == [(2, 7)]
