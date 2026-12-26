#pragma once

// How a drone answers its pilot, the wind a pilot sets, and the four drawn panels of the KP2C.

#include <array>
#include <optional>
#include <string_view>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// How sharply the sticks act: for filming, for every day, all the aircraft can do.
enum class PilotMode { kCinema, kNormal, kSport };

// Share of the aircraft's own speed, climb and turn rate that a full stick asks for.
struct ModeLimits {
  double horizontal{};
  double vertical{};
  double yaw{};
};

[[nodiscard]] ModeLimits LimitsOf(PilotMode mode);
[[nodiscard]] std::string_view NameOf(PilotMode mode);  // "cinema", "normal", "sport"
[[nodiscard]] std::optional<PilotMode> PilotModeOf(std::string_view name);

// Left aileron, right aileron, left ruddervator, right ruddervator of the KP2C as it is drawn: degrees, positive with the
// trailing edge down, held at the stops of the built aircraft.
using PanelAngles = std::array<double, 4>;
// How far each of them turns either way.
inline constexpr PanelAngles kPanelStopsDeg{20.0, 20.0, 23.0, 23.0};

// On the runway. The two panels of the V tail share the elevator and take the rudder opposite ways.
[[nodiscard]] PanelAngles RunwayPanels(const engine::contracts::RunwaySurfaces& surfaces);

// On the field, where the flight model has one surface on each wing and one on the tail, positive with the trailing edge up,
// and turns the nose with its rotors: both ruddervators follow the one on the tail.
//
// The model drives its surfaces to their stops for seconds at speeds where they carry almost nothing. Below the speed at
// which the wing takes over an angle is therefore drawn by the share of the dynamic pressure there is.
[[nodiscard]] PanelAngles FieldPanels(const engine::contracts::WingTailSurfaces& surfaces, double airspeed_mps,
                                      double wing_speed_mps);

// The air's velocity for a wind setting: true for the light wind of before, false for none, or the record {speed_mps, from_deg}
// with up to 15 m/s from a bearing. Anything else is a std::invalid_argument for the pilot.
[[nodiscard]] engine::contracts::WindVelocity WindFrom(const foundation::records::Json& setting);

}  // namespace aerodt::solutions::aam::flight_simulation
