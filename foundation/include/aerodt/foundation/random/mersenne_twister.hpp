#pragma once

// The random numbers of Python's random.Random, so that a saved seed always gives the same
// demand, passengers and delays.

#include <array>
#include <cstdint>
#include <span>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <vector>

namespace aerodt::foundation::random {

class MersenneTwister {
 public:
  explicit MersenneTwister(std::int64_t seed);
  explicit MersenneTwister(std::string_view seed);  // random.Random("text"), version 2 seeding

  // [0, 1) with 53 bits.
  [[nodiscard]] double Random();
  [[nodiscard]] double Uniform(double low, double high);
  // Box-Muller in pairs: the second value of a pair is kept for the next call.
  [[nodiscard]] double Gauss(double mean, double deviation);
  // Kinderman and Monahan; draws a different sequence than Gauss.
  [[nodiscard]] double NormalVariate(double mean, double deviation);
  [[nodiscard]] double LogNormalVariate(double mean, double deviation);
  [[nodiscard]] double ExponentialVariate(double rate);
  [[nodiscard]] double Triangular(double low, double high, double mode);
  [[nodiscard]] std::uint64_t Bits(int count);  // getrandbits, 0..64 bits
  // A whole number below `limit` (> 0): what choice(), shuffle() and randrange() draw with.
  [[nodiscard]] std::uint64_t Below(std::uint64_t limit);
  [[nodiscard]] std::int64_t Integer(std::int64_t first, std::int64_t last);  // randint: both ends included

  template <typename T>
  [[nodiscard]] const T& Choice(std::span<const T> items) {
    if (items.empty()) throw std::out_of_range("Cannot choose from an empty sequence");
    return items[static_cast<std::size_t>(Below(items.size()))];
  }
  template <typename T>
  [[nodiscard]] const T& Choice(const std::vector<T>& items) {
    return Choice(std::span<const T>(items));
  }
  template <typename T>
  void Shuffle(std::vector<T>& items) {
    for (std::size_t i = items.size(); i-- > 1;) {
      const auto j = static_cast<std::size_t>(Below(i + 1));
      using std::swap;
      swap(items[i], items[j]);
    }
  }
  // Places drawn without repetition by sample(range(count), take).
  [[nodiscard]] std::vector<std::size_t> SamplePlaces(std::size_t count, std::size_t take);
  // Places drawn by choices(population, weights, k=take).
  [[nodiscard]] std::vector<std::size_t> WeightedPlaces(std::span<const double> weights, std::size_t take);

 private:
  void SeedWith(std::span<const std::uint32_t> key);
  [[nodiscard]] std::uint32_t Next();

  std::array<std::uint32_t, 624> state_{};
  std::size_t at_{624};
  bool has_spare_{false};
  double spare_{0.0};
};

}  // namespace aerodt::foundation::random
