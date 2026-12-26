#include "aerodt/foundation/random/mersenne_twister.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <limits>
#include <unordered_set>

#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::random {
namespace {

constexpr std::size_t kSize = 624;
constexpr std::size_t kShift = 397;

}  // namespace

MersenneTwister::MersenneTwister(std::int64_t seed) {
  std::uint64_t magnitude = seed < 0 ? ~static_cast<std::uint64_t>(seed) + 1 : static_cast<std::uint64_t>(seed);
  std::vector<std::uint32_t> key;
  do {
    key.push_back(static_cast<std::uint32_t>(magnitude));
    magnitude >>= 32;
  } while (magnitude);
  SeedWith(key);
}

MersenneTwister::MersenneTwister(std::string_view seed) {
  // The text followed by its SHA-512, read as one big-endian number.
  std::vector<std::uint8_t> bytes(seed.begin(), seed.end());
  for (const std::uint8_t byte : hash::Sha512(seed)) bytes.push_back(byte);
  std::vector<std::uint32_t> key;
  for (std::size_t end = bytes.size(); end > 0;) {
    const std::size_t begin = end >= 4 ? end - 4 : 0;
    std::uint32_t word = 0;
    for (std::size_t i = begin; i < end; ++i) word = (word << 8) | bytes[i];
    key.push_back(word);
    end = begin;
  }
  while (key.size() > 1 && key.back() == 0) key.pop_back();
  SeedWith(key);
}

void MersenneTwister::SeedWith(std::span<const std::uint32_t> key) {
  state_[0] = 19650218u;
  for (std::size_t i = 1; i < kSize; ++i)
    state_[i] = 1812433253u * (state_[i - 1] ^ (state_[i - 1] >> 30)) + static_cast<std::uint32_t>(i);
  std::size_t i = 1;
  std::size_t j = 0;
  for (std::size_t k = std::max(kSize, key.size()); k; --k) {
    state_[i] = (state_[i] ^ ((state_[i - 1] ^ (state_[i - 1] >> 30)) * 1664525u)) + key[j] + static_cast<std::uint32_t>(j);
    if (++i >= kSize) {
      state_[0] = state_[kSize - 1];
      i = 1;
    }
    if (++j >= key.size()) j = 0;
  }
  for (std::size_t k = kSize - 1; k; --k) {
    state_[i] = (state_[i] ^ ((state_[i - 1] ^ (state_[i - 1] >> 30)) * 1566083941u)) - static_cast<std::uint32_t>(i);
    if (++i >= kSize) {
      state_[0] = state_[kSize - 1];
      i = 1;
    }
  }
  state_[0] = 0x80000000u;
  at_ = kSize;
  has_spare_ = false;
}

std::uint32_t MersenneTwister::Next() {
  if (at_ >= kSize) {
    for (std::size_t k = 0; k < kSize; ++k) {
      const std::uint32_t y = (state_[k] & 0x80000000u) | (state_[(k + 1) % kSize] & 0x7fffffffu);
      state_[k] = state_[(k + kShift) % kSize] ^ (y >> 1) ^ ((y & 1u) ? 0x9908b0dfu : 0u);
    }
    at_ = 0;
  }
  std::uint32_t y = state_[at_++];
  y ^= y >> 11;
  y ^= (y << 7) & 0x9d2c5680u;
  y ^= (y << 15) & 0xefc60000u;
  y ^= y >> 18;
  return y;
}

double MersenneTwister::Random() {
  const std::uint32_t a = Next() >> 5;
  const std::uint32_t b = Next() >> 6;
  return (a * 67108864.0 + b) * (1.0 / 9007199254740992.0);
}

double MersenneTwister::Uniform(double low, double high) { return low + (high - low) * Random(); }

double MersenneTwister::Gauss(double mean, double deviation) {
  double z = 0.0;
  if (has_spare_) {
    has_spare_ = false;
    z = spare_;
  } else {
    const double turn = Random() * (2.0 * numeric::kPi);
    const double radius = std::sqrt(-2.0 * std::log(1.0 - Random()));
    z = std::cos(turn) * radius;
    spare_ = std::sin(turn) * radius;
    has_spare_ = true;
  }
  return mean + z * deviation;
}

double MersenneTwister::NormalVariate(double mean, double deviation) {
  static const double kMagic = 4 * std::exp(-0.5) / std::sqrt(2.0);
  double z = 0.0;
  for (;;) {
    const double u1 = Random();
    const double u2 = 1.0 - Random();
    z = kMagic * (u1 - 0.5) / u2;
    const double zz = z * z / 4.0;
    if (zz <= -std::log(u2)) break;
  }
  return mean + z * deviation;
}

double MersenneTwister::LogNormalVariate(double mean, double deviation) {
  return std::exp(NormalVariate(mean, deviation));
}

double MersenneTwister::ExponentialVariate(double rate) { return -std::log(1.0 - Random()) / rate; }

double MersenneTwister::Triangular(double low, double high, double mode) {
  double u = Random();
  if (high == low) return low;
  double c = (mode - low) / (high - low);
  if (u > c) {
    u = 1.0 - u;
    c = 1.0 - c;
    std::swap(low, high);
  }
  return low + (high - low) * std::sqrt(u * c);
}

std::uint64_t MersenneTwister::Bits(int count) {
  if (count < 0 || count > 64) throw std::invalid_argument("number of bits must be between 0 and 64");
  if (count == 0) return 0;
  if (count <= 32) return Next() >> (32 - count);
  std::uint64_t value = Next();
  std::uint32_t high = Next();
  if (count < 64) high >>= 64 - count;
  return value | (static_cast<std::uint64_t>(high) << 32);
}

std::uint64_t MersenneTwister::Below(std::uint64_t limit) {
  if (limit == 0) throw std::invalid_argument("the range to draw from is empty");
  const int bits = static_cast<int>(std::bit_width(limit));
  std::uint64_t value = Bits(bits);
  while (value >= limit) value = Bits(bits);
  return value;
}

std::int64_t MersenneTwister::Integer(std::int64_t first, std::int64_t last) {
  if (last < first) throw std::invalid_argument("empty range for randint");
  return first + static_cast<std::int64_t>(Below(static_cast<std::uint64_t>(last - first) + 1));
}

std::vector<std::size_t> MersenneTwister::SamplePlaces(std::size_t count, std::size_t take) {
  if (take > count) throw std::invalid_argument("Sample larger than population or is negative");
  std::vector<std::size_t> places(take);
  std::size_t set_size = 21;
  if (take > 5) set_size += static_cast<std::size_t>(std::pow(4.0, std::ceil(std::log(static_cast<double>(take * 3)) / std::log(4.0))));
  if (count <= set_size) {
    std::vector<std::size_t> pool(count);
    for (std::size_t i = 0; i < count; ++i) pool[i] = i;
    for (std::size_t i = 0; i < take; ++i) {
      const auto j = static_cast<std::size_t>(Below(count - i));
      places[i] = pool[j];
      pool[j] = pool[count - i - 1];
    }
  } else {
    std::unordered_set<std::size_t> selected;
    for (std::size_t i = 0; i < take; ++i) {
      auto j = static_cast<std::size_t>(Below(count));
      while (selected.contains(j)) j = static_cast<std::size_t>(Below(count));
      selected.insert(j);
      places[i] = j;
    }
  }
  return places;
}

std::vector<std::size_t> MersenneTwister::WeightedPlaces(std::span<const double> weights, std::size_t take) {
  std::vector<double> cumulative;
  cumulative.reserve(weights.size());
  double running = 0.0;
  for (std::size_t i = 0; i < weights.size(); ++i) {
    running = i == 0 ? weights[0] : running + weights[i];
    cumulative.push_back(running);
  }
  if (cumulative.empty()) throw std::out_of_range("the population is empty");
  const double total = cumulative.back() + 0.0;
  if (total <= 0.0) throw std::invalid_argument("Total of weights must be greater than zero");
  if (!std::isfinite(total)) throw std::invalid_argument("Total of weights must be finite");
  const std::size_t last = cumulative.size() - 1;
  std::vector<std::size_t> places(take);
  for (std::size_t i = 0; i < take; ++i) {
    const double drawn = Random() * total;
    const auto at = std::upper_bound(cumulative.begin(), cumulative.begin() + static_cast<std::ptrdiff_t>(last), drawn);
    places[i] = static_cast<std::size_t>(at - cumulative.begin());
  }
  return places;
}

}  // namespace aerodt::foundation::random
