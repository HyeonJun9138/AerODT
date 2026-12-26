"""Write the tables of foundation/src/text/unicode_text_tables.cpp from the Unicode data of this Python.

python tools/make_unicode_tables.py
"""
from pathlib import Path
import unicodedata

TARGET = Path(__file__).resolve().parents[1] / 'foundation/src/text/unicode_text_tables.cpp'
HEAD = '''// Made by tools/make_unicode_tables.py from Unicode {version}. Do not edit.
#include "unicode_text_tables.hpp"

namespace aerodt::foundation::text::tables {{

'''


def bounds(holds):
    """Where the answer changes, from the first character that has the property on."""
    found, inside = [], False
    for code in range(0x110000):
        if holds(chr(code)) != inside:
            found.append(code)
            inside = not inside
    return found


def is_numeral(character):
    """A number that is neither a letter nor one of ten digits, such as ² or ½."""
    return character.isalnum() and not character.isalpha() and not character.isdecimal()


def rows(numbers):
    line, lines = ' ', []
    for number in numbers:
        piece = f' {number:#x},'
        if len(line) + len(piece) > 126:
            lines.append(line)
            line = ' '
        line += piece
    return '\n'.join((*lines, line))


def main():
    zeros = [code for code in range(0x110000) if unicodedata.decimal(chr(code), None) == 0]
    text = HEAD.format(version=unicodedata.unidata_version)
    for name, numbers in (('kLetterBounds', bounds(str.isalpha)), ('kNumeralBounds', bounds(is_numeral)), ('kPrintableBounds', bounds(str.isprintable)),
                          ('kZeroDigits', zeros)):
        text += (f'constexpr char32_t {name}Values[] = {{\n{rows(numbers)}\n}};\n'
                 f'const std::span<const char32_t> {name}{{{name}Values}};\n\n')
    TARGET.write_text(text + '}  // namespace aerodt::foundation::text::tables\n', encoding='utf-8', newline='\n')
    print(TARGET)


if __name__ == '__main__':
    main()
