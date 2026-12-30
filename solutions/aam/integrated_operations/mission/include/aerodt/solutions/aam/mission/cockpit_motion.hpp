#pragma once

// A flight by hand as its helpers see it (the holds, the autopilot): what the pilot does with stick and lever, how the
// aircraft moved when it last reported, and the flat ground both are measured on.

#include <array>
#include <string>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/flight_mode.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::geodesy::Geodetic;
using models::FlightMode;

// How far a stick must move before the pilot is taken to be flying again, whatever flies for them.
inline constexpr double kStickRelease = 0.18;

// Stick and lever as the page sent them. PilotVehicleCommand::Validate refuses what is out of range and a mode nobody can fly.
struct PilotInput {
  double throttle{};  // 0 to 1
  double roll{};      // -1 to 1, like the two below; to the right is positive
  double pitch{};     // nose up is positive
  double yaw{};
  std::string flight_mode{"multirotor"};  // what the pilot asks for; the other one is "fixed_wing"
  bool direct_power{};                    // the throttle is the thrust itself: a stick or the lever of the cabin
};

// The last sample of the aircraft, as far as somebody who writes the stick has to look at it.
struct AircraftMotion {
  Geodetic position;
  bool airborne{};
  FlightMode mode{FlightMode::kMultirotor};  // how it flies now, from where its rotors point
  double tilt_deg{};                         // 0 is up, 90 is forward
  double heading_deg{};
  double speed_mps{};                        // in space, not over the ground
  std::array<double, 3> velocity_ned_mps{};  // north, east, DOWN
};

// Metres from the start point of the flight, on a flat earth: the frame the aircraft library of a cockpit flies in.
struct LocalPosition {
  double north_m{};
  double east_m{};
  double down_m{};

  friend bool operator==(const LocalPosition&, const LocalPosition&) = default;
};
[[nodiscard]] LocalPosition LocalPositionOf(const Geodetic& place, const Geodetic& origin);

}  // namespace aerodt::solutions::aam::mission
