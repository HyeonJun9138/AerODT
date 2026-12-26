#pragma once

// What both sources of the runtime know of the plant's properties: their names, their units and how a group of them is taken
// apart again.

#include <array>
#include <cstddef>
#include <span>
#include <string>

#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::runtime {

inline constexpr double kFoot = 0.3048;
inline constexpr double kPoundForce = 4.4482216152605;
inline constexpr double kPoundPerSquareFoot = kPoundForce / (kFoot * kFoot);

inline constexpr std::array<const char*, 3> kSurfaceNames{"aileron", "left-ruddervator", "right-ruddervator"};
inline constexpr std::array<const char*, 3> kWindNames{"atmosphere/wind-north-fps", "atmosphere/wind-east-fps",
                                                       "atmosphere/wind-down-fps"};

[[nodiscard]] inline std::string EnginePath(std::size_t rotor) {
  return rotor == 0 ? "propulsion/engine/" : "propulsion/engine[" + std::to_string(rotor) + "]/";
}

inline constexpr std::size_t kMeasuredCount = 44;

// Hands out the numbers of a group in the order of its names.
class Taken {
 public:
  explicit Taken(std::span<const double> values) : next_(values.data()) {}

  [[nodiscard]] double Number() { return *next_++; }
  [[nodiscard]] foundation::math::Vector3 Vector(double unit = 1.0) {
    const double x = Number() * unit, y = Number() * unit, z = Number() * unit;
    return {x, y, z};
  }
  template <std::size_t Count>
  [[nodiscard]] std::array<double, Count> List(double unit = 1.0) {
    std::array<double, Count> values;
    for (double& value : values) value = Number() * unit;
    return values;
  }

 private:
  const double* next_;
};

}  // namespace aerodt::engine::runtime
