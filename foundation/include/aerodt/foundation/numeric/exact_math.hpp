#pragma once

// Arithmetic that answers bit for bit what CPython 3.12 answers.
//
// Why Python is followed: part of the program is Python, and saved plans, seeds and checksums
// were made with its arithmetic. Every decision of a day (who lands next, which bay is free,
// when a flight may leave) compares floating point values. One differing last bit can turn one
// of those comparisons, and a day that starts identical drifts apart. The other headers of
// foundation follow Python for the same reason.
//
// Ordinary C++ operators, std::sqrt and the C library's sin, cos, atan2, ... already agree with
// Python. The functions below are the ones
// where the obvious C++ spelling does not: use them instead of std::hypot, std::fmod
// for wrapping angles, std::round, std::accumulate over doubles, and std::to_string.

#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <iterator>
#include <span>
#include <stdexcept>
#include <string>

namespace aerodt::foundation::numeric {

inline constexpr double kPi = 3.14159265358979323846;

// Degrees and radians the way Python converts them: one multiplication by a
// constant that is itself rounded, not `x * pi / 180`.
[[nodiscard]] constexpr double Radians(double degrees) { return degrees * (kPi / 180.0); }
[[nodiscard]] constexpr double Degrees(double radians) { return radians * (180.0 / kPi); }

// Euclidean length with a correction term. std::hypot differs in the last bit for
// about one argument pair in ten.
[[nodiscard]] double Hypot(double x, double y);
[[nodiscard]] double Hypot(double x, double y, double z);
[[nodiscard]] double Hypot(std::span<const double> coordinates);
// Length of the difference of two points of equal dimension.
[[nodiscard]] double Distance(std::span<const double> first, std::span<const double> second);

// Dividing by zero is an error in Python, never an infinity. At the border this one becomes its
// ZeroDivisionError.
class ZeroDivision : public std::domain_error {
 public:
  using std::domain_error::domain_error;
};
// `x / y` where the divisor may be zero.
[[nodiscard]] inline double Quotient(double x, double y) {
  if (y == 0.0) throw ZeroDivision("float division by zero");
  return x / y;
}

// `x % y` and `x // y` of Python: the remainder takes the sign of the divisor.
// A zero divisor throws ZeroDivision.
[[nodiscard]] double FloorModulo(double x, double y);
[[nodiscard]] double FloorDivide(double x, double y);
[[nodiscard]] std::int64_t FloorModulo(std::int64_t x, std::int64_t y);
[[nodiscard]] std::int64_t FloorDivide(std::int64_t x, std::int64_t y);
// `divmod(x, y)`: both of them from one division. For a tiny `x` of the other sign the remainder rounds up to `y` itself.
struct FloorDivision {
  double quotient{};
  double remainder{};
};
[[nodiscard]] FloorDivision DivMod(double x, double y);

// `x ** y`, always through the C library so that no compiler rewrites the square.
[[nodiscard]] double Power(double x, double y);

// Nearest whole number, halves to even. Throws std::domain_error for NaN and
// std::overflow_error for infinity and for what does not fit.
[[nodiscard]] std::int64_t RoundToInteger(double value);
// `math.floor(x)` and `math.ceil(x)`: the next whole number below and above. NaN throws std::invalid_argument, infinity
// and what does not fit std::overflow_error.
[[nodiscard]] std::int64_t FloorToInteger(double value);
[[nodiscard]] std::int64_t CeilToInteger(double value);
// Nearest value with `digits` decimals, decided on the exact decimal expansion of the
// double (halves to even); negative digits round to tens, hundreds, ...
[[nodiscard]] double RoundToDigits(double value, int digits);

// `sum()` of CPython 3.12 over doubles: Neumaier compensated, starting from zero.
class CompensatedSum {
 public:
  CompensatedSum() = default;
  void Add(double value);
  // A whole number met among doubles is added without compensation, as CPython does.
  void AddInteger(std::int64_t value);
  [[nodiscard]] double Value() const;

 private:
  double total_{0.0};
  double compensation_{0.0};
  bool started_{false};
};

[[nodiscard]] double Sum(std::span<const double> values);
[[nodiscard]] inline double Sum(std::initializer_list<double> values) {
  return Sum(std::span<const double>(values.begin(), values.size()));
}
template <typename Range, typename Projection>
[[nodiscard]] double SumOf(const Range& range, Projection&& projection) {
  CompensatedSum total;
  for (const auto& item : range) total.Add(projection(item));
  return total.Value();
}

// Correctly rounded sum (`math.fsum`).
[[nodiscard]] double ExactSum(std::span<const double> values);
// `statistics.fmean`: the correctly rounded sum over the count. Throws on no values.
[[nodiscard]] double FastMean(std::span<const double> values);
// `statistics.mean` over doubles: the exact mean, rounded once. Throws on no values.
[[nodiscard]] double Mean(std::span<const double> values);

// Python's min() and max() keep the FIRST of equal values and never prefer a NaN that
// comes later. std::min/std::max agree for two arguments passed in the same order;
// these say so at the call site.
[[nodiscard]] constexpr double MinOf(double first, double second) { return second < first ? second : first; }
[[nodiscard]] constexpr double MaxOf(double first, double second) { return second > first ? second : first; }
[[nodiscard]] constexpr double ClampOf(double value, double low, double high) {
  return MaxOf(low, MinOf(high, value));
}

// `math.isclose` with its defaults.
[[nodiscard]] bool IsClose(double a, double b, double relative = 1e-09, double absolute = 0.0);

// Shortest text that reads back as the same double, in the layout of Python's repr:
// "1.0", "0.0001", "1e-05", "1e+16", "nan", "inf".
[[nodiscard]] std::string ShortestText(double value);
void AppendShortestText(std::string& text, double value);
// `f"{value:.{digits}f}"`.
[[nodiscard]] std::string FixedText(double value, int digits);
// `f"{value:g}"`: at most six digits that count, "1e+06" from a million on.
[[nodiscard]] std::string GeneralText(double value);

}  // namespace aerodt::foundation::numeric
