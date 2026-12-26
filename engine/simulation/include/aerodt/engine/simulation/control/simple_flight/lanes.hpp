#pragma once
// Four doubles at a time. Every lane does the IEEE operation of the scalar line it stands for, so its
// bits are those of the scalar code. SSE2 belongs to every x86-64 processor; elsewhere plain doubles.

#include <cmath>
#include <cstddef>

#if defined(_M_X64) || defined(__SSE2__)
#include <emmintrin.h>
#define AERODT_LANES_SSE2 1
#endif

#include "aerodt/foundation/math/quaternion.hpp"

namespace aerodt::engine::simulation::control::simple_flight::lanes {

#if defined(AERODT_LANES_SSE2)
struct Four {
  __m128d low, high;

  static Four Load(const double* from) noexcept { return {_mm_loadu_pd(from), _mm_loadu_pd(from + 2)}; }
  static Four All(double value) noexcept { return {_mm_set1_pd(value), _mm_set1_pd(value)}; }
  static Four Of(double a, double b, double c, double d) noexcept { return {_mm_set_pd(b, a), _mm_set_pd(d, c)}; }
  void Store(double* to) const noexcept { _mm_storeu_pd(to, low); _mm_storeu_pd(to + 2, high); }

  friend Four operator+(const Four& a, const Four& b) noexcept { return {_mm_add_pd(a.low, b.low), _mm_add_pd(a.high, b.high)}; }
  friend Four operator-(const Four& a, const Four& b) noexcept { return {_mm_sub_pd(a.low, b.low), _mm_sub_pd(a.high, b.high)}; }
  friend Four operator*(const Four& a, const Four& b) noexcept { return {_mm_mul_pd(a.low, b.low), _mm_mul_pd(a.high, b.high)}; }
  friend Four operator/(const Four& a, const Four& b) noexcept { return {_mm_div_pd(a.low, b.low), _mm_div_pd(a.high, b.high)}; }
  [[nodiscard]] Four Root() const noexcept { return {_mm_sqrt_pd(low), _mm_sqrt_pd(high)}; }
};
#else
struct Four {
  double lane[4];

  static Four Load(const double* from) noexcept { return {{from[0], from[1], from[2], from[3]}}; }
  static Four All(double value) noexcept { return {{value, value, value, value}}; }
  static Four Of(double a, double b, double c, double d) noexcept { return {{a, b, c, d}}; }
  void Store(double* to) const noexcept { for (std::size_t i = 0; i < 4; ++i) to[i] = lane[i]; }

  friend Four operator+(const Four& a, const Four& b) noexcept { return {{a.lane[0] + b.lane[0], a.lane[1] + b.lane[1], a.lane[2] + b.lane[2], a.lane[3] + b.lane[3]}}; }
  friend Four operator-(const Four& a, const Four& b) noexcept { return {{a.lane[0] - b.lane[0], a.lane[1] - b.lane[1], a.lane[2] - b.lane[2], a.lane[3] - b.lane[3]}}; }
  friend Four operator*(const Four& a, const Four& b) noexcept { return {{a.lane[0] * b.lane[0], a.lane[1] * b.lane[1], a.lane[2] * b.lane[2], a.lane[3] * b.lane[3]}}; }
  friend Four operator/(const Four& a, const Four& b) noexcept { return {{a.lane[0] / b.lane[0], a.lane[1] / b.lane[1], a.lane[2] / b.lane[2], a.lane[3] / b.lane[3]}}; }
  [[nodiscard]] Four Root() const noexcept { return {{std::sqrt(lane[0]), std::sqrt(lane[1]), std::sqrt(lane[2]), std::sqrt(lane[3])}}; }
};
#endif

// Four vectors, with the operators of foundation::math::Vector3.
struct Vector4 {
  Four x, y, z;

  using Vector3 = foundation::math::Vector3;
  static Vector4 All(const Vector3& v) noexcept { return {Four::All(v.x), Four::All(v.y), Four::All(v.z)}; }
  static Vector4 Of(const Vector3& a, const Vector3& b, const Vector3& c, const Vector3& d) noexcept {
    return {Four::Of(a.x, b.x, c.x, d.x), Four::Of(a.y, b.y, c.y, d.y), Four::Of(a.z, b.z, c.z, d.z)};
  }

  friend Vector4 operator+(const Vector4& a, const Vector4& b) noexcept { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
  friend Vector4 operator-(const Vector4& a, const Vector4& b) noexcept { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
  friend Vector4 operator*(const Vector4& a, const Four& scale) noexcept { return {a.x * scale, a.y * scale, a.z * scale}; }
  [[nodiscard]] Vector4 Cross(const Vector4& b) const noexcept {
    return {y * b.z - z * b.y, z * b.x - x * b.z, x * b.y - y * b.x};
  }
};

// Storage for `size` vectors, one component after the other.
template <std::size_t size>
struct Vectors {
  static_assert(size % 4 == 0);
  alignas(16) double x[size], y[size], z[size];

  [[nodiscard]] Vector4 At(std::size_t first) const noexcept { return {Four::Load(x + first), Four::Load(y + first), Four::Load(z + first)}; }
  void Put(std::size_t first, const Vector4& four) noexcept { four.x.Store(x + first); four.y.Store(y + first); four.z.Store(z + first); }
  [[nodiscard]] foundation::math::Vector3 operator[](std::size_t i) const noexcept { return {x[i], y[i], z[i]}; }
  void Set(std::size_t i, const foundation::math::Vector3& v) noexcept { x[i] = v.x; y[i] = v.y; z[i] = v.z; }
};

// Four unit rotations: the terms of foundation::math::UnitRotation::Of in the same order.
class Rotation4 {
 public:
  Rotation4() = default;
  Rotation4(const Four& w, const Four& x, const Four& y, const Four& z) noexcept
      : w_(w), x_(x), y_(y), z_(z), back_x_(Four::All(-0.0) - x), back_y_(Four::All(-0.0) - y), back_z_(Four::All(-0.0) - z),
        zero_w_(w * Four::All(0.0)), zero_x_(x * Four::All(0.0)), zero_y_(y * Four::All(0.0)), zero_z_(z * Four::All(0.0)) {}
  explicit Rotation4(const foundation::math::UnitRotation& one) noexcept
      : Rotation4(Four::All(one.Unit().w), Four::All(one.Unit().x), Four::All(one.Unit().y), Four::All(one.Unit().z)) {}

  [[nodiscard]] Vector4 Of(const Vector4& v) const noexcept {
    const Four w = zero_w_ - x_ * v.x - y_ * v.y - z_ * v.z;
    const Four x = w_ * v.x + zero_x_ + y_ * v.z - z_ * v.y;
    const Four y = w_ * v.y - x_ * v.z + zero_y_ + z_ * v.x;
    const Four z = w_ * v.z + x_ * v.y - y_ * v.x + zero_z_;
    return {w * back_x_ + x * w_ + y * back_z_ - z * back_y_,
            w * back_y_ - x * back_z_ + y * w_ + z * back_x_,
            w * back_z_ + x * back_y_ - y * back_x_ + z * w_};
  }

 private:
  Four w_, x_, y_, z_, back_x_, back_y_, back_z_, zero_w_, zero_x_, zero_y_, zero_z_;
};

}  // namespace aerodt::engine::simulation::control::simple_flight::lanes
