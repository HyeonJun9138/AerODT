"""Any result as nested tuples that compare exactly: types, order, every bit of a float."""
import dataclasses
import enum
import functools
import importlib.util
import math
from pathlib import Path
import re
import struct
from collections import deque

_NAN = struct.pack('<d', math.nan)
_ESCAPED = re.compile(r'\\u([0-9a-f]{4})')


def plain(value, _seen=()):
    kind = type(value)
    if value is None or kind in (bool, int, str, bytes):
        return value
    if isinstance(value, enum.Enum):
        return ('enum', kind.__name__, value.name)
    if isinstance(value, float) and kind.__module__ != 'numpy':
        return ('float', 'nan') if math.isnan(value) else ('float', value.hex())
    if kind.__module__ == 'numpy':
        import numpy
        if kind is numpy.ndarray:
            if value.dtype == object:
                return ('ndarray', 'object', value.shape, plain(value.tolist(), _seen))
            return ('ndarray', str(value.dtype), value.shape, numpy.ascontiguousarray(value).tobytes())
        return ('numpy', kind.__name__, plain(value.item()))
    if id(value) in _seen:
        return ('seen', kind.__name__)
    seen = (*_seen, id(value))
    if isinstance(value, tuple):
        name = ('namedtuple', kind.__name__) if hasattr(value, '_fields') else ('tuple',)
        return (*name, *(plain(item, seen) for item in value))
    if isinstance(value, list):
        return ('list', *(plain(item, seen) for item in value))
    if isinstance(value, deque):
        return ('deque', *(plain(item, seen) for item in value))
    if isinstance(value, dict):
        return ('dict', *((plain(key, seen), plain(item, seen)) for key, item in value.items()))
    if isinstance(value, (set, frozenset)):
        return ('set', *sorted((plain(item, seen) for item in value), key=repr))
    if dataclasses.is_dataclass(value):
        return ('object', kind.__name__, *((field.name, plain(getattr(value, field.name), seen))
                                           for field in dataclasses.fields(value)))
    if hasattr(value, '__dict__'):
        return ('object', kind.__name__, *((name, plain(item, seen)) for name, item in sorted(vars(value).items())))
    return ('repr', kind.__name__, repr(value))


def kept(value, _seen=None):
    """An argument of a real call as built-in values only, so that either side can read it.

    An object becomes ('kept', 'module:Class', {attribute: value}); see rebuild().
    """
    kind = type(value)
    if value is None or kind in (bool, int, float, str, bytes):
        return value
    seen = _seen or ()
    if id(value) in seen:
        return ('kept', 'seen', {})
    seen = (*seen, id(value))
    if kind is list:
        return [kept(item, seen) for item in value]
    if kind is tuple:
        return tuple(kept(item, seen) for item in value)
    if kind is dict:
        return {kept(key, seen): kept(item, seen) for key, item in value.items()}
    if kind in (set, frozenset):
        return kind(kept(item, seen) for item in value)
    path = f'{kind.__module__}:{kind.__qualname__}'
    if hasattr(value, '_fields') and isinstance(value, tuple):
        return ('kept', path, {name: kept(getattr(value, name), seen) for name in value._fields})
    if kind.__module__ == 'numpy':
        return value
    if isinstance(value, enum.Enum):
        return ('kept', path, {'name': value.name})
    if callable(value) and hasattr(value, '__name__'):
        return ('kept', 'callable', {'name': value.__name__})
    names = [name for cls in kind.__mro__ for name in ([cls.__dict__['__slots__']] if isinstance(cls.__dict__.get('__slots__'), str)
                                                       else cls.__dict__.get('__slots__', ()))]
    fields = {name: getattr(value, name) for name in names if name not in ('__weakref__', '__dict__') and hasattr(value, name)}
    fields.update(getattr(value, '__dict__', {}))
    return ('kept', path, {name: kept(item, seen) for name, item in fields.items()})


def rebuild(value, **make):
    """The arguments again. Dataclasses, named tuples and enums are made with their class; any other object
    with the function given for its class name: rebuild(args, TrafficAwareness=lambda fields: ...)."""
    if type(value) is tuple and len(value) == 3 and value[0] == 'kept' and isinstance(value[2], dict):
        fields = {name: rebuild(item, **make) for name, item in value[2].items()}
        module, _, name = value[1].partition(':')
        if name.split('.')[-1] in make:
            return make[name.split('.')[-1]](fields)
        import importlib
        holder = importlib.import_module(module)
        for part in name.split('.'):
            holder = getattr(holder, part)
        if set(fields) == {'name'} and isinstance(holder, type) and issubclass(holder, enum.Enum):
            return holder[fields['name']]
        if dataclasses.is_dataclass(holder):
            allowed = {field.name for field in dataclasses.fields(holder) if field.init}
            return holder(**{name: item for name, item in fields.items() if name in allowed})
        return holder(**fields)
    if type(value) in (list, tuple, set, frozenset):
        return type(value)(rebuild(item, **make) for item in value)
    if type(value) is dict:
        return {rebuild(key, **make): rebuild(item, **make) for key, item in value.items()}
    return value


def readable(value):
    """The same nested value for a person: floats as Python writes them."""
    if isinstance(value, tuple):
        if value[:1] == ('float',):
            return repr(float.fromhex(value[1])) if value[1] != 'nan' else 'nan'
        if value and value[0] in ('list', 'tuple', 'deque', 'set'):
            left, right = {'list': '[]', 'tuple': '()', 'deque': '<>', 'set': '{}'}[value[0]]
            return left + ', '.join(map(readable, value[1:])) + right
        if value and value[0] == 'dict':
            return '{' + ', '.join(f'{readable(k)}: {readable(v)}' for k, v in value[1:]) + '}'
        return '(' + ', '.join(map(readable, value)) + ')'
    return repr(value)


def by_value(value):
    """0 and 0.0 are the same number: a typed field is always one or the other."""
    if type(value) is tuple:
        if value[:1] == ('float',) and value[1] != 'nan':
            number = float.fromhex(value[1])
            return int(number) if number == number // 1 and abs(number) < 2.**53 else value
        return tuple(map(by_value, value))
    return value


def with_commas(value):
    """Changed on purpose: the texts for the user have a comma where the reference had a middle dot (the walker's wording.py knows every such text)."""
    if type(value) is str:
        if '\\u' in value:  # JSON written with escapes
            value = _ESCAPED.sub(lambda found: chr(int(found[1], 16)), value)
        return as_now(value) if '\u00b7' in value else value
    return tuple(map(with_commas, value)) if type(value) is tuple else value


@functools.cache
def wording():
    path = Path(__file__).resolve().parents[2] / 'tools/web_visualization/all_screens/wording.py'
    spec = importlib.util.spec_from_file_location('aerodt_wording', path)
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    return helper


@functools.cache
def as_now(text):
    return wording().as_now(text)


def differences(old, new, path='', limit=12, *, order=True):
    """Where two plain values differ, as lines of text."""
    found = []

    def walk(a, b, where):
        if len(found) >= limit or a == b and repr(a) == repr(b):  # True == 1
            return
        if isinstance(a, tuple) and isinstance(b, tuple) and a and b and a[0] == b[0]:
            if a[0] == 'dict':
                left, right = dict(a[1:]), dict(b[1:])
                for key in left:
                    if key not in right:
                        found.append(f'{where}[{readable(key)}]: only in the reference = {readable(left[key])[:160]}')
                    else:
                        walk(left[key], right[key], f'{where}[{readable(key)}]')
                found.extend(f'{where}[{readable(key)}]: only in the new one = {readable(right[key])[:160]}'
                             for key in right if key not in left)
                if order and set(left) == set(right) and list(left) != list(right):
                    found.append(f'{where}: key order {[readable(k) for k in left][:12]} became {[readable(k) for k in right][:12]}')
                return
            if a[0] == 'object' and a[1] == b[1]:
                walk(('dict', *a[2:]), ('dict', *b[2:]), where)
                return
            if a[0] in ('list', 'tuple', 'deque', 'namedtuple'):
                if len(a) != len(b):
                    found.append(f'{where}: length {len(a) - 1} became {len(b) - 1}')
                for index, (x, y) in enumerate(zip(a[1:], b[1:])):
                    walk(x, y, f'{where}[{index}]')
                return
        found.append(f'{where or "result"}: {readable(a)[:200]} became {readable(b)[:200]}')

    walk(old, new, path)
    return found[:limit]


def turning_point(ask, low, high):
    """Where between two numbers the answer changes, to the last bit: (first answer, the next one, the last number that gives the first).
    A yes or no hides the arithmetic behind it, this number shows it. Only the answer when both ends give the same."""
    first = ask(low)
    if ask(high) == first:
        return first
    while True:
        middle = (low+high)/2
        if middle in (low, high):
            return first, ask(high), low
        if ask(middle) == first:
            low = middle
        else:
            high = middle
