from project_support.tools.evaluate_vehicle_probe import step_metrics

CONTRACT={'settling_fraction':.05,'settling_hold_s':5,'step_command_time_s':40}
LIMITS={'overshoot_percent':20,'settling_time_s':25}


def test_negative_step_overshoot_uses_command_direction():
    result=step_metrics([40,41,42,47],[-1,-2.5,-2,-2],0,-2,LIMITS,CONTRACT)
    assert result['overshoot_percent']==25 and not result['pass']


def test_settling_requires_five_seconds_after_the_last_excursion():
    transient=step_metrics([40,41,46,47,51],[0,2,2,1,2],0,2,LIMITS,CONTRACT)
    assert transient['settling_time_s'] is None and not transient['pass']
    held=step_metrics([40,41,46,47,51,56],[0,2,2,1,2,2],0,2,LIMITS,CONTRACT)
    assert held['settling_time_s']==11 and held['pass']
