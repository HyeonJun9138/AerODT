#pragma once

// SHA-1, only for the short names that are already made with it (taxi route identifiers). Anything new takes sha2.hpp.

#include <array>
#include <cstdint>
#include <string>
#include <string_view>

namespace aerodt::foundation::hash {

[[nodiscard]] std::array<std::uint8_t, 20> Sha1(std::string_view data);
// Lowercase hexadecimal, as hashlib's hexdigest().
[[nodiscard]] std::string Sha1Hex(std::string_view data);

}  // namespace aerodt::foundation::hash
