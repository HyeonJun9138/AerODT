"""A search without regard to capital letters finds in C++ what it finds with Python's str.casefold."""
import random
import sys

from foundation.native import load

native = load('case_folding_checks')


def coded(text):
    return text.encode('utf-8', 'surrogatepass')


def test_every_character():
    for code in range(sys.maxunicode + 1):
        assert native.case_folded(coded(chr(code))) == coded(chr(code).casefold()), hex(code)


def test_words_of_many_scripts():
    rng = random.Random(3)
    letters = 'AZaz09-_ \x00잠실ÄßẞİıſŒΑΩςσАЯԱևႠᏸꭰﬀﬃὨᾯÅÅ\ud800\udfff𐐀🛩'
    for _ in range(40000):
        text = ''.join(rng.choice(letters) for _ in range(rng.randrange(12)))
        assert native.case_folded(coded(text)) == coded(text.casefold()), ascii(text)
