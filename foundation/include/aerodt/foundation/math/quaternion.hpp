#pragma once

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::foundation::math {

struct Quaternion {
  double w{1.0};
  double x{};
  double y{};
  double z{};

  [[nodiscard]] constexpr Quaternion operator*(const Quaternion& other) const noexcept {
    return {
        w * other.w - x * other.x - y * other.y - z * other.z,
        w * other.x + x * other.w + y * other.z - z * other.y,
        w * other.y - x * other.z + y * other.w + z * other.x,
        w * other.z + x * other.y - y * other.x + z * other.w,
    };
  }

  [[nodiscard]] Quaternion Normalized() const {
    const double norm = std::sqrt(w * w + x * x + y * y + z * z);
    if (norm <= 1e-15) {
      throw std::invalid_argument("Quaternion norm must be non-zero.");
    }
    return {w / norm, x / norm, y / norm, z / norm};
  }

  [[nodiscard]] constexpr Quaternion Conjugate() const noexcept {
    return {w, -x, -y, -z};
  }

  [[nodiscard]] Vector3 Rotate(const Vector3& vector) const;

  [[nodiscard]] bool IsFinite() const noexcept {
    return Finite(w) && Finite(x) && Finite(y) && Finite(z);
  }

  [[nodiscard]] static Quaternion FromAxisAngle(
      const Vector3& unit_axis, double angle_rad) noexcept {
    const double half_angle = angle_rad * 0.5;
    const double sine = std::sin(half_angle);
    return {std::cos(half_angle), unit_axis.x * sine, unit_axis.y * sine, unit_axis.z * sine};
  }

  // Cosine and sine of half an angle, the form in which the rotation below takes it.
  // A search that varies the pitch alone keeps those of roll and yaw.
  struct HalfAngle {
    explicit HalfAngle(double angle_rad) noexcept
        : cosine(std::cos(angle_rad * 0.5)), sine(std::sin(angle_rad * 0.5)) {}
    double cosine, sine;
  };

  // Body-to-NED rotation from roll, pitch and yaw applied in ZYX order: the
  // inverse of the roll/pitch/yaw read back by the SimpleFlight ground-truth
  // estimator, and the same formula the model package compiler uses.
  [[nodiscard]] static Quaternion FromRollPitchYaw(
      const HalfAngle& roll, const HalfAngle& pitch, const HalfAngle& yaw) noexcept {
    const double cr = roll.cosine, sr = roll.sine;
    const double cp = pitch.cosine, sp = pitch.sine;
    const double cy = yaw.cosine, sy = yaw.sine;
    return {cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy,
            cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy};
  }
  [[nodiscard]] static Quaternion FromRollPitchYaw(
      double roll_rad, double pitch_rad, double yaw_rad) noexcept {
    return FromRollPitchYaw(HalfAngle(roll_rad), HalfAngle(pitch_rad), HalfAngle(yaw_rad));
  }
};

// A rotation normalised once, for turning many vectors.
class UnitRotation {
 public:
  UnitRotation() = default;
  explicit UnitRotation(const Quaternion& rotation)
      : unit_(rotation.Normalized()), back_(unit_.Conjugate()) {}

  // unit * {0, v} * back, written out; the scalar part of the result is not needed.
  [[nodiscard]] Vector3 Of(const Vector3& v) const noexcept {
    const Quaternion& q = unit_;
    const Quaternion& r = back_;
    const double w = q.w * 0.0 - q.x * v.x - q.y * v.y - q.z * v.z;
    const double x = q.w * v.x + q.x * 0.0 + q.y * v.z - q.z * v.y;
    const double y = q.w * v.y - q.x * v.z + q.y * 0.0 + q.z * v.x;
    const double z = q.w * v.z + q.x * v.y - q.y * v.x + q.z * 0.0;
    return {w * r.x + x * r.w + y * r.z - z * r.y,
            w * r.y - x * r.z + y * r.w + z * r.x,
            w * r.z + x * r.y - y * r.x + z * r.w};
  }
  [[nodiscard]] UnitRotation Inverse() const noexcept {
    UnitRotation inverse;
    inverse.unit_ = back_;
    inverse.back_ = unit_;
    return inverse;
  }
  [[nodiscard]] const Quaternion& Unit() const noexcept { return unit_; }

 private:
  Quaternion unit_{}, back_{};
};

inline Vector3 Quaternion::Rotate(const Vector3& vector) const {
  return UnitRotation(*this).Of(vector);
}

[[nodiscard]] inline bool SameBits(const Quaternion& a, const Quaternion& b) noexcept {
  return SameBits(a.w, b.w) && SameBits(a.x, b.x) && SameBits(a.y, b.y) && SameBits(a.z, b.z);
}

}  // namespace aerodt::foundation::math
