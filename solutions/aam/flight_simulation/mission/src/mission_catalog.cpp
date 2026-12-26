#include "aerodt/solutions/aam/flight_simulation/mission_catalog.hpp"

#include <cmath>
#include <cstddef>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::WindVelocity;
using foundation::numeric::ClampOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::Json;

struct NamedMode {
  std::string_view name;
  ModeLimits limits;
};
// In the order of PilotMode.
constexpr NamedMode kModes[] = {{"cinema", {.28, .42, .40}}, {"normal", {.62, .72, .67}}, {"sport", {1.0, 1.0, 1.0}}};

constexpr WindVelocity kLightWind{2.6, -.9, 0.0};
constexpr const char* kWrongWind = "바람 설정 형식이 올바르지 않습니다.";

PanelAngles HeldAtStops(const PanelAngles& angles) {
  PanelAngles held{};
  for (std::size_t i = 0; i < held.size(); ++i) held[i] = ClampOf(angles[i], -kPanelStopsDeg[i], kPanelStopsDeg[i]);
  return held;
}

}  // namespace

ModeLimits LimitsOf(PilotMode mode) { return kModes[static_cast<std::size_t>(mode)].limits; }

std::string_view NameOf(PilotMode mode) { return kModes[static_cast<std::size_t>(mode)].name; }

std::optional<PilotMode> PilotModeOf(std::string_view name) {
  for (std::size_t i = 0; i < std::size(kModes); ++i) {
    if (kModes[i].name == name) return static_cast<PilotMode>(i);
  }
  return std::nullopt;
}

PanelAngles RunwayPanels(const engine::contracts::RunwaySurfaces& surfaces) {
  return HeldAtStops({surfaces.aileron_deg, -surfaces.aileron_deg, -surfaces.elevator_deg - surfaces.rudder_deg,
                      -surfaces.elevator_deg + surfaces.rudder_deg});
}

PanelAngles FieldPanels(const engine::contracts::WingTailSurfaces& surfaces, double airspeed_mps, double wing_speed_mps) {
  const double carried = MinOf(1.0, Power(airspeed_mps / wing_speed_mps, 2.0));
  PanelAngles angles{-surfaces.wing_left_deg, -surfaces.wing_right_deg, -surfaces.elevator_deg, -surfaces.elevator_deg};
  for (double& angle : angles) angle = carried * angle;
  return HeldAtStops(angles);
}

WindVelocity WindFrom(const Json& setting) {
  if (setting.IsBool()) return setting.AsBool() ? kLightWind : WindVelocity{};
  if (!setting.IsRecord()) throw std::invalid_argument(kWrongWind);
  const Json speed = setting.Get("speed_mps", 0), origin = setting.Get("from_deg", 0);
  if (!speed.IsNumber() || !origin.IsNumber()) throw std::invalid_argument(kWrongWind);
  const double speed_mps = speed.AsReal(), from_deg = origin.AsReal();
  if (!(0 <= speed_mps && speed_mps <= 15) || !(-360 <= from_deg && from_deg <= 720)) {
    throw std::invalid_argument("풍속은 0~15 m/s, 풍향은 0~360°로 정하세요.");
  }
  const double bearing = Radians(from_deg);
  // The whole number 0 has no sign to turn round.
  const double towards = speed.IsInteger() && speed_mps == 0.0 ? 0.0 : -speed_mps;
  return {towards * std::cos(bearing), towards * std::sin(bearing), 0.0};
}

}  // namespace aerodt::solutions::aam::flight_simulation
