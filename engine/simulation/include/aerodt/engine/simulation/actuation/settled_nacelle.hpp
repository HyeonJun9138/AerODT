#pragma once
// A nacelle that swings back to the vertical never quite arrives: its angle goes on shrinking until it is one of the
// smallest numbers there are, and the processor needs a hundred times as long for a product with one of those. Long
// before that such a product no longer changes a sum, unless the sum is zero without it. When all nacelles have settled,
// their loads may therefore be added up as if they were upright, if no sum that depends on the angle comes out as zero.

#include <bit>
#include <cmath>
#include <cstdint>

#include "aerodt/engine/contracts/wrench.hpp"
#include "aerodt/foundation/math/quaternion.hpp"

namespace aerodt::engine::simulation::actuation::settled {

using foundation::math::Quaternion;
using foundation::math::Vector3;

// Upright, or tilted about the pitch axis by less than twice this. The bits are compared because that is quick for
// every number.
inline constexpr double kHalfAngleSine = 0x1p-600;
[[nodiscard]] inline bool IsSettled(const Quaternion& rotation) noexcept {
  const auto size = [](double value) { return std::bit_cast<std::uint64_t>(value) & ~(std::uint64_t{1} << 63); };
  return size(rotation.x) == 0 && size(rotation.z) == 0 && size(rotation.y) < size(kHalfAngleSine) &&
         foundation::math::SameBits(rotation.w, 1.0);
}

// Zero, or so much that sums of products of such numbers are zero or far above every product with a settled angle.
[[nodiscard]] inline bool Plain(double value) noexcept { return value == 0.0 || std::abs(value) > 1e-15; }
[[nodiscard]] inline bool Plain(const Quaternion& q) noexcept { return Plain(q.w) && Plain(q.x) && Plain(q.y) && Plain(q.z); }
// The same for what the load of a rotor is in proportion to.
[[nodiscard]] inline bool PlainCommand(double command) noexcept { return command == 0.0 || command > 1e-6; }
[[nodiscard]] inline bool PlainDensity(double ratio) noexcept { return ratio > 1e-3; }

// An upright rotor of this kind pushes along the vertical through a hub that is off both other axes, so that its
// moments about them are not zero. `axis` is a unit vector, thrust and torque are those of full power.
[[nodiscard]] inline bool MayBeTakenAsUpright(const Vector3& axis, const Vector3& hinge, const Vector3& hinge_to_hub,
                                              double thrust, double torque) noexcept {
  const auto much = [](double value) { return std::abs(value) > 1e-3; };
  return axis.x == 0.0 && axis.y == 0.0 && std::abs(axis.z) == 1.0 && Plain(hinge_to_hub.x) && Plain(hinge_to_hub.z) &&
         much(hinge.x + hinge_to_hub.x) && much(hinge.y + hinge_to_hub.y) && much(thrust) && much(torque);
}

[[nodiscard]] inline bool HasNoZero(const Vector3& v) noexcept { return v.x != 0.0 && v.y != 0.0 && v.z != 0.0; }
// Whether this wrench of rotors that were taken as upright has the bits of the one at their exact angles. The
// moments about the other two axes always have.
[[nodiscard]] inline bool IsCertain(const contracts::Wrench& rotors, const Quaternion& body_to_ned_unit) noexcept {
  return HasNoZero(rotors.force_ned_n) && rotors.torque_body_nm.z != 0.0 && Plain(body_to_ned_unit);
}

}  // namespace aerodt::engine::simulation::actuation::settled
