"""Per-step ETA memoization must never cross an observation boundary."""
from engine.simulation.scenario_engine import Aircraft, Phase, Route, ScenarioEngine

def test_eta_reuses_only_identical_inputs_inside_one_step():
    e=ScenarioEngine.bare(policy={'pilot':{'approach_horizontal_speed_mps':10.,'landing_rate_mps':2.5,'descent_rate_mps':2.5,'climb_rate_mps':3.}})
    route=lambda:Route('r',[Phase('landing','down',[(37.,127.,100.),(37.,127.,0.)],30.,1.)],{},{})
    a=Aircraft(dict(aircraft_id='A',seats=4,type_id='t',home='V',stand='G1',flights=['F']))
    a.route=route();a.index=1;a.latitude=37.;a.longitude=127.;a.altitude=100.;a.telemetry={'segment_index':2}
    calls=[]
    e._compute_remaining_native=lambda a:calls.append(a.altitude) or a.altitude
    e._remaining_step_cache={}
    assert e._remaining_native(a)==100.;assert e._remaining_native(a)==100.;assert calls==[100.]
    a.altitude=99.;assert e._remaining_native(a)==99.;assert calls==[100.,99.]
    a.telemetry['segment_index']=3;e._remaining_native(a);assert len(calls)==3
    a.route=route();e._remaining_native(a);assert len(calls)==4
    e.policy['pilot']['descent_rate_mps']=2.;e._remaining_native(a);assert len(calls)==5
    e._remaining_step_cache=None;e._remaining_native(a);e._remaining_native(a);assert len(calls)==7

def test_step_discards_eta_cache_even_when_calculation_fails():
    import pytest
    e=ScenarioEngine.bare()
    def body(now,step):
        assert e._remaining_step_cache=={}
        raise RuntimeError('failed')
    e._step_observations=body
    with pytest.raises(RuntimeError):e._step(10.,.1)
    assert e._remaining_step_cache is None
