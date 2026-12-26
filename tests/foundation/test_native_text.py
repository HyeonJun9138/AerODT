"""Texts, tables of cells and the faults of a JSON text are read in C++ as Python reads them."""
import csv
import io
import json
import random
import sys

import pytest

from foundation.native import load

native = load('text_checks')
checks = load('foundation_checks')


def coded(text):
    return text.encode('utf-8', 'surrogatepass')


def test_every_character():
    for code in range(sys.maxunicode + 1):
        character = chr(code)
        assert native.is_blank(code) == character.isspace(), hex(code)
        assert native.is_letter(code) == character.isalpha(), hex(code)
        assert native.is_printable(code) == character.isprintable(), hex(code)
        assert native.is_letter_or_number(code) == character.isalnum(), hex(code)
        small = character.lower() if character.lower().isascii() else character
        assert native.word_in(coded(character)) == coded(small.strip()), hex(code)



def words(rng, letters, longest=12):
    return ''.join(rng.choice(letters) for _ in range(rng.randrange(longest)))


def test_blanks_at_the_ends_and_quotes():
    rng = random.Random(5)
    letters = ' \t\n\x0b\x1c\x85\xa0\u2003\u3000\u200b\ufeffa가"\'\\\x00\x7f\xad\u0378\ud800\udfff\ue000\U0001f681\U000e0001\r'
    for _ in range(40000):
        text = words(rng, letters)
        assert native.stripped(coded(text)) == coded(text.strip())
        assert native.quoted(coded(text)) == coded(repr(text))
        assert native.character_count(coded(text)) == len(text)


def test_values_as_texts_and_short_numbers():
    for value in (None, True, False, 0, -7, 2.5, 1e22, 1e-7, -0.0, '', "it's", [], [1, 'a', "it's", None, [2.0]], {}, {'가': [True], 'b"': {'c': 'd'}}):
        assert native.loose_text(value).decode() == str(value)
    rng = random.Random(8)
    numbers = [0.0, -0.0, 1e5, 999999.5, 999999.4, 1e6, 1e-4, 9.9999e-5, 4.0, 30, -2000.0, 1e300, float('inf'), float('nan')]
    for number in numbers + [rng.uniform(-1, 1) * 10 ** rng.randrange(-9, 12) for _ in range(20000)]:
        assert native.general(number) == f'{number:g}'


def test_whole_numbers_somebody_wrote():
    rng = random.Random(6)
    letters = '0123456789012345678901234567890123456789__+- \t\x1c\x1f\x85\u2009\u0660\u0669\u0967\uff19\U0001d7ce\u00b2\u200b.ex\x00'
    known = ['', ' ', '7', '+7', '-0', '1_000', '_1', '1_', '1__0', '\x1c5', '5\x1f', '\u20285', '9' * 4300, '9' * 4301, '0' * 4301, '-9223372036854775808',
             '9223372036854775807', '9223372036854775808', '-9223372036854775809', '0x10', '1e3', '12 3', '\ud8005', '٣٤']
    for text in known + [words(rng, letters) for _ in range(60000)]:
        try:
            expected = max(-2 ** 63, min(2 ** 63 - 1, int(text)))
        except ValueError:
            expected = None
        assert native.whole_number(coded(text)) == expected, ascii(text)


def rows_of(text):
    try:
        return list(csv.reader(io.StringIO(text)))
    except csv.Error as error:
        return str(error)


def native_rows_of(text):
    try:
        return native.csv_rows(text)
    except RuntimeError as error:
        return str(error)


def test_reading_a_table():
    rng = random.Random(7)
    known = ['', '\n', '\r', '\r\n\r\n', 'a\rb', 'a\r\r\n', '"a\r\nb"\r\n', '"a"b"c",d', 'a"b"', '"', '","', 'a,', '"a\n', '"a""', '"a"\rb', 'a,b\r,c',
             'x' * 131072, 'x' * 131073, '"' + '가' * 131072 + '"', '가' * 131073 + ',1']
    for text in known + [words(rng, '"",,\n\n\r a가\x00', 20) for _ in range(60000)]:
        assert native_rows_of(text) == rows_of(text), ascii(text[:60])


@pytest.mark.parametrize('line_end', ['\n', '\r\n'])
def test_writing_a_table(line_end):
    rng = random.Random(8)
    for _ in range(20000):
        rows = [[words(rng, '",\n\r a가\x00;', 5) for _ in range(rng.randrange(4))] for _ in range(rng.randrange(1, 4))]
        out = io.StringIO(newline='')
        csv.writer(out, lineterminator=line_end).writerows(rows)
        assert native.csv_text(rows, line_end) == out.getvalue()


def json_answer(loads, text):
    try:
        return repr(loads(text))
    except ValueError as error:
        return str(error)


def test_the_faults_of_a_json_text():
    """The same words and the same place, counted in characters: they are shown to the person whose file it is."""
    rng = random.Random(9)
    known = ['', ' ', '[1,]', '[1 2]', '{"a"}', '{"a":1,}', '{a:1}', '["a\nb"]', '["\\x"]', '["\\u12"]', '["\\ud800\\u00zz"]', '["\\ud83d\\ude81"]', '[01]', '[1.]',
             '[-]', '"가\\', '"가', '[1e5, 1e]', 'nul', '[NaN,Infinity,-Infinity]', '-Infinit', '\n\n  가', '[1' + '0' * 4300 + ']', '{"a":1}{', '\x0b1']
    letters = '[]{}",:\\u0041bfnrt/ \t\n\r-+.0129eEtruefalsnNaIityd8가\x00\x1f\U0001f681\u00a0\''
    texts = list(known)
    for _ in range(60000):
        text = rng.choice(['["a","b"]', '{"a":[1,2.5e3],"b":null}', '["가\\u0041\\ud83d\\ude81",true]', '[-0.5, 1e999, 12345678901]', words(rng, letters)])
        for _ in range(rng.randrange(1, 4)):
            at = rng.randrange(len(text) + 1)
            text = text[:at] + rng.choice(letters) + text[at + rng.randrange(2):]
        texts.append(text)
    for text in texts:
        assert json_answer(checks.loads, text) == json_answer(json.loads, text), ascii(text)
