#pragma once

// Numbers of a record that remember whether they were written as whole numbers.
//
// The live stream, saved files and their hashes are text, and there `0` and `0.0` are two different values. A measured
// number therefore keeps the kind it arrived with, from the flight model or the cockpit to the browser. A calculation
// takes it as the double it converts to; what a calculation answers is a double again.

#include <algorithm>
#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <type_traits>

namespace aerodt::foundation::records {

class Number {
 public:
  constexpr Number() = default;
  template <std::floating_point Real>
  constexpr Number(Real value) : value_(value) {}
  // A whole number beyond 2^53 is no measured value and would lose its last digits here.
  template <std::integral Whole>
    requires(!std::same_as<Whole, bool>)
  constexpr Number(Whole value) : value_(static_cast<double>(value)), whole_(true) {}

  constexpr operator double() const { return value_; }
  [[nodiscard]] constexpr double Real() const { return value_; }
  [[nodiscard]] constexpr bool IsWhole() const { return whole_; }
  [[nodiscard]] constexpr std::int64_t Whole() const { return static_cast<std::int64_t>(value_); }

  // Equal as numbers: 1 is 1.0.
  friend constexpr bool operator==(const Number& a, const Number& b) { return a.value_ == b.value_; }
  template <typename Other>
    requires std::is_arithmetic_v<Other>
  friend constexpr bool operator==(const Number& a, Other b) {
    return a.value_ == static_cast<double>(b);
  }

 private:
  double value_{0.0};
  bool whole_{false};
};

// Numbers that belong together: a place, a velocity, the four control surfaces.
template <std::size_t kCount>
class Numbers {
 public:
  constexpr Numbers() = default;
  constexpr Numbers(const std::array<double, kCount>& values) { std::copy(values.begin(), values.end(), values_.begin()); }
  template <typename... Values>
    requires(sizeof...(Values) == kCount && kCount > 1 && (std::constructible_from<Number, Values> && ...))
  constexpr Numbers(Values... values) : values_{Number(values)...} {}

  constexpr operator std::array<double, kCount>() const { return Reals(); }
  [[nodiscard]] constexpr std::array<double, kCount> Reals() const {
    std::array<double, kCount> reals{};
    std::copy(values_.begin(), values_.end(), reals.begin());
    return reals;
  }
  [[nodiscard]] constexpr const Number& operator[](std::size_t index) const { return values_[index]; }
  [[nodiscard]] constexpr Number& operator[](std::size_t index) { return values_[index]; }
  [[nodiscard]] constexpr auto begin() const { return values_.begin(); }
  [[nodiscard]] constexpr auto end() const { return values_.end(); }
  [[nodiscard]] static constexpr std::size_t size() { return kCount; }

  friend constexpr bool operator==(const Numbers&, const Numbers&) = default;

 private:
  std::array<Number, kCount> values_{};
};

}  // namespace aerodt::foundation::records
