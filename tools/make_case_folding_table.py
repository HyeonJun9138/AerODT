"""Write the table of foundation/src/text/case_folding.cpp from the Unicode data of this Python.

python tools/make_case_folding_table.py
"""
from pathlib import Path
import unicodedata

TARGET = Path(__file__).resolve().parents[1] / 'foundation/src/text/case_folding_table.hpp'
HEAD = '''// Made by tools/make_case_folding_table.py from Unicode {version}. Do not edit.
#pragma once

#include <array>
#include <cstdint>

namespace aerodt::foundation::text {{

// Every `step`-th letter from `first` to `last` folds to the one `shift` places further on.
struct ShiftedLetters {{
  char32_t first;
  char32_t last;
  char32_t step;
  std::int32_t shift;
}};
// A letter that folds to two or three; zeros fill the rest.
struct SpelledOutLetter {{
  char32_t first;
  std::array<char32_t, 3> letters;
}};

'''


def runs_of(shifts):
    """(first, last, step, shift) for letters in a row, or every other one, that move by the same distance."""
    runs = []
    for code, shift in shifts:
        if runs and runs[-1][3] == shift:
            first, last, step, _ = runs[-1]
            if (first == last and code - last in (1, 2)) or (first != last and code - last == step):
                runs[-1] = first, code, code - last, shift
                continue
        runs.append((code, code, 1, shift))
    return runs


def rows(pieces):
    line, lines = '   ', []
    for piece in pieces:
        if len(line) + len(piece) + 2 > 126:
            lines.append(line)
            line = '   '
        line += f' {piece},'
    return '\n'.join((*lines, line))


def main():
    folded = [(code, chr(code).casefold()) for code in range(0x110000) if chr(code).casefold() != chr(code)]
    runs = runs_of([(code, ord(text) - code) for code, text in folded if len(text) == 1])
    spelled = [(code, [*map(ord, text), 0, 0][:3]) for code, text in folded if len(text) > 1]
    text = HEAD.format(version=unicodedata.unidata_version)
    text += ('inline constexpr ShiftedLetters kShifted[] = {\n'
             + rows(f'{{{first:#x}, {last:#x}, {step}, {shift}}}' for first, last, step, shift in runs) + '\n};\n\n')
    text += ('inline constexpr SpelledOutLetter kSpelledOut[] = {\n'
             + rows(f'{{{code:#x}, {{{", ".join(f"{part:#x}" for part in parts)}}}}}' for code, parts in spelled) + '\n};\n\n')
    TARGET.write_text(text + '}  // namespace aerodt::foundation::text\n', encoding='utf-8', newline='\n')
    print(TARGET)


if __name__ == '__main__':
    main()
