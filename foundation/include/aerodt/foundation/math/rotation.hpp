#pragma once

#include <cmath>

#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/quaternion.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::math {

// The turn of a unit quaternion as a matrix: `RotationMatrix(attitude) * v` is what `attitude.Rotate(v)` answers, without
// normalizing again.
[[nodiscard]] constexpr Matrix3 RotationMatrix(const Quaternion& unit) noexcept {
  const auto& [w, x, y, z] = unit;
  return {{{1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + w * y),  //
            2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),  //
            2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)}}};
}

// The angles (rad) of a rotation from forward, right, down to NED, turned by yaw, then pitch, then roll.
[[nodiscard]] inline Vector3 RollPitchYaw(const Matrix3& body_to_ned) noexcept {
  const Matrix3& m = body_to_ned;
  return {std::atan2(m(2, 1), m(2, 2)), std::asin(numeric::MinOf(1., numeric::MaxOf(-1., -m(2, 0)))),
          std::atan2(m(1, 0), m(0, 0))};
}

}  // namespace aerodt::foundation::math
