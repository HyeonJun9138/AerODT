"""Isolated native motion: yielding follower exits, then paused leader resumes."""
import math

import pytest

from communication.python.native_pilot import NativePilotLibrary
from engine.simulation.scenario_engine import Phase, Route
from engine.simulation.holding_queue import relative
from solutions.aam.integrated_operations.mission.scenario_pilots import FlightPilot
from test_paused_queue_escape import stopped_leader, point


@pytest.mark.parametrize('reverse', [False, True])
def test_native_follower_vacates_future_corridor_before_leader_resumes_without_infringement(reverse, record_property):
    try:
        lib = NativePilotLibrary()
    except (OSError, RuntimeError, ValueError):
        pytest.skip('native pilot library unavailable')
    q, initial = stopped_leader()
    rejoin, escape = point(1000, 0), point(200, 200)
    q.reservations['A']['rejoin'] = rejoin
    q.reservations['B']['rejoin'] = rejoin
    pilots, observations = {}, []

    def observation(key, s):
        v = s['velocity_ned_mps']
        return dict(owner=key, position=(s['latitude_deg'],s['longitude_deg'],s['altitude_m']),
                    velocity=(v[0],v[1],-v[2]))

    try:
        if reverse:
            initial.reverse()
        for o in initial:
            key=o['owner']; stop=o['position']; ground=(*stop[:2],stop[2]-30)
            away=point(1500, 0); landed=(*away[:2],away[2]-30)
            route=Route(key,[Phase('takeoff','up',[ground,stop],30,8),
                Phase('descent','merge',[stop,rejoin,away],200,8),
                Phase('landing','land',[away,landed],30,1.2)],{}, {})
            pilot=FlightPilot(lib,route,0); pilots[key]=pilot
            for _ in range(600):
                s=pilot.advance(.25)
                if s['guidance']['waypoint_index']>=1:
                    break
            else:
                raise AssertionError('initial ascent did not complete')
            for _ in range(160):
                s=pilot.advance(.25,stop)
            observations.append(observation(key,s))
        resumed=None; exited=None; minimum_normalized=math.inf
        for step in range(1600):
            commands={}
            for o in observations:
                key=o['owner']; r=q.reservations[key]
                target=rejoin if key=='A' else escape
                clear=q.transfer_clear(key,o['position'],target,observations,120,45,35)
                if key=='A':
                    if clear:
                        r.pop('return_hold',None)
                        if resumed is None:
                            resumed=step*.25
                        command=rejoin
                    else:
                        command=r.setdefault('return_hold',o['position'])
                else:
                    command=escape if clear else o['position']
                    r['state']='moving' if clear else 'blocked'
                    gap=relative(o['position'],escape)
                    if math.hypot(*gap[:2])<8 and math.hypot(*o['velocity'][:2])<1:
                        r['state']='holding'
                        if exited is None:
                            exited=step*.25
                r['movement_target']=command
                commands[key]=command
            observations=[observation(o['owner'],pilots[o['owner']].advance(.25,commands[o['owner']]))
                          for o in observations]
            gap=relative(observations[0]['position'],observations[1]['position'])
            minimum_normalized=min(minimum_normalized,max(math.hypot(*gap[:2])/120,abs(gap[2])/45))
            leader=next(o for o in observations if o['owner']=='A')
            delta=relative(leader['position'],rejoin)
            if math.hypot(*delta[:2])<8 and abs(delta[2])<3 and exited is not None:
                break
        record_property('leader_resumed_s',resumed)
        record_property('follower_settled_s',exited)
        record_property('leader_rejoined_s',step*.25)
        record_property('minimum_normalized_separation',minimum_normalized)
        assert resumed is not None and resumed<120, 'leader remained locked by the follower'
        assert exited is not None and exited<120, 'follower could not leave the future corridor'
        assert step*.25<300, 'leader did not reach its merge after the escape'
        assert minimum_normalized>1, 'native pair entered the protected volume'
    finally:
        for pilot in pilots.values():
            pilot.close()
