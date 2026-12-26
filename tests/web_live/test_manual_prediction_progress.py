from types import SimpleNamespace as NS
import pytest
from engine.simulation import manual_takeover
from engine.simulation.scenario_engine import Aircraft, Phase, Route, ScenarioEngine
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
from communication.web.domains.uam.manual_routes import _share
from tests.web_live.test_scenario_engine import engine_of, row


def fixture():
    """A day with one aircraft somebody flies by hand, half way between the second and the third of its four points."""
    points=((37.,127.,100.),(37.001,127.,100.),(37.002,127.,100.),(37.003,127.,100.))
    a=Aircraft(dict(aircraft_id='A',seats=4,type_id='t',home='V',stand='G1',flights=['F']))
    a.route=Route('r',[Phase('cruise','x',list(points),20.,20.)],{},{})
    a.flight={'flight_id':'F'};a.external={'flight_id':'F'};a.phase='manual'
    a.latitude,a.longitude,a.altitude,a.heading=37.0015,127.,100.,0.
    engine=ScenarioEngine.bare(time_s=100.)
    engine.aircraft={'A':a}
    s=ScenarioSession.bare(scenario_id='day')
    s.engine=engine;s.control_open=True
    return s,a,points


def test_assigned_manual_prediction_skips_passed_wp_despite_frozen_automatic_clock():
    s,a,points=fixture();_,intent=s.prediction_input('scenario:A')
    assert intent.waypoints[0].end==points[2]
    assert intent.waypoints[-1].end==points[3]
    assert (a.index,a.elapsed)==(0,0.)


def test_progress_does_not_rewind_and_new_assignment_resets_reference():
    s,a,points=fixture();s.prediction_input('scenario:A')
    a.latitude=37.0005
    assert s.prediction_input('scenario:A')[1].waypoints[0].end==points[2]
    a.external={'flight_id':'new'}
    assert s.prediction_input('scenario:A')[1].waypoints[0].end==points[1]


def test_new_wp_invalidates_inflight_prediction_even_with_same_leg_index():
    s,a,points=fixture();captured=s.learned_prediction_input('scenario:A')
    assert s.prediction_context_matches(captured)
    a.latitude=37.0025;s.engine.time_s=101.
    assert not s.prediction_context_matches(captured)


def test_an_answer_for_another_day_or_an_earlier_moment_is_dropped():
    s,a,points=fixture();captured=s.learned_prediction_input('scenario:A')
    s.scenario_id='other'
    assert not s.prediction_context_matches(captured)
    s.scenario_id='day'
    assert s.prediction_context_matches(captured)
    s.engine.time_s=99.
    assert not s.prediction_context_matches(captured)
    s.engine.time_s=100.
    s._reset_prediction_history()
    assert not s.prediction_context_matches(captured)
    s.control_open=False
    assert s.prediction_input('scenario:A') is None and s.learned_prediction_input('scenario:A') is None


def test_nobody_else_is_forecast():
    s,_,_=fixture()
    assert [s.prediction_input(name) for name in ('scenario:B','uam:A','A','scenario:')]==[None]*4


@pytest.mark.parametrize('rules,climb,hold',[({},2.,6.),({'climb_rate_mps':5,'hold_speed_mps':9},5.,9.),({'hold_speed_mps':8},2.,8.)])
def test_a_rule_nobody_gave_the_pilot_is_the_one_of_the_forecast(rules,climb,hold):
    s,a,points=fixture();a.external=None;a.pilot_active=True;a.telemetry={'route_target_index':0}
    s.engine.pilots=NS(mode='native',flights={'A':NS(prediction_points=(),prediction_policy=rules)})
    intent=s.prediction_input('scenario:A')[1]
    assert (intent.climb_rate_mps,intent.hold_speed_mps,intent.descent_rate_mps)==(climb,hold,2.54)


def test_share_carries_native_attitude_and_velocity_and_place_validates_channels():
    captured={}
    class Day:
        def place_manual(self,id,**pose):captured.update(pose);return True
    sample={'position':{'latitude':37.,'longitude':127.,'altitude_m':100.},'airborne':True,'pitch_deg':7.,'roll_deg':-8.,'tilt_deg':25.,'rotor_radps':350.,'velocity_ned_mps':[20.,3.,-2.],'control_surface_deg':[1.,2.,3.,4.]}
    assert _share(Day(),'A',sample,.06)
    assert captured['telemetry']['velocity_ned_mps']==[20.,3.,-2.]
    engine=engine_of(row('F','A','VP1','VP2','06:30:00'));a=engine.aircraft['A'];manual_takeover.hand_over(engine,'A')
    assert manual_takeover.place(engine,'A',**captured)
    assert a.telemetry['roll_deg']==-8.
    assert a.telemetry['velocity_ned_mps']==(20.,3.,-2.)
    manual_takeover.place(engine,'A',latitude=37,longitude=127,altitude=100,telemetry={'roll_deg':float('nan'),'velocity_ned_mps':[1,float('inf'),0],'route_target_index':900})
    assert a.telemetry['roll_deg']==-8 and a.telemetry['velocity_ned_mps']==(20.,3.,-2.)
    assert 'route_target_index' not in a.telemetry
