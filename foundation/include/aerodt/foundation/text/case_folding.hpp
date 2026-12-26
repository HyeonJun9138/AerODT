#pragma once

// Texts compared without regard to capital letters: a search for a flight, a place or an aircraft.

#include <string>
#include <string_view>

namespace aerodt::foundation::text {

// The text as Python's str.casefold leaves it: small letters in every script that has them, "ß" as "ss". Two texts that differ
// only in capital letters fold to the same one.
[[nodiscard]] std::string CaseFolded(std::string_view text);

}  // namespace aerodt::foundation::text
