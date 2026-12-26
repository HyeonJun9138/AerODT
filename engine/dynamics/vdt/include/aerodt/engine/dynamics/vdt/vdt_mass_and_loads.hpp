#pragma once

// What the parts of a VDT aircraft hand to its rigid body: a mass, and forces with their moments. In a header of its own, so
// that rotors, wings and wheels need not know the rigid body.

#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

// Of the whole aircraft, about its centre of gravity and in body axes. The delivery takes the aircraft as symmetric: of the
// products of inertia it knows this one.
struct MassProperties {
  double mass_kg{};
  double inertia_xx_kg_m2{};
  double inertia_yy_kg_m2{};
  double inertia_zz_kg_m2{};
  double inertia_xz_kg_m2{};
};

// A force and the moment about the centre of gravity, in body axes: x forward, y to the right, z down.
struct BodyLoads {
  foundation::math::Vector3 force_body_n{};
  foundation::math::Vector3 moment_body_nm{};
};

}  // namespace aerodt::engine::dynamics::vdt
