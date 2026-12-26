"""Tables as text: the C++ reader against Python's own."""
import csv
import io
import random
import sys

import pytest

from foundation.native import load

native = load("text_checks")


def rows_of(data):
    return list(csv.reader(io.TextIOWrapper(io.BytesIO(data), encoding="utf-8-sig")))


def test_any_text_gives_the_rows_of_the_csv_module():
    rng = random.Random(4)
    letters = (",", ",", ",", '"', '"', '""', "\n", "\n", "\r\n", "\r", " ", "a", "12.5", "é", "한", "\ufeff", "\t", "\x85", "\u2028", "\0")
    for _ in range(20000):
        data = "".join(rng.choices(letters, k=rng.randint(0, 14))).encode()
        assert native.read_csv(data) == rows_of(data), data


def test_quotes_hold_commas_line_ends_and_quotes():
    assert native.read_csv(b'\xef\xbb\xbfname,"a, b"\r\n"two\r\nlines","say ""so"""\r\n\r\nlast') == [
        ["name", "a, b"], ["two\nlines", 'say "so"'], [], ["last"]]
    assert native.read_csv(b'never "closed" here,"and\nthis') == [['never "closed" here', "and\nthis"]]
    assert native.read_csv(b"") == []


def test_a_cell_as_long_as_the_csv_module_refuses():
    longest = csv.field_size_limit()
    assert native.read_csv(b"x" * longest) == [["x" * longest]]
    with pytest.raises(RuntimeError, match="field larger than field limit"):
        native.read_csv(b"x" * (longest + 1))


def test_white_space_of_every_script_is_stripped():
    spaces = [chr(code) for code in range(sys.maxunicode + 1) if chr(code).isspace()]
    assert len(spaces) == 29
    for space in spaces:
        assert native.stripped(f"{space}{space}a{space}b {space}").decode() == f"a{space}b"
    rng = random.Random(5)
    for _ in range(5000):
        text = "".join(rng.choices((*spaces, "a", "é", "\u200b", "\x1b"), k=rng.randint(0, 6)))
        assert native.stripped(text).decode() == text.strip()
