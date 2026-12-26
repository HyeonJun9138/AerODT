"""A study of the traffic exchanges rules of a day on the class, before the day is made: every one of them counts, and one that C++ would not ask is refused."""
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

import pytest

from engine.simulation import decision_policy
from engine.simulation.scenario_engine import ScenarioEngine
from foundation.plain import plain
from tests.native_parity.day import compose

ROOT = Path(__file__).resolve().parents[2]
# What the study of landing pads that close, of pilots who break off and of reports that are lost puts in the place of the rules.
RULES = ('_prepare_departure', '_departure_options', '_queue_instruction', '_ensure_arrival_gate', '_active_pad_owner', '_release_pads_by_owner',
         '_meter_arrival_entry')


def day():
    def given(arguments):
        schedule = arguments['schedule']
        names = {row['aircraft_id'] for row in sorted(schedule['aircraft'], key=lambda row: row['first_off_block_s'])[:6]}
        rows = {name: [row for row in schedule[name] if row['aircraft_id'] in names] for name in ('aircraft', 'flights')}
        return {**arguments, 'schedule': {**schedule, **rows}, 'policy': decision_policy.defaults()}
    return compose(ROOT, SimpleNamespace(given=given))


def flown(engine):
    engine.advance_playback(engine.time_s + 1500.)
    told = plain(engine.events), plain(engine.states())
    engine.close()
    return told


def test_rules_exchanged_on_the_class_are_asked_in_every_step(monkeypatch):
    usual = flown(day())
    asked = Counter()

    def counted(name, rule):
        def study(self, *given, **named):
            asked[name] += 1
            return rule(self, *given, **named)
        return study
    for name in RULES:
        monkeypatch.setattr(ScenarioEngine, name, counted(name, getattr(ScenarioEngine, name)))
    engine = day()
    assert set(engine._python_parts()) == set(RULES)
    assert flown(engine) == usual
    assert set(asked) == set(RULES) - {'_queue_instruction', '_meter_arrival_entry'}, 'only a day with pilots queues in the air'


def test_a_rule_of_the_study_decides(monkeypatch):
    def nobody_leaves(self, aircraft, now):
        aircraft.instruction = {'action': 'departure_wait', 'reason': 'closed'}
        self._dispatch_revised(aircraft)
    monkeypatch.setattr(ScenarioEngine, '_prepare_departure', nobody_leaves)
    engine = day()
    engine.advance_playback(engine.time_s + 600.)
    assert not any(aircraft.flight for aircraft in engine.aircraft.values())
    assert any(aircraft.instruction.get('reason') == 'closed' for aircraft in engine.aircraft.values())
    engine.close()


def test_a_rule_that_nothing_would_ask_is_refused(monkeypatch):
    monkeypatch.setattr(ScenarioEngine, '_maybe_depart', lambda self, aircraft, now: None)
    with pytest.raises(AttributeError, match='_maybe_depart cannot be replaced'):
        day()

    class Study(ScenarioEngine):
        def _ground_radius(self, aircraft):
            return 1.
    monkeypatch.undo()
    with pytest.raises(AttributeError, match='_ground_radius cannot be replaced'):
        Study.bare()
