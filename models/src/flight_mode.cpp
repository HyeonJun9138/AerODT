#include "aerodt/models/flight_mode.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <iterator>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

namespace numeric = foundation::numeric;

namespace {

// In the order of the enumeration.
constexpr std::array<std::string_view, 15> kStageNames{
    "parked", "gate_out", "gate_in",   "charge", "boarding",    "alighting", "takeoff", "climb",
    "cruise", "descent",  "hold_exit", "hold",   "hold_return", "landing",   "manual"};

}  // namespace

FlightStage StageOf(std::string_view name) {
  const auto found = std::find(kStageNames.begin(), kStageNames.end(), name);
  return static_cast<FlightStage>(std::distance(kStageNames.begin(), found));  // one past the last name is kOther
}

std::string_view NameOf(FlightStage stage) {
  const auto index = static_cast<std::size_t>(stage);
  return index < kStageNames.size() ? kStageNames[index] : std::string_view();
}

bool OnGround(FlightStage stage) {
  switch (stage) {
    case FlightStage::kParked:
    case FlightStage::kGateOut:
    case FlightStage::kGateIn:
    case FlightStage::kCharge:
    case FlightStage::kBoarding:
    case FlightStage::kAlighting:
      return true;
    default:
      return false;
  }
}

std::string_view NameOf(FlightMode mode) {
  switch (mode) {
    case FlightMode::kGround: return "ground";
    case FlightMode::kMultirotor: return "multirotor";
    case FlightMode::kTransition: return "transition";
    case FlightMode::kFixedWing: return "fixed_wing";
  }
  return {};
}

std::string_view LabelOf(FlightMode mode) {
  switch (mode) {
    case FlightMode::kGround: return "지상";
    case FlightMode::kMultirotor: return "멀티로터";
    case FlightMode::kTransition: return "모드 전환 (천이)";
    case FlightMode::kFixedWing: return "고정익";
  }
  return {};
}

StageTilt TiltOf(FlightStage stage) {
  // The pairs are the plan's own (flight_plan.AIR_STAGES and the vertical legs); a hold is flown after the reverse
  // transition, so it is on the rotors.
  switch (stage) {
    case FlightStage::kClimb: return {0.0, 90.0};
    case FlightStage::kCruise: return {90.0, 90.0};
    case FlightStage::kDescent: return {90.0, 0.0};
    default: return {0.0, 0.0};
  }
}

double TiltFor(FlightStage stage, double share) {
  const auto [start, end] = TiltOf(stage);
  return start + (end - start) * numeric::MinOf(1.0, numeric::MaxOf(0.0, share));
}

FlightMode ModeOf(FlightStage stage, std::optional<double> tilt_deg, double share) {
  if (OnGround(stage)) return FlightMode::kGround;
  const double tilt = tilt_deg && !std::isnan(*tilt_deg) ? *tilt_deg : TiltFor(stage, share);
  if (tilt >= kWingTiltDeg) return FlightMode::kFixedWing;
  if (tilt <= kRotorTiltDeg) return FlightMode::kMultirotor;
  return FlightMode::kTransition;
}

}  // namespace aerodt::models
