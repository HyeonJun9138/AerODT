#include "aerodt/foundation/text/case_folding.hpp"

#include <algorithm>
#include <cstddef>
#include <iterator>

#include "aerodt/foundation/text/unicode_text.hpp"
#include "case_folding_table.hpp"

namespace aerodt::foundation::text {
namespace {

// The last row that begins at the letter or before it; nullptr when there is none.
template <typename Row, std::size_t kRows>
const Row* RowAt(const Row (&rows)[kRows], char32_t letter) {
  const auto after = std::upper_bound(std::begin(rows), std::end(rows), letter,
                                      [](char32_t wanted, const Row& row) { return wanted < row.first; });
  return after == std::begin(rows) ? nullptr : after - 1;
}

void AppendCharacter(std::string& text, char32_t character) {
  const auto append = [&](char32_t byte) { text += static_cast<char>(static_cast<unsigned char>(byte)); };
  if (character < 0x80) {
    append(character);
  } else if (character < 0x800) {
    append(0xC0 | (character >> 6));
    append(0x80 | (character & 0x3F));
  } else if (character < 0x10000) {
    append(0xE0 | (character >> 12));
    append(0x80 | ((character >> 6) & 0x3F));
    append(0x80 | (character & 0x3F));
  } else {
    append(0xF0 | (character >> 18));
    append(0x80 | ((character >> 12) & 0x3F));
    append(0x80 | ((character >> 6) & 0x3F));
    append(0x80 | (character & 0x3F));
  }
}

}  // namespace

std::string CaseFolded(std::string_view text) {
  std::string folded;
  folded.reserve(text.size());
  for (std::size_t at = 0; at < text.size();) {
    if (const char letter = text[at]; static_cast<unsigned char>(letter) < 0x80) {
      folded += letter >= 'A' && letter <= 'Z' ? static_cast<char>(letter - 'A' + 'a') : letter;
      ++at;
      continue;
    }
    const std::size_t from = at;
    const char32_t letter = NextCharacter(text, at);
    if (const auto* spelled = RowAt(kSpelledOut, letter); spelled && spelled->first == letter) {
      for (const char32_t part : spelled->letters) {
        if (part) AppendCharacter(folded, part);
      }
    } else if (const auto* run = RowAt(kShifted, letter);
               run && letter <= run->last && (letter - run->first) % run->step == 0) {
      AppendCharacter(folded, static_cast<char32_t>(static_cast<std::int32_t>(letter) + run->shift));
    } else {
      folded.append(text.substr(from, at - from));
    }
  }
  return folded;
}

}  // namespace aerodt::foundation::text
