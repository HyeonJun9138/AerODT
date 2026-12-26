#include "aerodt/foundation/text/unicode_text.hpp"

#include <algorithm>
#include <charconv>
#include <iterator>
#include <limits>
#include <span>
#include <system_error>
#include <utility>

#include "unicode_text_tables.hpp"

namespace aerodt::foundation::text {
namespace {

bool Within(std::span<const char32_t> bounds, char32_t character) {
  return (std::upper_bound(bounds.begin(), bounds.end(), character) - bounds.begin()) % 2 == 1;
}

bool IsAsciiBlank(char letter) { return letter == ' ' || (letter >= '\t' && letter <= '\r'); }
bool IsAsciiDigit(char letter) { return letter >= '0' && letter <= '9'; }

// The text of a number in ASCII, without the blanks around it. Digits of other scripts become 0 to 9 and other blanks a
// space; anything else outside ASCII cannot be part of a number and becomes a question mark. The four separators
// 0x1c to 0x1f are blanks for `Stripped` and not for a number, as in Python.
std::string NumberLetters(std::string_view text) {
  std::string letters;
  letters.reserve(text.size());
  for (std::size_t at = 0; at < text.size();) {
    if (static_cast<unsigned char>(text[at]) < 0x7f) {
      letters += text[at++];
      continue;
    }
    const char32_t character = NextCharacter(text, at);
    const int digit = DigitValue(character);
    letters += digit >= 0 ? static_cast<char>('0' + digit) : IsBlank(character) ? ' ' : '?';
  }
  const auto first = std::find_if_not(letters.begin(), letters.end(), IsAsciiBlank);
  const auto last = std::find_if_not(letters.rbegin(), std::make_reverse_iterator(first), IsAsciiBlank).base();
  return {first, last};
}

// Takes out single underscores between digits; false when one stands anywhere else.
bool JoinDigits(std::string& letters) {
  if (letters.find('_') == std::string::npos) return true;
  std::string joined;
  joined.reserve(letters.size());
  for (std::size_t at = 0; at < letters.size(); ++at) {
    if (letters[at] != '_') {
      joined += letters[at];
      continue;
    }
    if (at == 0 || at + 1 == letters.size() || !IsAsciiDigit(letters[at - 1]) || !IsAsciiDigit(letters[at + 1])) return false;
  }
  letters = std::move(joined);
  return true;
}

void AppendHex(std::string& text, char kind, unsigned value, int digits) {
  static constexpr char kDigits[] = "0123456789abcdef";
  text += '\\';
  text += kind;
  for (int shift = 4 * (digits - 1); shift >= 0; shift -= 4) text += kDigits[(value >> shift) & 0xF];
}

}  // namespace

char32_t NextCharacter(std::string_view text, std::size_t& at) {
  const auto byte = [&](std::size_t index) {
    return index < text.size() ? static_cast<char32_t>(static_cast<unsigned char>(text[index]) & 0x3F) : char32_t{0};
  };
  const auto lead = static_cast<unsigned char>(text[at]);
  const std::size_t from = at;
  if (lead < 0x80) {
    at += 1;
    return lead;
  }
  if (lead < 0xE0) {
    at += 2;
    return (static_cast<char32_t>(lead & 0x1F) << 6) | byte(from + 1);
  }
  if (lead < 0xF0) {
    at += 3;
    return (static_cast<char32_t>(lead & 0x0F) << 12) | (byte(from + 1) << 6) | byte(from + 2);
  }
  at += 4;
  return (static_cast<char32_t>(lead & 0x07) << 18) | (byte(from + 1) << 12) | (byte(from + 2) << 6) | byte(from + 3);
}

std::size_t CharacterCount(std::string_view text) {
  return static_cast<std::size_t>(
      std::count_if(text.begin(), text.end(), [](char byte) { return (static_cast<unsigned char>(byte) & 0xC0) != 0x80; }));
}

std::string_view FirstCharacters(std::string_view text, std::size_t count) {
  std::size_t at = 0;
  for (; count > 0 && at < text.size(); --count) static_cast<void>(NextCharacter(text, at));
  return text.substr(0, at);
}

bool IsBlank(char32_t character) {
  if (character < 0x80)
    return character == ' ' || (character >= 0x09 && character <= 0x0d) || (character >= 0x1c && character <= 0x1f);
  return character == 0x85 || character == 0xa0 || character == 0x1680 || (character >= 0x2000 && character <= 0x200a) ||
         character == 0x2028 || character == 0x2029 || character == 0x202f || character == 0x205f || character == 0x3000;
}

bool IsLetter(char32_t character) { return Within(tables::kLetterBounds, character); }

bool IsPrintable(char32_t character) {
  if (character < 0x7f) return character >= ' ';
  return Within(tables::kPrintableBounds, character);
}

bool IsLetterOrNumber(char32_t character) {
  return IsLetter(character) || DigitValue(character) >= 0 || Within(tables::kNumeralBounds, character);
}

int DigitValue(char32_t character) {
  if (character < 0x80) return character >= '0' && character <= '9' ? static_cast<int>(character - '0') : -1;
  const auto after = std::upper_bound(tables::kZeroDigits.begin(), tables::kZeroDigits.end(), character);
  const char32_t distance = character - *std::prev(after);  // the first zero is the one of ASCII
  return distance < 10 ? static_cast<int>(distance) : -1;
}

std::string_view Stripped(std::string_view text) {
  std::size_t from = 0;
  while (from < text.size()) {
    std::size_t next = from;
    if (!IsBlank(NextCharacter(text, next))) break;
    from = next;
  }
  std::size_t to = text.size();
  while (to > from) {
    std::size_t start = to - 1;
    while (start > from && (static_cast<unsigned char>(text[start]) & 0xC0) == 0x80) --start;
    std::size_t next = start;
    if (!IsBlank(NextCharacter(text, next))) break;
    to = start;
  }
  return text.substr(from, to - from);
}

std::optional<std::string> NumberText(std::string_view text) {
  std::string letters = NumberLetters(text);
  return JoinDigits(letters) ? std::optional(std::move(letters)) : std::nullopt;
}

std::optional<std::int64_t> WholeNumberIn(std::string_view text) {
  const auto number = NumberText(text);
  if (!number) return std::nullopt;
  std::string letters = *number;
  const bool negative = letters.starts_with('-');
  if (negative || letters.starts_with('+')) letters.erase(0, 1);
  // The reference refuses to read more digits than this.
  static constexpr std::size_t kMostDigits = 4300;
  if (letters.empty() || letters.size() > kMostDigits || !std::all_of(letters.begin(), letters.end(), IsAsciiDigit)) {
    return std::nullopt;
  }
  if (negative) letters.insert(letters.begin(), '-');
  std::int64_t value = 0;
  if (std::from_chars(letters.data(), letters.data() + letters.size(), value).ec == std::errc{}) return value;
  return negative ? std::numeric_limits<std::int64_t>::min() : std::numeric_limits<std::int64_t>::max();
}

std::string WordIn(std::string_view text) {
  static constexpr std::string_view kKelvinSign = "\xe2\x84\xaa";
  text = Stripped(text);
  std::string word;
  word.reserve(text.size());
  while (!text.empty()) {
    const bool kelvin = text.starts_with(kKelvinSign);
    const char letter = kelvin ? 'k' : text.front();
    word += letter >= 'A' && letter <= 'Z' ? static_cast<char>(letter - 'A' + 'a') : letter;
    text.remove_prefix(kelvin ? kKelvinSign.size() : 1);
  }
  return word;
}

std::string Quoted(std::string_view text) {
  const char quote = text.find('\'') != std::string_view::npos && text.find('"') == std::string_view::npos ? '"' : '\'';
  std::string quoted(1, quote);
  quoted.reserve(text.size() + 2);
  for (std::size_t at = 0; at < text.size();) {
    const std::size_t from = at;
    const char32_t character = NextCharacter(text, at);
    if (character == static_cast<unsigned char>(quote) || character == '\\') {
      quoted += '\\';
      quoted += static_cast<char>(character);
    } else if (character == '\t') {
      quoted += "\\t";
    } else if (character == '\n') {
      quoted += "\\n";
    } else if (character == '\r') {
      quoted += "\\r";
    } else if (IsPrintable(character)) {
      quoted.append(text.substr(from, at - from));
    } else if (character <= 0xff) {
      AppendHex(quoted, 'x', character, 2);
    } else if (character < 0x10000) {
      AppendHex(quoted, 'u', character, 4);
    } else {
      AppendHex(quoted, 'U', character, 8);
    }
  }
  quoted += quote;
  return quoted;
}

}  // namespace aerodt::foundation::text
