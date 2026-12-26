#pragma once

// A multirotor from its package: the airframe database and the control profile, and what follows from them.
//
// The package (`models/packages/vehicles/air/multirotor/<id>/`) holds the physical description in the
// aircraft's own reference frame (origin on the ground below the centre of the rotor array, x forward, y right, z up,
// at the bottom of the skids) and the controller's profile. Everything the plant and the controller use is worked out
// here: the mass, centre of gravity and inertia tensor from the item-by-item mass breakdown; the rotor hubs, thrust
// axes and turning directions about the centre of gravity in the body frame (forward, right, down); the rotor and
// motor models; the skid contact points.

#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/dynamics/multirotor/rotor.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::dynamics::multirotor {

inline constexpr double kGravityMps2 = 9.80665;
inline constexpr double kSeaLevelDensityKgm3 = 1.225;

// A part of the aircraft, or all of it (aircraft frame, z up).
struct MassProperties {
  double mass_kg{};
  foundation::math::Vector3 centre_m;
  foundation::math::Matrix3 inertia_kgm2;  // about its own centre
};

// The bodies one entry of the mass breakdown stands for: a point, a box, a ring, spokes, a pair of skids, or the same
// part at every rotor hub.
[[nodiscard]] std::vector<MassProperties> PartsOf(const foundation::records::Json& entry,
                                                  std::span<const foundation::math::Vector3> hubs_m);
// Total mass, centre of gravity and inertia about it of a mass breakdown. `extra` is one more part, for a mass other
// than the breakdown's own.
[[nodiscard]] MassProperties MassPropertiesOf(const foundation::records::Json& breakdown,
                                              std::span<const foundation::math::Vector3> hubs_m,
                                              const std::optional<MassProperties>& extra = std::nullopt);

struct RotorLayout {
  std::vector<foundation::math::Vector3> hubs_m;
  std::vector<foundation::math::Vector3> axes;  // unit thrust axes
  std::vector<double> spin;  // +1 turning about the thrust axis (counter-clockwise from above), -1 the other way

  // From the list of rotors in an airframe document, in the aircraft frame.
  [[nodiscard]] static RotorLayout FromRecord(const foundation::records::Json& rotors);
};

// Never changed once it is built: a plant and its controller share one.
struct Airframe {
  // From the package's two documents. `mass_kg`: fly at another mass; the difference sits with the payload (added or
  // taken away at the payload's centre).
  [[nodiscard]] static Airframe FromRecord(foundation::records::Json data, foundation::records::Json profile,
                                           std::optional<double> mass_kg = std::nullopt);

  std::string id;
  std::string name;
  foundation::records::Json data;     // airframe.json, for the parts read elsewhere: battery, skids
  foundation::records::Json profile;  // profile.json, for the controller and the runtime

  double mass_kg{};
  foundation::math::Vector3 centre_m;  // the centre of gravity in the aircraft frame (z up)
  // From here on in the body frame (forward, right, down) and about the centre of gravity.
  foundation::math::Matrix3 inertia_kgm2;
  std::vector<std::string> rotor_ids;
  RotorLayout layout;
  std::vector<foundation::math::Vector3> contacts_m;  // where the skids touch the ground
  foundation::math::Vector3 drag_area_m2;             // against air along each body axis
  foundation::math::Vector3 drag_centre_m;
  RotorSet rotors;
  MotorSet motors;
  double download_share{};  // of the lift, pushing down on the airframe in the rotors' wake at hover
  double download_fade_mps{};
  double hotel_load_w{};

  [[nodiscard]] double Weight() const { return mass_kg * kGravityMps2; }
  [[nodiscard]] std::size_t RotorCount() const { return rotor_ids.size(); }
  // Height of the centre of gravity above the skid bottoms.
  [[nodiscard]] double CentreHeight() const { return centre_m.z; }
  // Rotor speed (rad/s) when all rotors share the weight equally in still air, the airframe's download included.
  [[nodiscard]] double HoverSpeed(double density_kgm3 = kSeaLevelDensityKgm3) const;
  // Rotor torque over speed squared in still air (N m s^2): the torque grows with the square of the speed.
  [[nodiscard]] double AeroTorqueCoefficient(double density_kgm3 = kSeaLevelDensityKgm3) const;
  // Open-circuit voltage of the battery at a state of charge.
  [[nodiscard]] double BusVoltage(double soc) const;
  // The numbers that follow from the package, rounded as the package keeps them next to its inputs (airframe.json
  // "derived"; tools/volocity_package.py writes it and a test checks that it is current).
  [[nodiscard]] foundation::records::Json Derived(double density_kgm3 = kSeaLevelDensityKgm3) const;
};

}  // namespace aerodt::engine::dynamics::multirotor
