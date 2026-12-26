#include "aerodt/foundation/numeric/exact_math.hpp"

#include <algorithm>
#include <array>
#include <cfloat>
#include <charconv>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <system_error>
#include <vector>

namespace aerodt::foundation::numeric {
namespace {

// A double-double: the exact result of one operation as a rounded value and its error.
struct TwoPart {
  double high;
  double low;
};

// Exact sum of two values with |a| >= |b| (Dekker).
[[nodiscard]] TwoPart FastTwoSum(double a, double b) {
  const double sum = a + b;
  return {sum, (a - sum) + b};
}

// Exact product of two values far from overflow and underflow (Veltkamp and Dekker). A
// fused multiply-add gives the same pair; this needs no particular processor.
[[nodiscard]] TwoPart TwoProduct(double a, double b) {
  constexpr double kSplit = 134217729.0;  // 2^27 + 1
  const double product = a * b;
  const double scaled_a = kSplit * a;
  const double a_high = scaled_a - (scaled_a - a);
  const double a_low = a - a_high;
  const double scaled_b = kSplit * b;
  const double b_high = scaled_b - (scaled_b - b);
  const double b_low = b - b_high;
  const double error = ((a_high * b_high - product) + a_high * b_low + a_low * b_high) + a_low * b_low;
  return {product, error};
}

// The powers of ten a double holds exactly.
constexpr std::array<double, 23> kPowersOfTen{1e0,  1e1,  1e2,  1e3,  1e4,  1e5,  1e6,  1e7,  1e8,  1e9,  1e10, 1e11,
                                              1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22};

// CPython's vector_norm (Modules/mathmodule.c, 3.10 and later): scale by a power of
// two, square losslessly, add losslessly, take the root and correct it once.
[[nodiscard]] double VectorNorm(double* values, std::size_t count, double largest, bool found_nan) {
  if (std::isinf(largest)) return largest;
  if (found_nan) return std::numeric_limits<double>::quiet_NaN();
  if (largest == 0.0 || count <= 1) return largest;
  int exponent = 0;
  (void)std::frexp(largest, &exponent);
  if (exponent < -1023) {
    for (std::size_t i = 0; i < count; ++i) values[i] /= DBL_MIN;
    return DBL_MIN * VectorNorm(values, count, largest / DBL_MIN, found_nan);
  }
  const double scale = std::ldexp(1.0, -exponent);
  double sum = 1.0;
  double first_error = 0.0;
  double second_error = 0.0;
  for (std::size_t i = 0; i < count; ++i) {
    const double x = values[i] * scale;
    const TwoPart product = TwoProduct(x, x);
    const TwoPart total = FastTwoSum(sum, product.high);
    sum = total.high;
    first_error += product.low;
    second_error += total.low;
  }
  double root = std::sqrt(sum - 1.0 + (first_error + second_error));
  const TwoPart product = TwoProduct(-root, root);
  const TwoPart total = FastTwoSum(sum, product.high);
  sum = total.high;
  first_error += product.low;
  second_error += total.low;
  const double rest = sum - 1.0 + (first_error + second_error);
  root += rest / (2.0 * root);
  return root / scale;
}

template <std::size_t N>
[[nodiscard]] double Norm(std::array<double, N> values) {
  double largest = 0.0;
  bool found_nan = false;
  for (double& value : values) {
    value = std::fabs(value);
    found_nan |= std::isnan(value);
    if (value > largest) largest = value;
  }
  return VectorNorm(values.data(), N, largest, found_nan);
}

// Unsigned whole number of any size, least significant limb first. Only what the exact
// mean needs: shift, add, subtract, compare and divide by a small number.
class BigNatural {
 public:
  static BigNatural Shifted(std::uint64_t value, int shift) {
    BigNatural result;
    result.limbs_.assign(static_cast<std::size_t>(shift / 32) + 3, 0u);
    const int offset = shift % 32;
    const std::size_t at = static_cast<std::size_t>(shift / 32);
    const std::uint64_t low = value << offset;
    result.limbs_[at] = static_cast<std::uint32_t>(low);
    result.limbs_[at + 1] = static_cast<std::uint32_t>(low >> 32);
    if (offset) result.limbs_[at + 2] = static_cast<std::uint32_t>(value >> (64 - offset));
    result.Trim();
    return result;
  }
  void Add(const BigNatural& other) {
    if (limbs_.size() < other.limbs_.size()) limbs_.resize(other.limbs_.size(), 0u);
    std::uint64_t carry = 0;
    for (std::size_t i = 0; i < limbs_.size(); ++i) {
      carry += limbs_[i];
      if (i < other.limbs_.size()) carry += other.limbs_[i];
      limbs_[i] = static_cast<std::uint32_t>(carry);
      carry >>= 32;
    }
    if (carry) limbs_.push_back(static_cast<std::uint32_t>(carry));
  }
  // Requires *this >= other.
  void Subtract(const BigNatural& other) {
    std::int64_t borrow = 0;
    for (std::size_t i = 0; i < limbs_.size(); ++i) {
      std::int64_t part = static_cast<std::int64_t>(limbs_[i]) - borrow;
      if (i < other.limbs_.size()) part -= other.limbs_[i];
      borrow = part < 0 ? 1 : 0;
      limbs_[i] = static_cast<std::uint32_t>(part + (borrow << 32));
    }
    Trim();
  }
  [[nodiscard]] int Compare(const BigNatural& other) const {
    if (limbs_.size() != other.limbs_.size()) return limbs_.size() < other.limbs_.size() ? -1 : 1;
    for (std::size_t i = limbs_.size(); i-- > 0;) {
      if (limbs_[i] != other.limbs_[i]) return limbs_[i] < other.limbs_[i] ? -1 : 1;
    }
    return 0;
  }
  [[nodiscard]] bool IsZero() const { return limbs_.empty(); }
  [[nodiscard]] int BitLength() const {
    if (limbs_.empty()) return 0;
    int bits = static_cast<int>(limbs_.size() - 1) * 32;
    for (std::uint32_t top = limbs_.back(); top; top >>= 1) ++bits;
    return bits;
  }
  void ShiftLeft(int shift) {
    if (IsZero() || shift == 0) return;
    const std::size_t whole = static_cast<std::size_t>(shift / 32);
    const int part = shift % 32;
    std::vector<std::uint32_t> moved(limbs_.size() + whole + 1, 0u);
    for (std::size_t i = 0; i < limbs_.size(); ++i) {
      const std::uint64_t wide = static_cast<std::uint64_t>(limbs_[i]) << part;
      moved[i + whole] |= static_cast<std::uint32_t>(wide);
      moved[i + whole + 1] |= static_cast<std::uint32_t>(wide >> 32);
    }
    limbs_ = std::move(moved);
    Trim();
  }
  // Divides by a small number and returns the remainder.
  std::uint32_t DivideBy(std::uint32_t divisor) {
    std::uint64_t remainder = 0;
    for (std::size_t i = limbs_.size(); i-- > 0;) {
      const std::uint64_t value = (remainder << 32) | limbs_[i];
      limbs_[i] = static_cast<std::uint32_t>(value / divisor);
      remainder = value % divisor;
    }
    Trim();
    return static_cast<std::uint32_t>(remainder);
  }
  // The top `bits` bits as a number, and whether anything below them is set.
  [[nodiscard]] std::uint64_t Top(int bits, bool& sticky) const {
    const int length = BitLength();
    const int drop = length - bits;
    sticky = false;
    std::uint64_t value = 0;
    for (int bit = length - 1; bit >= 0; --bit) {
      const bool set = (limbs_[static_cast<std::size_t>(bit / 32)] >> (bit % 32)) & 1u;
      if (bit >= drop) {
        value = (value << 1) | (set ? 1u : 0u);
      } else if (set) {
        sticky = true;
        break;
      }
    }
    if (drop < 0) value <<= -drop;
    return value;
  }

 private:
  void Trim() {
    while (!limbs_.empty() && limbs_.back() == 0) limbs_.pop_back();
  }
  std::vector<std::uint32_t> limbs_;
};

// The exact decimal expansion of a finite magnitude, split at the point.
struct Expansion {
  std::string whole;
  std::string fraction;
};

[[nodiscard]] Expansion Expand(double magnitude) {
  // 1074 decimals are enough for every double; no value needs more than 309 whole digits.
  std::array<char, 1500> buffer{};
  const auto [end, code] = std::to_chars(buffer.data(), buffer.data() + buffer.size(), magnitude,
                                         std::chars_format::fixed, 1074);
  if (code != std::errc{}) throw std::runtime_error("decimal expansion does not fit");
  const std::string text(buffer.data(), end);
  const std::size_t point = text.find('.');
  return {text.substr(0, point), text.substr(point + 1)};
}

// A value that is whole already, as an integer, or the error Python raises.
[[nodiscard]] std::int64_t WholeNumber(double value) {
  if (std::isnan(value)) throw std::invalid_argument("cannot convert float NaN to integer");
  if (std::isinf(value)) throw std::overflow_error("cannot convert float infinity to integer");
  if (value < -9223372036854775808.0 || value >= 9223372036854775808.0)
    throw std::overflow_error("whole number does not fit 64 bits");
  return static_cast<std::int64_t>(value);
}

double (*volatile library_pow)(double, double) = &::pow;

}  // namespace

double Hypot(double x, double y) { return Norm<2>({x, y}); }
double Hypot(double x, double y, double z) { return Norm<3>({x, y, z}); }

double Hypot(std::span<const double> coordinates) {
  std::vector<double> values(coordinates.begin(), coordinates.end());
  double largest = 0.0;
  bool found_nan = false;
  for (double& value : values) {
    value = std::fabs(value);
    found_nan |= std::isnan(value);
    if (value > largest) largest = value;
  }
  return VectorNorm(values.data(), values.size(), largest, found_nan);
}

double Distance(std::span<const double> first, std::span<const double> second) {
  if (first.size() != second.size()) throw std::invalid_argument("both points must have the same number of dimensions");
  std::vector<double> difference(first.size());
  for (std::size_t i = 0; i < first.size(); ++i) difference[i] = first[i] - second[i];
  return Hypot(difference);
}

double FloorModulo(double x, double y) {
  if (y == 0.0) throw ZeroDivision("float modulo");
  double remainder = std::fmod(x, y);
  if (remainder != 0.0) {
    if ((y < 0) != (remainder < 0)) remainder += y;
  } else {
    remainder = std::copysign(0.0, y);
  }
  return remainder;
}

double FloorDivide(double x, double y) {
  if (y == 0.0) throw ZeroDivision("float floor division by zero");
  return DivMod(x, y).quotient;
}

FloorDivision DivMod(double x, double y) {
  if (y == 0.0) throw ZeroDivision("float divmod()");
  double remainder = std::fmod(x, y);
  double quotient = (x - remainder) / y;
  if (remainder != 0.0) {
    if ((y < 0) != (remainder < 0)) {
      remainder += y;
      quotient -= 1.0;
    }
  } else {
    remainder = std::copysign(0.0, y);
  }
  if (quotient == 0.0) return {std::copysign(0.0, x / y), remainder};
  double floored = std::floor(quotient);
  if (quotient - floored > 0.5) floored += 1.0;
  return {floored, remainder};
}

std::int64_t FloorModulo(std::int64_t x, std::int64_t y) {
  if (y == 0) throw ZeroDivision("integer modulo by zero");
  const std::int64_t remainder = x % y;
  return remainder != 0 && ((remainder < 0) != (y < 0)) ? remainder + y : remainder;
}

std::int64_t FloorDivide(std::int64_t x, std::int64_t y) {
  if (y == 0) throw ZeroDivision("integer division or modulo by zero");
  const std::int64_t quotient = x / y;
  return x % y != 0 && ((x < 0) != (y < 0)) ? quotient - 1 : quotient;
}

double Power(double x, double y) {
  if (y == 0.0) return 1.0;
  if (std::isnan(x)) return x;
  if (std::isnan(y)) return x == 1.0 ? 1.0 : y;
  if (x < 0.0 && std::isfinite(x) && std::isfinite(y)) {
    // The reference raises the magnitude and puts the sign back.
    if (y != std::floor(y)) throw std::domain_error("a negative number to a fractional power is not real");
    const double magnitude = -x == 1.0 ? 1.0 : library_pow(-x, y);
    return std::fmod(std::fabs(y), 2.0) == 1.0 ? -magnitude : magnitude;
  }
  if (x == 0.0 && y < 0.0) throw ZeroDivision("0.0 cannot be raised to a negative power");
  if (x == 1.0) return 1.0;
  return library_pow(x, y);
}

std::int64_t RoundToInteger(double value) {
  if (std::isnan(value)) throw std::domain_error("cannot convert float NaN to integer");
  if (std::isinf(value)) throw std::overflow_error("cannot convert float infinity to integer");
  double rounded = std::round(value);
  if (std::fabs(value - rounded) == 0.5) rounded = 2.0 * std::round(value / 2.0);
  if (rounded < -9223372036854775808.0 || rounded >= 9223372036854775808.0)
    throw std::overflow_error("rounded value does not fit a 64-bit integer");
  return static_cast<std::int64_t>(rounded);
}

std::int64_t FloorToInteger(double value) { return WholeNumber(std::floor(value)); }
std::int64_t CeilToInteger(double value) { return WholeNumber(std::ceil(value)); }

double RoundToDigits(double value, int digits) {
  if (!std::isfinite(value) || value == 0.0) return value;
  if (digits >= 0 && digits < static_cast<int>(kPowersOfTen.size())) {
    // Nearly every call. The scaled value is known exactly, as two doubles, and with it the
    // nearest whole number. That number is below 2^53 and the power of ten is exact, so their
    // quotient is the double nearest to the decimal: the one its text reads back as below.
    const double scale = kPowersOfTen[static_cast<std::size_t>(digits)];
    const TwoPart scaled = TwoProduct(std::fabs(value), scale);
    if (scaled.high < 4503599627370496.0) {  // 2^52: halves are still told apart
      const auto whole = static_cast<std::int64_t>(scaled.high);
      const double past_half = (scaled.high - static_cast<double>(whole)) - 0.5;
      const bool up = past_half != 0.0 ? past_half > 0.0 : scaled.low != 0.0 ? scaled.low > 0.0 : (whole & 1) != 0;
      return std::copysign(static_cast<double>(whole + (up ? 1 : 0)) / scale, value);
    }
  }
  if (digits > 323) return value;
  if (digits < -308) return 0.0 * value;
  if (digits >= 0) {
    std::array<char, 1500> buffer{};
    const auto [end, code] = std::to_chars(buffer.data(), buffer.data() + buffer.size(), value,
                                           std::chars_format::fixed, digits);
    if (code != std::errc{}) throw std::runtime_error("rounded text does not fit");
    double rounded = 0.0;
    std::from_chars(buffer.data(), end, rounded);
    return rounded;
  }
  // Tens and above: decide on the exact digits, halves to even.
  const Expansion exact = Expand(std::fabs(value));
  const std::size_t drop = static_cast<std::size_t>(-digits);
  std::string kept = exact.whole.size() > drop ? exact.whole.substr(0, exact.whole.size() - drop) : "0";
  std::string rest = exact.whole.size() > drop ? exact.whole.substr(exact.whole.size() - drop)
                                               : std::string(drop - exact.whole.size(), '0') + exact.whole;
  rest += exact.fraction;
  const bool above = rest[0] > '5' || (rest[0] == '5' && rest.find_first_not_of('0', 1) != std::string::npos);
  const bool half = rest[0] == '5' && !above;
  if (above || (half && ((kept.back() - '0') & 1))) {
    std::size_t i = kept.size();
    while (i > 0 && kept[i - 1] == '9') kept[--i] = '0';
    if (i == 0) {
      kept.insert(kept.begin(), '1');
    } else {
      ++kept[i - 1];
    }
  }
  const std::string text = kept + "e" + std::to_string(drop);
  double rounded = 0.0;
  const auto [end, code] = std::from_chars(text.data(), text.data() + text.size(), rounded);
  (void)end;
  if (code == std::errc::result_out_of_range) throw std::overflow_error("rounded value too large to represent");
  return std::copysign(rounded, value);
}

void CompensatedSum::Add(double value) {
  if (!started_) {
    // The reference starts from the whole number zero and turns to doubles at the first one.
    started_ = true;
    total_ += value;
    return;
  }
  const double sum = total_ + value;
  if (std::fabs(total_) >= std::fabs(value)) {
    compensation_ += (total_ - sum) + value;
  } else {
    compensation_ += (value - sum) + total_;
  }
  total_ = sum;
}

void CompensatedSum::AddInteger(std::int64_t value) { total_ += static_cast<double>(value); }

double CompensatedSum::Value() const {
  return compensation_ != 0.0 && std::isfinite(compensation_) ? total_ + compensation_ : total_;
}

double Sum(std::span<const double> values) {
  CompensatedSum total;
  for (const double value : values) total.Add(value);
  return total.Value();
}

// Shewchuk's partial sums, finished with the half-even correction of CPython's math.fsum.
double ExactSum(std::span<const double> values) {
  std::vector<double> partials;
  double special = 0.0;
  bool has_special = false;
  for (const double value : values) {
    double x = value;
    std::size_t kept = 0;
    for (std::size_t j = 0; j < partials.size(); ++j) {
      double y = partials[j];
      if (std::fabs(x) < std::fabs(y)) std::swap(x, y);
      const double high = x + y;
      const double low = y - (high - x);
      if (low != 0.0) partials[kept++] = low;
      x = high;
    }
    partials.resize(kept);
    if (x != 0.0) {
      if (!std::isfinite(x)) {
        if (std::isfinite(value)) throw std::overflow_error("intermediate overflow in fsum");
        special += value;
        has_special = true;
        partials.clear();
      } else {
        partials.push_back(x);
      }
    }
  }
  if (has_special) {
    if (std::isnan(special)) throw std::domain_error("-inf + inf in fsum");
    return special;
  }
  double high = 0.0;
  std::size_t n = partials.size();
  if (n > 0) {
    high = partials[--n];
    double low = 0.0;
    while (n > 0) {
      const double x = high;
      const double y = partials[--n];
      high = x + y;
      low = y - (high - x);
      if (low != 0.0) break;
    }
    if (n > 0 && ((low < 0.0 && partials[n - 1] < 0.0) || (low > 0.0 && partials[n - 1] > 0.0))) {
      const double y = low * 2.0;
      const double x = high + y;
      if (y == x - high) high = x;
    }
  }
  return high;
}

double FastMean(std::span<const double> values) {
  if (values.empty()) throw std::invalid_argument("fmean requires at least one data point");
  return ExactSum(values) / static_cast<double>(values.size());
}

double Mean(std::span<const double> values) {
  if (values.empty()) throw std::invalid_argument("mean requires at least one data point");
  for (const double value : values) {
    if (!std::isfinite(value)) return ExactSum(values);
  }
  // Every double is a whole multiple of 2^-1074: add them as whole numbers of that unit.
  BigNatural positive;
  BigNatural negative;
  for (const double value : values) {
    if (value == 0.0) continue;
    int exponent = 0;
    const double fraction = std::frexp(std::fabs(value), &exponent);
    const auto mantissa = static_cast<std::uint64_t>(std::ldexp(fraction, 53));
    int shift = exponent - 53 + 1074;
    std::uint64_t digits = mantissa;
    if (shift < 0) {
      digits >>= -shift;  // a subnormal: the dropped bits are zero
      shift = 0;
    }
    (value < 0 ? negative : positive).Add(BigNatural::Shifted(digits, shift));
  }
  const int order = positive.Compare(negative);
  if (order == 0) return 0.0;
  BigNatural total = order > 0 ? positive : negative;
  total.Subtract(order > 0 ? negative : positive);
  // total / count * 2^-1074, rounded once to nearest even.
  if (values.size() > std::numeric_limits<std::uint32_t>::max()) throw std::length_error("too many values");
  constexpr int kGuard = 96;
  total.ShiftLeft(kGuard);
  const std::uint32_t remainder = total.DivideBy(static_cast<std::uint32_t>(values.size()));
  const int length = total.BitLength();
  const int unit = -1074 - kGuard;                       // exponent of the lowest bit of `total`
  const int lowest = std::max(length - 53 + unit, -1074);  // exponent of the last bit of the answer
  const int keep = std::max(0, length + unit - lowest);
  bool sticky = false;
  std::uint64_t top = total.Top(keep + 1, sticky);  // one extra bit decides the rounding
  sticky = sticky || remainder != 0;
  const bool half = top & 1u;
  top >>= 1;
  if (half && (sticky || (top & 1u))) ++top;
  const double magnitude = std::ldexp(static_cast<double>(top), lowest);
  return order > 0 ? magnitude : -magnitude;
}

bool IsClose(double a, double b, double relative, double absolute) {
  if (relative < 0.0 || absolute < 0.0) throw std::domain_error("tolerances must be non-negative");
  if (a == b) return true;
  if (std::isinf(a) || std::isinf(b)) return false;
  const double difference = std::fabs(b - a);
  return difference <= std::fabs(relative * b) || difference <= std::fabs(relative * a) || difference <= absolute;
}

std::string ShortestText(double value) {
  std::string text;
  AppendShortestText(text, value);
  return text;
}

void AppendShortestText(std::string& text, double value) {
  if (std::isnan(value)) {
    text += "nan";
    return;
  }
  if (std::signbit(value)) text += '-';
  if (std::isinf(value)) {
    text += "inf";
    return;
  }
  if (value == 0.0) {
    text += "0.0";
    return;
  }
  // "d.ddde-xx": the shortest digits and their exponent, laid out again below.
  std::array<char, 32> buffer{};
  const char* const end =
      std::to_chars(buffer.data(), buffer.data() + buffer.size(), std::fabs(value), std::chars_format::scientific).ptr;
  std::array<char, 20> digits{};
  std::size_t count = 0;
  const char* at = buffer.data();
  for (; *at != 'e'; ++at) {
    if (*at != '.') digits[count++] = *at;
  }
  const bool small = *++at == '-';
  int exponent = 0;
  for (++at; at != end; ++at) exponent = exponent * 10 + (*at - '0');
  const int point = small ? 1 - exponent : 1 + exponent;  // digits before the decimal point
  if (point > 16 || point <= -4) {
    text += digits[0];
    if (count > 1) {
      text += '.';
      text.append(digits.data() + 1, count - 1);
    }
    text += small ? "e-" : "e+";
    if (exponent < 10) text += '0';
    text += std::to_string(exponent);
  } else if (point <= 0) {
    text += "0.";
    text.append(static_cast<std::size_t>(-point), '0');
    text.append(digits.data(), count);
  } else if (const auto whole = static_cast<std::size_t>(point); count <= whole) {
    text.append(digits.data(), count);
    text.append(whole - count, '0');
    text += ".0";
  } else {
    text.append(digits.data(), whole);
    text += '.';
    text.append(digits.data() + whole, count - whole);
  }
}

std::string FixedText(double value, int digits) {
  if (std::isnan(value)) return "nan";
  if (std::isinf(value)) return value < 0 ? "-inf" : "inf";
  std::array<char, 1500> buffer{};
  const auto [end, code] = std::to_chars(buffer.data(), buffer.data() + buffer.size(), value,
                                         std::chars_format::fixed, digits);
  if (code != std::errc{}) throw std::runtime_error("fixed text does not fit");
  return std::string(buffer.data(), end);
}

std::string GeneralText(double value) {
  if (std::isnan(value)) return "nan";
  if (std::isinf(value)) return value < 0 ? "-inf" : "inf";
  std::array<char, 32> buffer{};
  const auto [end, code] =
      std::to_chars(buffer.data(), buffer.data() + buffer.size(), value, std::chars_format::general, 6);
  if (code != std::errc{}) throw std::runtime_error("general text does not fit");
  return std::string(buffer.data(), end);
}

}  // namespace aerodt::foundation::numeric
