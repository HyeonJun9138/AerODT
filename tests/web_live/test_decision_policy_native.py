"""The rule values in C++ and the ones the screens describe are the same list with the same starting values."""
import copy
import json

from engine.simulation import decision_policy
from foundation.native import load
from foundation.plain import plain
from solutions.aam.integrated_operations.mission.operating_revision import digest

native = load('decision_policy')


def shown(policy):
    """The rules without the unread ones, which are at their first values."""
    rules = {group: dict(policy[group]) for group in policy}
    for group, values in decision_policy.UNREAD.items():
        assert {name: rules[group].pop(name) for name in values} == values
    return rules


def test_the_calculations_start_with_the_values_the_screens_show():
    policy = native.DecisionPolicy()
    assert shown(policy) == decision_policy.defaults()


def test_checked_values_arrive_unchanged_and_stay_changeable():
    given = decision_policy.validate({'psu': {'approach_capacity': 2, 'allocate_fatos': False, 'arrival_sequence_policy': 'eta'},
                                      'pilot': {'landing_rate_mps': 1.5}})
    policy = native.DecisionPolicy(copy.deepcopy(given))
    assert shown(policy) == given
    policy['psu']['final_guard_s'] = 60
    assert policy['psu']['final_guard_s'] == 60. and dict(policy['pilot'], landing_rate_mps=2.)['landing_rate_mps'] == 2.


def test_the_rules_of_a_day_start_another_one_and_leave_it_as_plain_data():
    given = decision_policy.validate({'psu': {'approach_capacity': 2, 'arrival_request_lead_s': 300}, 'pilot': {'landing_rate_mps': 1.5}})
    rules = native.DecisionPolicy(copy.deepcopy(given))
    assert decision_policy.validate(rules) == given, 'an engine made with the rules of another one flies by them, not by the defaults'
    assert digest(shown(rules)) == digest(given) != digest(decision_policy.defaults())
    assert json.dumps(shown(plain(rules))) == json.dumps(given), 'the recording of a day and its checkpoint keep their text'


def test_the_same_rules_have_the_same_name_as_before_three_of_them_left():
    assert decision_policy.policy_id(decision_policy.defaults()) == 'dbe4b73f63013272' != decision_policy.policy_id(
        decision_policy.validate({'psu': {'approach_capacity': 2}}))


def test_entry_spacing():
    rules = decision_policy.defaults()['psu']
    for landing, headway, spacing in ((None, 30., 150.), (200., 30., 150.), (90., 80., 150.), (0., 10., 60.)):
        rules.update(approach_headway_s=headway, entry_spacing_s=spacing)
        assert native.psu_entry_spacing(rules, landing) == decision_policy.psu_entry_spacing(rules, landing)
