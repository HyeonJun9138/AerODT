#pragma once

// Texts of people and files: names of places, cells of a table.
//
// A text is UTF-8 and a character is one of Unicode. The functions answer as Python's do (str.strip,
// str.isalpha, int, repr), so the same cells count as numbers whatever script their digits are written in, and a
// message quotes a text the same way. A lone surrogate, which a Python text can hold, passes in its three-byte form.
// The counterpart for numbers with a decimal point is RealFromText in records/loose_values.hpp.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace aerodt::foundation::text {

// The character at byte `at`, which moves behind it.
[[nodiscard]] char32_t NextCharacter(std::string_view text, std::size_t& at);
[[nodiscard]] std::size_t CharacterCount(std::string_view text);
// The first `count` characters, or all when there are fewer.
[[nodiscard]] std::string_view FirstCharacters(std::string_view text, std::size_t count);

[[nodiscard]] bool IsBlank(char32_t character);      // white space of any kind (str.isspace)
[[nodiscard]] bool IsLetter(char32_t character);     // a letter of any script (str.isalpha)
[[nodiscard]] bool IsPrintable(char32_t character);  // what `Quoted` shows as it is (str.isprintable)
// The value of a decimal digit of any script, -1 for anything else.
[[nodiscard]] int DigitValue(char32_t character);
[[nodiscard]] bool IsLetterOrNumber(char32_t character);  // digits, but also "²" and "½" (str.isalnum)

// Without the blanks at both ends.
[[nodiscard]] std::string_view Stripped(std::string_view text);

// The text as far as it can be a word of the program, which are all in small ASCII letters: without the blanks around it and
// with A to Z in small letters. Of all other characters only the Kelvin sign has a small letter among those (str.lower).
[[nodiscard]] std::string WordIn(std::string_view text);

// The text of a number in ASCII: digits of every script as 0 to 9, without the blanks around it and without single
// underscores between digits. A character that no number has becomes a question mark. Nothing when an underscore stands
// anywhere else.
[[nodiscard]] std::optional<std::string> NumberText(std::string_view text);

// The whole number the text says, or nothing: blanks around it, a sign, digits of any script, single underscores between
// digits. A number too large for 64 bits answers the largest or the smallest there is.
[[nodiscard]] std::optional<std::int64_t> WholeNumberIn(std::string_view text);

// The text in single quotes (double ones when it has a single one and no double one), with escapes for the quote, the
// backslash and everything that cannot be shown.
[[nodiscard]] std::string Quoted(std::string_view text);

}  // namespace aerodt::foundation::text
