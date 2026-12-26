#pragma once

// Turning rays and mounts, to the last bit as numpy's `@` did (OpenBLAS adds the products with a fused multiply-add, in an
// order of its own for each shape of operand). Whether a ray still reaches something decides how many random numbers the sweep
// draws next, so one different last bit would give all the noise after it to other rays.

#include <cmath>
#include <cstddef>

#include "aerodt/foundation/math/fused_products.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation::landing_assist {

// a0 * b0 + a1 * b1 + a2 * b2 as it comes out of a product of two matrices. The sum starts from 0.0, so it is never -0.0.
[[nodiscard]] inline double FusedSum(double a0, double b0, double a1, double b1, double a2, double b2) {
  return std::fma(a2, b2, std::fma(a1, b1, a0 * b0)) + 0.0;
}

[[nodiscard]] inline foundation::math::Matrix3 Product(const foundation::math::Matrix3& a, const foundation::math::Matrix3& b) {
  foundation::math::Matrix3 product;
  for (int row = 0; row < 3; ++row) {
    for (int column = 0; column < 3; ++column)
      product.values[static_cast<std::size_t>(row * 3 + column)] =
          FusedSum(a(row, 0), b(0, column), a(row, 1), b(1, column), a(row, 2), b(2, column));
  }
  return product;
}

// One of several rays, turned.
[[nodiscard]] inline foundation::math::Vector3 Turned(const foundation::math::Matrix3& r, const foundation::math::Vector3& d) {
  return {FusedSum(r(0, 0), d.x, r(0, 1), d.y, r(0, 2), d.z), FusedSum(r(1, 0), d.x, r(1, 1), d.y, r(1, 2), d.z),
          FusedSum(r(2, 0), d.x, r(2, 1), d.y, r(2, 2), d.z)};
}

// One of the `count` rays of a sensor, turned. numpy multiplies a single ray as a vector, which adds in another order.
[[nodiscard]] inline foundation::math::Vector3 TurnedRay(const foundation::math::Matrix3& r,
                                                         const foundation::math::Vector3& ray, std::size_t count) {
  return count == 1 ? foundation::math::FusedProduct(r, ray) : Turned(r, ray);
}

// Body (x forward, y left, z up) to deck: yaw about z, nose up by pitch, right wing down by roll.
[[nodiscard]] inline foundation::math::Matrix3 BodyToDeck(double yaw_deg, double pitch_deg, double roll_deg) {
  using foundation::math::Matrix3;
  using foundation::numeric::Radians;
  const double yaw = Radians(yaw_deg);
  const double pitch = Radians(pitch_deg);
  const double roll = Radians(roll_deg);
  const double cz = std::cos(yaw), sz = std::sin(yaw);
  const double cp = std::cos(-pitch), sp = std::sin(-pitch);
  const double cr = std::cos(roll), sr = std::sin(roll);
  const Matrix3 about_z{{{cz, -sz, 0.0, sz, cz, 0.0, 0.0, 0.0, 1.0}}};
  const Matrix3 about_y{{{cp, 0.0, sp, 0.0, 1.0, 0.0, -sp, 0.0, cp}}};
  const Matrix3 about_x{{{1.0, 0.0, 0.0, 0.0, cr, -sr, 0.0, sr, cr}}};
  return Product(Product(about_z, about_y), about_x);
}

}  // namespace aerodt::engine::simulation::landing_assist
