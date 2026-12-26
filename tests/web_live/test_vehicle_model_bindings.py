"""Model choice persists through planning, dispatch, forecasts and handovers."""
import copy
from types import SimpleNamespace
import pytest

from models import vehicle_flight_models as models
from engine.simulation.scenario_engine import Route, Phase
from solutions.aam.integrated_operations.mission.scenario_pilots import FlightPilot, ScenarioPilots
from tests.web_live.test_flight_plan import plan, options


def route(identifier):
    return Route(identifier, [
        Phase('takeoff','up',[(37.,127.,0.),(37.,127.,40.)],20,2,{}),
        Phase('cruise','fly',[(37.,127.,40.),(37.03,127.,40.)],60,90,{}),
        Phase('landing','down',[(37.03,127.,40.),(37.03,127.,0.)],20,2,{})
    ], {}, {}, identifier)


# Each offered aircraft flies the dynamics of its own shape class (ADR 20261125_amvlab_eight_tilt):
# own packages for Joby and AMVLab, the closest validated class for the visual-only concepts.
SHAPE_CLASSES={
    'projectairsim_airtaxi':('quad_tilt1600',4,4),'nasa_tiltwing':('quad_tilt1600',4,4),
    # KP-2A flies the FastPhysics extract of its VDT airframe (ADR 20261214_kp2a_dynamics_tiers).
    'kp2a':('kp2a_tilt',4,2),'kp2a_skid':('kp2a_tilt',4,2),
    'x_57':('front_tilt1600',4,2),'nasa_lift_cruise':('front_tilt1600',4,2),
    'joby_s4':('joby_tilt6',6,6),'nasa_multi_tiltrotor':('joby_tilt6',6,6),
    'nasa_tiltduct_direct':('joby_tilt6',6,6),'nasa_tiltduct_cross':('joby_tilt6',6,6),
    'amvlab_evtol':('amvlab_tilt8',8,8),
    # Rotorcraft without a wing: no UAM-scale rotorcraft class yet, so the shared quad remains.
    'nasa_quadrotor_collflap':('quad_tilt1600',4,4),'nasa_quadrotor_rpm':('quad_tilt1600',4,4),
    'nasa_side_by_side':('quad_tilt1600',4,4),'nasa_qsmr':('quad_tilt1600',4,4)}


def test_registry_covers_every_offered_aircraft_and_has_no_unknown_fallback():
    offered=[item['id'] for item in options()['visual_models']]
    assert set(offered)==set(SHAPE_CLASSES)
    for item in options()['visual_models']:
        selected=models.for_aircraft(item['id'])
        assert item['flight_model']==selected.reference()
        assert (selected.id,selected.rotor_count,selected.tilt_count)==SHAPE_CLASSES[item['id']]
    assert models.for_aircraft('amvlab_evtol').mass_kg==3200
    with pytest.raises(ValueError,match='no dynamics/controller binding'):
        models.for_aircraft('future_unregistered_aircraft')


def test_saved_plan_cannot_silently_change_model_or_envelope():
    saved=plan(visual_asset_id='kp2a')
    assert models.for_plan(saved).id=='kp2a_tilt'
    for field,value in [('id','quad_tilt1600'),('package_version','99')]:
        changed=copy.deepcopy(saved);changed['aircraft']['flight_model'][field]=value
        with pytest.raises(ValueError,match='flight_model'):models.for_plan(changed)


def test_joby_uses_new_model_unless_an_existing_plan_pins_the_original_quad():
    current=plan(visual_asset_id='joby_s4',passengers=2)
    assert models.for_plan(current).id=='joby_tilt6'
    historical=copy.deepcopy(current)
    historical['aircraft']['flight_model']=models.model('quad_tilt1600').reference()
    assert models.for_plan(historical).id=='quad_tilt1600'
    historical['aircraft']['flight_model']['package_version']='unregistered'
    with pytest.raises(ValueError,match='flight_model'):
        models.for_plan(historical)
    current['aircraft'].pop('flight_model')
    assert models.for_plan(current).id=='joby_tilt6'


def test_rebound_aircraft_keep_a_plan_that_pinned_the_shared_quad():
    for asset in ('amvlab_evtol','x_57','nasa_lift_cruise','nasa_multi_tiltrotor','nasa_tiltduct_direct'):
        current=plan(visual_asset_id=asset,passengers=1)
        assert models.for_plan(current).id==SHAPE_CLASSES[asset][0]
        historical=copy.deepcopy(current)
        historical['aircraft']['flight_model']=models.model('quad_tilt1600').reference()
        assert models.for_plan(historical).id=='quad_tilt1600'
        historical['aircraft']['flight_model']=models.model('front_tilt1600' if asset=='amvlab_evtol' else 'amvlab_tilt8').reference()
        with pytest.raises(ValueError,match='flight_model'):
            models.for_plan(historical)


def test_identical_forecast_geometry_is_separated_by_physics_and_controller():
    a,b=route('quad_tilt1600'),route('front_tilt1600')
    joby=route('joby_tilt6')
    pilots=ScenarioPilots(object())
    first=pilots.estimate_to_entry(a,0)
    assert pilots.cached_entry_estimate(b,0) is None and pilots.cached_entry_estimate(joby,0) is None
    assert pilots.cached_entry_estimate(route('quad_tilt1600'),0)==first


def test_dispatch_uses_selected_model_but_operating_speed_is_not_clipped():
    seen=[]
    class Libraries:
        def for_model(self, identifier):
            def create(points,*args):
                seen.append((identifier,points))
                return SimpleNamespace()
            return SimpleNamespace(create=create)
    a=FlightPilot(Libraries(),route('quad_tilt1600'),0)
    b=FlightPilot(Libraries(),route('front_tilt1600'),0)
    c=FlightPilot(Libraries(),route('joby_tilt6'),0)
    assert [(identifier,max(p[3] for p in points)) for identifier,points in seen]==[
        ('quad_tilt1600',90),('front_tilt1600',90),('joby_tilt6',90)]
    assert b.prediction_policy['max_speed_mps']==90
    assert c.prediction_policy['max_speed_mps']==90
    with pytest.raises(ValueError,match='cannot change'):b.replace_arrival(route('quad_tilt1600'))


def test_an_arrival_that_is_refused_leaves_the_speed_of_the_flight_as_it_was():
    class Libraries:
        def for_model(self,identifier):
            return SimpleNamespace(create=lambda points,*args:SimpleNamespace(guidance_status=lambda:{'waypoint_index':0},replace_arrival=lambda *given:False))
    flight=FlightPilot(Libraries(),route('front_tilt1600'),0)
    slower=Route('slower',[Phase(p.stage,p.label,[(a+.001,b,c) for a,b,c in p.points] if p.stage=='landing' else p.points,p.duration_s,
                                 min(p.speed_mps,30),{}) for p in route('front_tilt1600').phases]+[Phase('gate_in','in',[(37.031,127.,0.),(37.032,127.,0.)],20,2,{})],
                 {},{},'front_tilt1600')
    assert not flight.replace_arrival(slower)
    assert flight.prediction_policy['max_speed_mps']==90


def test_missing_model_artifact_fails_without_other_model_fallback(tmp_path,monkeypatch):
    from communication.python.native_model_artifacts import artifact_path
    monkeypatch.setenv('AERODT_NATIVE_MODEL_DIRECTORY',str(tmp_path))
    (tmp_path/'aerodt_uam_pilot_conventional1600.dll').touch()
    with pytest.raises(ValueError,match='front_tiltrotor_operational'):
        artifact_path('pilot','front_tiltrotor_operational')


def test_manual_factory_uses_the_same_pinned_package(monkeypatch):
    from solutions.aam.integrated_operations.mission import vehicle_execution
    used=[]
    monkeypatch.setattr(vehicle_execution,'_manual_path',lambda binding,root: ('manual',binding.package.native_variant))
    speeds=[]
    def runtime(yaw,path):
        used.append((yaw,path));return SimpleNamespace(operating_speed=speeds.append)
    monkeypatch.setattr(vehicle_execution,'ManualRuntime',runtime)
    for asset in ('kp2a','joby_s4'):
        vehicle_execution.manual_for_plan(25,plan(visual_asset_id=asset,passengers=2))
    assert used==[(25,('manual','kp2a_tiltrotor')),(25,('manual','joby_tiltrotor'))]
    assert speeds==pytest.approx([130*.514444,130*.514444])


def test_old_single_plan_requires_replanning_instead_of_loading_legacy_physics():
    from engine.simulation import native_flight_engine
    saved=plan(visual_asset_id='kp2a');saved['aircraft'].pop('flight_model')
    with pytest.raises(ValueError,match='flight_model:'):
        native_flight_engine.run(saved)


def test_models_are_loaded_from_one_folder(tmp_path,monkeypatch):
    import os
    from communication.python.native_model_artifacts import artifact_path,model_folder
    monkeypatch.delenv('AERODT_NATIVE_MODEL_DIRECTORY',raising=False)
    folder=model_folder(tmp_path)
    assert folder==tmp_path/'data/workspace/build/aerodt'/('windows-release' if os.name=='nt' else 'linux-release')/'bin/vehicle_models'
    name='aerodt_uam_pilot_conventional1600.dll' if os.name=='nt' else 'libaerodt_uam_pilot_conventional1600.so'
    for other in (folder.parent,folder/'flight_weather_v1'):
        other.mkdir(parents=True,exist_ok=True);(other/name).touch()
    with pytest.raises(ValueError,match='conventional1600'):artifact_path('pilot','conventional1600',tmp_path)
    (folder/name).touch()
    assert artifact_path('pilot','conventional1600',tmp_path)==folder/name
    monkeypatch.setenv('AERODT_NATIVE_MODEL_DIRECTORY',str(folder.parent))
    assert model_folder(tmp_path)==folder.parent and artifact_path('pilot','conventional1600',tmp_path)==folder.parent/name


def test_explicit_aircraft_identity_selects_model_independently_of_seats():
    from tests.web_live.test_scenario_engine import engine_of,row
    engine=engine_of(row('F1','A1','VP1','VP2','06:31:00',seats=2))
    try:
        same_flight=dict(engine.flights['F1'],asset_id='kp2a')
        assert engine.route(same_flight).flight_model=='kp2a_tilt'
        joby=dict(engine.flights['F1'],asset_id='joby_s4')
        assert engine.route(joby).flight_model=='joby_tilt6'
        assert engine.route(engine.flights['F1']).flight_model=='quad_tilt1600'
        # The operating day's 6-seat class (AMVLab) flies the eight-tilt dynamics of its own airframe,
        # and the 4-seat class (KP-2A) its VDT-derived fleet model.
        six=dict(engine.flights['F1'],asset_id=None,seats=6)
        assert engine.route(six).flight_model=='amvlab_tilt8'
        four=dict(engine.flights['F1'],asset_id=None,seats=4)
        assert engine.route(four).flight_model=='kp2a_tilt'
    finally:engine.close()
