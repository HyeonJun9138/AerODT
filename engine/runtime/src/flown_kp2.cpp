#include "aerodt/engine/runtime/flown_kp2.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::runtime {

std::string_view NameOf(Kp2Powertrain powertrain) {
  switch (powertrain) {
    case Kp2Powertrain::kPython:
      return "python";
    case Kp2Powertrain::kKfds:
      return "kfds";
    case Kp2Powertrain::kVdt:
      return "vdt_dynamic";
  }
  return "";
}

std::string_view NameOf(FlightRegime regime) {
  switch (regime) {
    case FlightRegime::kHover:
      return "hover";
    case FlightRegime::kTransitionToHover:
      return "transition_to_hover";
    case FlightRegime::kTransitionToCruise:
      return "transition_to_cruise";
    case FlightRegime::kCruise:
      return "cruise";
  }
  return "";
}

FlightRegime RegimeOf(bool cruise, double tilt_deg) {
  if (cruise) return tilt_deg < 3 ? FlightRegime::kCruise : FlightRegime::kTransitionToCruise;
  return tilt_deg > 89 ? FlightRegime::kHover : FlightRegime::kTransitionToHover;
}

FlownKp2::FlownKp2(Kp2FlightSetup setup, Kp2Wind wind)
    : setup_(std::move(setup)), control_ticks_(TicksPerControl(setup_.dt_s)), wind_(std::move(wind)) {}

// ---- a call -------------------------------------------------------------------------------------------------------------

std::shared_ptr<Kp2Observation> FlownKp2::Look() {
  RequireOpen();
  const auto held = Hold();
  auto observation = LookNative();
  if (deck_) Locate(*observation);
  return observation;
}

std::shared_ptr<Kp2Observation> FlownKp2::Fly(const contracts::VelocityCommand& command, double elapsed_s) {
  RequireOpen();
  const auto& [north, east, climb, turn] = command;
  const std::array given{north, east, climb, turn, elapsed_s};
  const bool finite = std::ranges::all_of(given, [](double value) { return std::isfinite(value); });
  if (!finite || !(0 < elapsed_s && elapsed_s <= 60)) throw std::invalid_argument("조종 입력과 적분 시간을 확인하세요.");
  const auto held = Hold();
  const auto [steps, remainder_s] = StepsWithin(setup_.dt_s, remainder_s_, elapsed_s);
  remainder_s_ = remainder_s;
  for (std::int64_t i = 0; i < steps; ++i) {
    const int substep = static_cast<int>(tick_ % control_ticks_);
    if (substep == 0) {
      if (wind_.Changes()) UpdateWind(wind_.field ? HeightAboveGroundM() : 0.0);
      Control({north, east, climb, turn});
    }
    StepPlant(substep);
    ++tick_;
  }
  return Look();
}

contracts::VelocityState FlownKp2::StateOf(std::shared_ptr<const Kp2Observation> observation) {
  const Kp2Observation& seen = *observation;
  contracts::VelocityState state;
  state.time_s = seen.time_s;
  state.grounded = seen.grounded;
  state.north_m = seen.north_m;
  state.east_m = seen.east_m;
  state.altitude_m = seen.altitude_m;
  state.heading_deg = seen.heading_deg;
  state.north_mps = seen.north_mps;
  state.east_mps = seen.east_mps;
  state.climb_mps = seen.climb_mps;
  state.rotors_turning = std::ranges::any_of(seen.drives, [](const auto& drive) { return drive.rpm != 0.0; });
  state.hovering = seen.regime == FlightRegime::kHover;
  state.battery_pct = seen.battery_pct;
  state.report = std::move(observation);
  return state;
}

void FlownKp2::SetCruise(bool enabled) {
  controller_->request.cruise = enabled;
  controller_->request.manual_tilt_deg.reset();
}

void FlownKp2::RequireOpen() const {
  if (!IsOpen()) throw std::runtime_error("종료된 KP-2 비행입니다.");
}

// ---- the wind -----------------------------------------------------------------------------------------------------------

void FlownKp2::GivePlantWind(const WindVelocity& ned_mps) {
  plant_wind_mps_ = ned_mps;
  SetPlantWind(ned_mps);
}

void FlownKp2::ApplyWind(const WindVelocity& site_mps) {
  if (!deck_) return GivePlantWind(site_mps);
  site_wind_mps_ = site_mps;
  const LevelVector turned = deck_->ToNative({site_mps[0], site_mps[1]});
  GivePlantWind({turned.north, turned.east, site_mps[2]});
}

void FlownKp2::SetWindSetting(Kp2Wind wind) {
  RequireOpen();
  if (!std::ranges::all_of(wind.base_mps, [](double part) { return std::isfinite(part); })) {
    throw std::invalid_argument("바람 벡터를 확인하세요.");
  }
  if (!wind.field && !GustProfileNamed(wind.profile)) throw std::invalid_argument("바람 종류를 확인하세요.");
  wind_ = std::move(wind);
  wind_start_tick_ = tick_;
  ApplyWind(wind_.base_mps);
}

void FlownKp2::UpdateWind(double agl_m) {
  if (wind_.Changes()) ApplyWind(wind_.At(static_cast<double>(tick_ - wind_start_tick_) * setup_.dt_s, agl_m));
}

// ---- the deck -----------------------------------------------------------------------------------------------------------

void FlownKp2::DepartDeck() {
  RequireOpen();
  if (!deck_) throw std::logic_error("This aircraft stands on no deck.");
  const auto held = Hold();
  const auto native = LookNative();
  deck_->Release({.place_m = {native->north_m, native->east_m}, .velocity_mps = {}, .heading_deg = native->heading_deg});
  controller_->memory.track_wind_mps.reset();
  ApplyWind(site_wind_mps_.value_or(wind_.base_mps));
}

// Project a fresh observation, including its GPS, into the site coordinates.
void FlownKp2::Locate(Kp2Observation& seen) const {
  LocatedObservation located{.motion = {.place_m = {seen.north_m, seen.east_m},
                                        .velocity_mps = {seen.north_mps, seen.east_mps},
                                        .heading_deg = seen.heading_deg},
                             .gps_velocity_ned_mps = seen.gps.velocity_ned_mps,
                             .gps_latitude_deg = seen.gps.latitude_deg,
                             .gps_longitude_deg = seen.gps.longitude_deg,
                             .compass_deg = seen.magnetometer.heading_deg,
                             .heading_reference_deg = seen.control.report.heading_deg,
                             .yaw_rate_deg_s = seen.rates_deg_s[2],
                             .gyro_yaw_radps = seen.imu.angular_velocity_radps[2],
                             .wind_mps = {seen.wind.ned_mps[0], seen.wind.ned_mps[1]},
                             .wind_speed_mps = seen.wind.speed_mps,
                             .wind_from_deg = seen.wind.from_deg};
  deck_->Locate(located);
  seen.north_m = located.motion.place_m.north;
  seen.east_m = located.motion.place_m.east;
  seen.north_mps = located.motion.velocity_mps.north;
  seen.east_mps = located.motion.velocity_mps.east;
  seen.heading_deg = located.motion.heading_deg;
  seen.gps.velocity_ned_mps = located.gps_velocity_ned_mps;
  seen.gps.latitude_deg = located.gps_latitude_deg;
  seen.gps.longitude_deg = located.gps_longitude_deg;
  seen.magnetometer.heading_deg = located.compass_deg;
  seen.control.report.heading_deg = located.heading_reference_deg;
  seen.rates_deg_s[2] = located.yaw_rate_deg_s;
  seen.imu.angular_velocity_radps[2] = located.gyro_yaw_radps;
  seen.wind.ned_mps = {located.wind_mps.north, located.wind_mps.east, seen.wind.ned_mps[2]};
  seen.wind.from_deg = located.wind_from_deg;
}

}  // namespace aerodt::engine::runtime
