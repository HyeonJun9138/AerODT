"""Actual heavy manual runtime: limits, hold, raised-deck contact and AP continuity."""
import math
from pathlib import Path
import pytest
from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import model_folder
from communication.python.native_pilot import NativePilotLibrary
import json

ROOT=Path(__file__).resolve().parents[2]
LIB=model_folder()/'aerodt_uam_manual_conventional1600.dll'


def test_deployed_defaults_select_the_same_operational_package(monkeypatch):
    monkeypatch.delenv('AERODT_UAM_MANUAL_LIBRARY', raising=False)
    monkeypatch.delenv('AERODT_UAM_PILOT_LIBRARY', raising=False)
    manifest=json.loads((ROOT/'models/packages/vehicles/air/tiltrotor_uam/conventional1600/0.1.0/manifest.json').read_text())
    manual=ManualRuntime()
    pilot=NativePilotLibrary().create([(0,0,-30,2,0,8),(1000,0,-30,55,1,100),(1000,0,0,2,0,8)],0,0)
    try:
        manual.step(.1,steps=1)
        pilot.advance(.004)
        for observation in [manual.actuator_observation(),pilot.actuator_observation()]:
            assert observation['package_id']==manifest['package_id']
            assert observation['airframe']==manifest['airframe']
            assert observation['mass_kg']==1600
            assert len(observation['rotors'])==manifest['rotor_count']==4
            assert len(observation['tilts'])==manifest['tilt_count']==4
    finally:manual.close();pilot.close()


def fly(m,seconds,**command):
    states=[m.step(steps=25,**command) for _ in range(round(seconds*10))]
    assert all(math.isfinite(v) for s in states for v in s)
    return states


def test_same_1600kg_four_tilt_model_and_fine_vertical_control():
    m=ManualRuntime(path=LIB)
    try:
        idle=fly(m,3,throttle=.1)[-1]
        assert idle[12] and abs(idle[3])<.01
        up=fly(m,25,throttle=.13)[-1]
        observation=m.actuator_observation()
        assert observation['mass_kg']==1600 and len(observation['tilts'])==4
        assert observation['package_id'].endswith('conventional1600')
        assert abs(up[6]+.8)<.04 and not up[12]
        held=fly(m,20,throttle=.1)
        assert max(abs(s[3]-up[3]) for s in held)<1
        assert abs(held[-1][6])<.005 and abs(m.collective()-.625)<.002
        for _ in range(500):
            s=m.step(.07,steps=25)
            if s[12]:break
        assert s[12] and abs(s[3])<.01
        assert fly(m,15,throttle=.13)[-1][3]<-8
    finally:m.close()


def test_raised_deck_landing_remains_native_contact():
    m=ManualRuntime(path=LIB)
    try:
        m.surface(100)
        m.deck([[-100,-100],[100,-100],[100,100],[-100,100]],0)
        fly(m,20,throttle=.13)
        for _ in range(500):
            s=m.step(.07,steps=25)
            if s[12]:break
        assert s[12] and abs(s[3])<.01
    finally:m.close()


def test_zero_cutoff_and_batching_leave_physics_authoritative():
    a=ManualRuntime(path=LIB);b=ManualRuntime(path=LIB)
    try:
        for _ in range(100):
            sa=a.step(.13,steps=25)
            for _ in range(25):sb=b.step(.13,steps=1)
        assert sa==sb
        stopped=fly(a,4,throttle=0)[-1]
        assert a.collective()==0
        assert stopped[12] or stopped[6]>1
    finally:a.close();b.close()


def test_wing_ap_engage_disengage_preserves_state_and_respects_model_speed():
    m=ManualRuntime(path=LIB)
    try:
        fly(m,45,throttle=.13);fly(m,20,throttle=.1)
        before=fly(m,100,throttle=1,wing=True)[-1]
        assert before[10]>89 and 54.75<math.hypot(*before[4:6])<55.25
        m.guidance(True,heading=before[7],down=before[3],speed=80)
        assert m.step(1,wing=True,steps=0)==before
        after=fly(m,30,throttle=1,wing=True)[-1]
        # ADR 20261007: the lever uses the package reference, AP uses the plan.
        assert abs(after[3]-before[3])<1 and 79.75<math.hypot(*after[4:6])<80.25
        assert abs(m.actuator_observation()['commanded_speed_mps']-80)<.001
        m.guidance(False)
        assert m.step(1,wing=True,steps=0)==after
        returned=fly(m,100,throttle=.1)[-1]
        assert returned[10]<1 and math.hypot(*returned[4:6])<.25
    finally:m.close()
