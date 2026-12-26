#include "aerodt/foundation/random/numpy_generator.hpp"

#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <limits>
#include <stdexcept>

#include "numpy_generator_tables.hpp"

namespace aerodt::foundation::random {
namespace {

constexpr std::uint64_t kLowHalf = 0xffffffffULL;

// The upper 64 bits of a * b.
constexpr std::uint64_t ProductHigh(std::uint64_t a, std::uint64_t b) {
  const std::uint64_t low = (a & kLowHalf) * (b & kLowHalf);
  const std::uint64_t first = (a >> 32) * (b & kLowHalf) + (low >> 32);
  const std::uint64_t second = (a & kLowHalf) * (b >> 32) + (first & kLowHalf);
  return (a >> 32) * (b >> 32) + (first >> 32) + (second >> 32);
}

// numpy's SeedSequence(seed).generate_state(4, uint64): four numbers in which every bit of the seed has a part.
class SeedMixer {
 public:
  explicit SeedMixer(std::uint64_t seed) {
    pool_ = {Hash(static_cast<std::uint32_t>(seed)), 0, 0, 0};
    pool_[1] = Hash(static_cast<std::uint32_t>(seed >> 32));
    pool_[2] = Hash(0);
    pool_[3] = Hash(0);
    for (std::size_t source = 0; source < pool_.size(); ++source) {
      for (std::size_t target = 0; target < pool_.size(); ++target) {
        if (source == target) continue;
        const std::uint32_t mixed = 0xca01f9ddU * pool_[target] - 0x4973f715U * Hash(pool_[source]);
        pool_[target] = mixed ^ (mixed >> 16);
      }
    }
    constant_ = 0x8b51f9ddU;
    multiplier_ = 0x58f38dedU;
  }

  [[nodiscard]] std::uint64_t Next() {
    const std::uint64_t low = NextHalf();
    return low | (static_cast<std::uint64_t>(NextHalf()) << 32);
  }

 private:
  // Each value is hashed with another constant.
  std::uint32_t Hash(std::uint32_t value) {
    value ^= constant_;
    constant_ *= multiplier_;
    value *= constant_;
    return value ^ (value >> 16);
  }
  std::uint32_t NextHalf() { return Hash(pool_[taken_++ % pool_.size()]); }

  std::array<std::uint32_t, 4> pool_{};
  std::uint32_t constant_{0x43b0d7e5U};
  std::uint32_t multiplier_{0x931e8875U};
  std::size_t taken_{0};
};

// The logarithm of the gamma function as numpy's Poisson draw calculates it (Zhang and Jin, "Computation of Special
// Functions"). std::lgamma has other last bits, and the draw compares with this.
double LogGamma(double x) {
  constexpr std::array<double, 10> kSeries = {8.333333333333333e-02, -2.777777777777778e-03, 7.936507936507937e-04,
                                              -5.952380952380952e-04, 8.417508417508418e-04, -1.917526917526918e-03,
                                              6.410256410256410e-03,  -2.955065359477124e-02, 1.796443723688307e-01,
                                              -1.39243221690590e+00};
  constexpr double kLogTwoPi = 1.8378770664093453e+00;
  if (x == 1.0 || x == 2.0) return 0.0;
  const int raised = x < 7.0 ? static_cast<int>(7.0 - x) : 0;  // the series needs an argument of 7 or more
  double at = x + raised;
  const double inverse_square = (1.0 / at) * (1.0 / at);
  double series = kSeries.back();
  for (std::size_t k = kSeries.size() - 1; k-- > 0;) {
    series *= inverse_square;
    series += kSeries[k];
  }
  double value = series / at + 0.5 * kLogTwoPi + (at - 0.5) * std::log(at) - at;
  for (int k = 0; k < raised; ++k) {
    value -= std::log(at - 1.0);
    at -= 1.0;
  }
  return value;
}

}  // namespace

NumpyGenerator::NumpyGenerator(std::uint64_t seed) {
  SeedMixer mixer(seed);
  const std::uint64_t start_high = mixer.Next();
  const std::uint64_t start_low = mixer.Next();
  const std::uint64_t stream_high = mixer.Next();
  const std::uint64_t stream_low = mixer.Next();
  state_.increment_high = (stream_high << 1) | (stream_low >> 63);
  state_.increment_low = (stream_low << 1) | 1;
  Step();
  const std::uint64_t low = state_.low + start_low;
  state_.high += start_high + (low < start_low ? 1 : 0);
  state_.low = low;
  Step();
}

// state = state * multiplier + increment, modulo 2^128.
void NumpyGenerator::Step() {
  constexpr std::uint64_t kMultiplierHigh = 0x2360ed051fc65da4ULL;
  constexpr std::uint64_t kMultiplierLow = 0x4385df649fccf645ULL;
  const std::uint64_t product_high =
      ProductHigh(state_.low, kMultiplierLow) + state_.low * kMultiplierHigh + state_.high * kMultiplierLow;
  const std::uint64_t product_low = state_.low * kMultiplierLow;
  state_.low = product_low + state_.increment_low;
  state_.high = product_high + state_.increment_high + (state_.low < product_low ? 1 : 0);
}

std::uint64_t NumpyGenerator::Next() {
  Step();
  return std::rotr(state_.high ^ state_.low, static_cast<int>(state_.high >> 58));
}

double NumpyGenerator::Random() { return static_cast<double>(Next() >> 11) * (1.0 / 9007199254740992.0); }

double NumpyGenerator::Uniform(double low, double high) {
  const double range = high - low;
  if (!std::isfinite(range)) throw std::overflow_error("high - low range exceeds valid bounds");
  if (std::signbit(range)) throw std::invalid_argument("high - low < 0");
  return low + range * Random();
}

double NumpyGenerator::Normal(double mean, double deviation) {
  if (std::signbit(deviation)) throw std::invalid_argument("scale < 0");
  return mean + deviation * StandardNormal();
}

double NumpyGenerator::StandardNormal() {
  constexpr double kTailStart = 3.6541528853610087963519472518;
  constexpr double kTailStartInverse = 0.27366123732975827203338247596;
  for (;;) {
    const std::uint64_t bits = Next();
    const auto layer = static_cast<std::size_t>(bits & 0xff);
    const bool negative = ((bits >> 8) & 1) != 0;
    const std::uint64_t place = (bits >> 9) & 0x000fffffffffffffULL;
    double x = static_cast<double>(place) * kLayerWidth[layer];
    if (negative) x = -x;
    if (place < kLayerInside[layer]) return x;  // 99.3 % of the draws end here
    if (layer == 0) {
      // The bottom layer goes on without end: Marsaglia's draw from the tail.
      for (;;) {
        const double beyond = -kTailStartInverse * std::log1p(-Random());
        const double height = -std::log1p(-Random());
        if (height + height > beyond * beyond)
          return ((place >> 8) & 1) != 0 ? -(kTailStart + beyond) : kTailStart + beyond;
      }
    }
    if ((kLayerDensity[layer - 1] - kLayerDensity[layer]) * Random() + kLayerDensity[layer] < std::exp(-0.5 * x * x)) return x;
  }
}

std::int64_t NumpyGenerator::Poisson(double expected) {
  if (!(expected >= 0.0)) throw std::invalid_argument("lam < 0 or lam is NaN");
  // numpy's own limit: the largest whole number less ten deviations.
  static const double kLargest = static_cast<double>(std::numeric_limits<std::int64_t>::max()) -
                                 std::sqrt(static_cast<double>(std::numeric_limits<std::int64_t>::max())) * 10.0;
  if (expected > kLargest) throw std::invalid_argument("lam value too large");
  if (expected == 0.0) return 0;
  if (expected < 10.0) {
    // Multiply until the product falls below e^-expected.
    const double limit = std::exp(-expected);
    double product = 1.0;
    for (std::int64_t count = 0;; ++count) {
      product *= Random();
      if (product <= limit) return count;
    }
  }
  // Hoermann's transformed rejection (PTRS).
  const double root = std::sqrt(expected);
  const double log_expected = std::log(expected);
  const double b = 0.931 + 2.53 * root;
  const double a = -0.059 + 0.02483 * b;
  const double inverse_alpha = 1.1239 + 1.1328 / (b - 3.4);
  const double accept_at_once = 0.9277 - 3.6224 / (b - 2);
  for (;;) {
    const double u = Random() - 0.5;
    const double v = Random();
    const double edge = 0.5 - std::fabs(u);
    if (edge == 0.0) continue;  // u is -0.5 exactly: numpy arrives at minus infinity and draws again
    const double drawn = std::floor((2 * a / edge + b) * u + expected + 0.43);
    if (edge >= 0.07 && v <= accept_at_once) return static_cast<std::int64_t>(drawn);
    if (drawn < 0.0 || (edge < 0.013 && v > edge)) continue;
    if (std::log(v) + std::log(inverse_alpha) - std::log(a / (edge * edge) + b) <=
        -expected + drawn * log_expected - LogGamma(drawn + 1))
      return static_cast<std::int64_t>(drawn);
  }
}

}  // namespace aerodt::foundation::random
