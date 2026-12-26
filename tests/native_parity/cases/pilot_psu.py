"""engine/contracts/pilot_psu.py: the letters between a pilot and the traffic manager.

What a constructor says about a missing or unknown argument is Python's own sentence, so only the kind of error is
compared there. A sequence that does not fit into 64 bits is refused now; no program counts that far. A schema version given as
True is version 1 as before, and as_dict() writes that number (it wrote True).
"""
KINDS = ('departure', 'takeoff', 'arrival', 'hold', 'approach', 'landing', 'report_airborne', 'report_landed', 'report_gate',
         'acknowledgement', 'unable')
ANSWERS = ('departure_response', 'takeoff_clearance', 'arrival_sequence', 'hold_directive', 'resume_directive',
           'approach_clearance', 'landing_clearance', 'report_acknowledgement', 'request_refused', 'clearance_amendment',
           'clearance_cancellation', 'traffic_information')
OUTCOMES = ('granted', 'holding', 'hold', 'refused', 'accepted', 'information')
NAMES = ('PilotPsuRequest', 'PilotPsuReport', 'PsuPilotMessage')


def cases(rng, count):
    yield 'vocabulary',
    while True:
        yield rng.choice(NAMES), letter(rng), rng.choice((None, None, None, slip(rng))), rng.random() < .1


def time(rng):
    return rng.choice((0, 24000, 24000.4, -5., rng.uniform(0., 90000.), rng.uniform(0., 90000.), '100', ' 1e3 ', True))


def letter(rng):
    """Every member any of the three can have; each letter takes its own."""
    issued = time(rng)
    return dict(
        message_id=rng.choice(('pilot-1', 'psu-7', '한글')), request_message_id='pilot-1', flight_id=rng.choice(('F1', 'KA 102')),
        aircraft_id='UAM0001', pilot_id='pilot:UAM0001', psu_id='psu:scenario',
        kind=rng.choice(KINDS + ANSWERS), outcome=rng.choice(OUTCOMES), reason=rng.choice(('', '선행 착륙 대기', 'clear')),
        issued_at_s=issued, expires_at_s=rng.choice((issued, float(issued) + 30., float(issued) + 30., time(rng))),
        sequence=rng.choice((1, 2, 40)), eta_s=rng.choice((None, None, time(rng))),
        reference_message_id=rng.choice((None, 'psu-1')), vertiport_id=rng.choice((None, 'VP001')), fato_id=rng.choice((None, 'F1')),
        stand_id=rng.choice((None, 'G3')), schema_version=rng.choice((1, 1, 1, 1, 1.0, 1.0)))


def slip(rng):
    """What a client gets wrong: one or two members at once, which shows the order of the checks."""
    wrong = [('schema_version', rng.choice((2, 0, None, '1'))), ('message_id', rng.choice(('', None))), ('flight_id', ''), ('aircraft_id', ''),
             ('pilot_id', ''), ('psu_id', ''), ('request_message_id', rng.choice(('', None))), ('kind', rng.choice(('', 'land', 'Takeoff'))),
             ('outcome', rng.choice(('', 'yes'))), ('issued_at_s', rng.choice((None, 'soon', float('nan'), float('inf'), []))),
             ('expires_at_s', rng.choice((None, 'soon', float('nan'), float('-inf')))),
             ('sequence', rng.choice((0, -1, True, False, 1.0, 1.5, '1', None))), ('eta_s', rng.choice(('soon', float('nan'), float('inf')))),
             ('message_type', 'pilot_psu_note'), ('direction', 'psu_to_nobody'), ('unknown', 1)]
    return dict(rng.sample(wrong, rng.choice((1, 1, 1, 2, 3))))


def said(call, *arguments, **named):
    try:
        return call(*arguments, **named)
    except TypeError as error:
        return 'TypeError', str(error) if 'float()' in str(error) else ''
    except Exception as error:
        return type(error).__name__, str(error)


def run(case):
    from engine.contracts import pilot_psu as module
    if case[0] == 'vocabulary':
        return vocabulary(module)
    name, given, wrong, positional = case
    kind = getattr(module, name)
    members = MEMBERS[name]
    if given['kind'] not in KINDS_OF[name] and given['sequence'] != 40:  # one in three keeps its wrong kind
        given['kind'] = KINDS_OF[name][len(given['flight_id']) % len(KINDS_OF[name])]
    given = {member: given[member] for member in members}
    if positional:
        return look(module, said(kind, *(given[member] for member in members)), kind)
    given.update({key: value for key, value in (wrong or {}).items() if key in members or key == 'unknown'})
    made = said(kind, **given)
    answer = [look(module, made, kind)]
    for left_out in ('eta_s', 'reference_message_id', 'reason', 'vertiport_id', 'fato_id', 'stand_id', 'schema_version', 'sequence'):
        fewer = {key: value for key, value in given.items() if key != left_out}
        answer.append(shown(said(kind, **fewer)))
    if isinstance(made, tuple):
        return answer
    wire = dict(made.as_dict(), **{key: value for key, value in (wrong or {}).items()})
    return answer, shown(said(kind.from_dict, wire)), shown(said(kind.from_dict, list(wire.items()))), wire


MEMBERS = {
    'PilotPsuRequest': ('message_id', 'flight_id', 'aircraft_id', 'pilot_id', 'psu_id', 'kind', 'issued_at_s', 'sequence', 'eta_s',
                        'schema_version'),
    'PilotPsuReport': ('message_id', 'flight_id', 'aircraft_id', 'pilot_id', 'psu_id', 'kind', 'issued_at_s', 'sequence',
                       'reference_message_id', 'reason', 'schema_version'),
    'PsuPilotMessage': ('message_id', 'request_message_id', 'flight_id', 'aircraft_id', 'psu_id', 'pilot_id', 'kind', 'outcome', 'reason',
                        'issued_at_s', 'expires_at_s', 'sequence', 'vertiport_id', 'fato_id', 'stand_id', 'schema_version'),
}
KINDS_OF = {'PilotPsuRequest': KINDS[:6], 'PilotPsuReport': KINDS[6:], 'PsuPilotMessage': ANSWERS}


def shown(made):
    return made if isinstance(made, tuple) else made.as_dict()


def look(module, made, kind):
    """What the program does with a letter: reads its members, prints it, compares it, sends it."""
    if isinstance(made, tuple):
        return made
    again = kind.from_dict(made.as_dict())
    try:
        made.kind = 'landing'
        frozen = 'written'
    except AttributeError:
        frozen = 'refused'
    return (made.as_dict(), dict(vars(made)), repr(made), again == made, hash(again) == hash(made), again is made, made == made.as_dict(),
            made != again, frozen, {member: getattr(made, member) for member in MEMBERS[type(made).__name__]})


def vocabulary(module):
    named = module.new_message_id('pilot')
    prefix, _, number = named.partition('-')
    kinds = [(kind, outcome, said(module.psu_message_kind, kind, outcome)) for kind in (*KINDS, 'land', None) for outcome in (*OUTCOMES, None, 'x')]
    return (module.SCHEMA_VERSION, module.PILOT_REQUEST_KINDS, module.PILOT_REPORT_KINDS, module.PSU_MESSAGE_KINDS, module.PSU_OUTCOMES,
            prefix, len(number), int(number, 16) > 0, number[12], number[16] in '89ab', number == number.lower(),
            len({module.new_message_id('psu') for _ in range(500)}), kinds)
