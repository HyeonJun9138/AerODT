#pragma once

#include <bit>
#include <cstdint>

namespace aerodt::foundation::math {

// The answer of std::isfinite, which is a function call in the Microsoft runtime. A double is
// an infinity or not a number exactly when all bits of its exponent are set.
[[nodiscard]] constexpr bool Finite(double value) noexcept {
  constexpr std::uint64_t exponent = 0x7ff0000000000000ull;
  return (std::bit_cast<std::uint64_t>(value) & exponent) != exponent;
}

// Equal including the sign of a zero: what follows from one follows from the other.
[[nodiscard]] constexpr bool SameBits(double a, double b) noexcept {
  return std::bit_cast<std::uint64_t>(a) == std::bit_cast<std::uint64_t>(b);
}

}  // namespace aerodt::foundation::math
