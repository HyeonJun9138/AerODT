#pragma once

// The random numbers of numpy.random.default_rng(seed), draw for draw, so that a seed still gives the sensor noise, the lost
// returns and the dust it gave when they were drawn with numpy.
//
// The generator is PCG64 (O'Neill's XSL-RR 128/64), seeded through numpy's SeedSequence. Every draw takes a whole number of
// steps of one stream: code that wants the same numbers has to ask for the same draws in the same order.
// Written after numpy 2.5.3; its licences are in NOTICE.txt.

#include <cstdint>

namespace aerodt::foundation::random {

class NumpyGenerator {
 public:
  // Where the stream is: `state` and `inc` of numpy's `bit_generator.state`, two numbers of 128 bits.
  struct State {
    std::uint64_t high{};
    std::uint64_t low{};
    std::uint64_t increment_high{};
    std::uint64_t increment_low{};
    friend bool operator==(const State&, const State&) = default;
  };

  explicit NumpyGenerator(std::uint64_t seed);
  // Goes on where another generator stands, one of numpy itself for example.
  explicit NumpyGenerator(const State& state) : state_(state) {}
  [[nodiscard]] const State& Position() const { return state_; }

  // rng.random(): [0, 1) with 53 bits.
  [[nodiscard]] double Random();
  // rng.uniform(low, high). Refuses high < low and a range that is not finite, as numpy does.
  [[nodiscard]] double Uniform(double low, double high);
  // rng.normal(mean, deviation), by the ziggurat method. Refuses a negative deviation.
  [[nodiscard]] double Normal(double mean, double deviation);
  // rng.poisson(expected). An expected count of zero draws nothing from the stream; a negative one is refused.
  [[nodiscard]] std::int64_t Poisson(double expected);

 private:
  void Step();
  [[nodiscard]] std::uint64_t Next();
  [[nodiscard]] double StandardNormal();

  State state_;
};

}  // namespace aerodt::foundation::random
