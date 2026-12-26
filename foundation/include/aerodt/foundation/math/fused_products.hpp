#pragma once

// A matrix times a vector to the last bit as numpy's `@` gives it.
//
// numpy hands a matrix that lies in memory row by row to OpenBLAS, which adds each row with fused multiply-add (FMA3, every
// processor since 2013), the middle term first. The transposed view of such a matrix it adds plainly from left to right. Both
// sums begin with 0.0, so nothing comes out as -0.0, which a later atan2 would turn into the opposite angle.
//
// `Matrix3 * Vector3` differs from both in the last bit now and then. Use these where a result is compared with one of numpy.

#include <cmath>

#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::foundation::math {

// One row (a, b, c) of `matrix @ vector`.
[[nodiscard]] inline double FusedRow(double a, double b, double c, const Vector3& vector) {
  return std::fma(c, vector.z, std::fma(a, vector.x, b * vector.y)) + 0.0;
}

// `matrix @ vector`
[[nodiscard]] inline Vector3 FusedProduct(const Matrix3& matrix, const Vector3& vector) {
  return {FusedRow(matrix(0, 0), matrix(0, 1), matrix(0, 2), vector),
          FusedRow(matrix(1, 0), matrix(1, 1), matrix(1, 2), vector),
          FusedRow(matrix(2, 0), matrix(2, 1), matrix(2, 2), vector)};
}

// `matrix.T @ vector`
[[nodiscard]] constexpr Vector3 TransposedProduct(const Matrix3& matrix, const Vector3& vector) {
  const auto column = [&](int j) { return 0.0 + matrix(0, j) * vector.x + matrix(1, j) * vector.y + matrix(2, j) * vector.z; };
  return {column(0), column(1), column(2)};
}

}  // namespace aerodt::foundation::math
