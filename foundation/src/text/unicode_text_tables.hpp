#pragma once

// Properties of all Unicode characters. In a list of bounds the property holds from the first number up to the second, from the
// third up to the fourth, and so on.

#include <span>

namespace aerodt::foundation::text::tables {

extern const std::span<const char32_t> kLetterBounds;
extern const std::span<const char32_t> kNumeralBounds;  // numbers that are neither letters nor one of ten digits
extern const std::span<const char32_t> kPrintableBounds;
extern const std::span<const char32_t> kZeroDigits;  // the zero of every script that has ten digits in a row

}  // namespace aerodt::foundation::text::tables
