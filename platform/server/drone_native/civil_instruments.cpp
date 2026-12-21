#include "civil_instruments.hpp"

#include <chrono>
#include <cmath>
#include <numbers>

#include "aerodt/digital_twin/simulation/control/simple_flight/ground_truth_state_estimator.hpp"

namespace aerodt::user_application::drone_native {
namespace {
struct InstrumentSettings {
  int barometer_interval_ms, magnetometer_interval_ms, rangefinder_interval_ms;
  double rangefinder_max_m, field_north_ut, field_down_ut;
};
constexpr InstrumentSettings kSettings{
#include "drone_instruments.inc"
};

bool Due(std::chrono::nanoseconds elapsed, std::uint64_t sequence, int interval_ms) {
  return elapsed >= std::chrono::milliseconds((sequence + 1) * interval_ms);
}

double PressurePa(double altitude) {
  // Standard-atmosphere lapse rate to the tropopause, then an isothermal layer.
  if (altitude > 11000) return 22632.06 * std::exp(-(altitude - 11000) / 6341.62);
  return 101325.0 * std::pow(1.0 - 0.0065 * altitude / 288.15, 5.25588);
}
}  // namespace

void CivilInstruments::Sample(const digital_twin::contracts::VehicleState& state, double home_msl_m) {
  const auto elapsed = state.time.elapsed;
  const double seconds = std::chrono::duration<double>(elapsed).count();
  const auto& orientation = state.orientation_body_to_ned;
  if (Due(elapsed, barometer.sequence, kSettings.barometer_interval_ms)) {
    const double altitude = home_msl_m - state.position_ned_m.z;
    barometer = {barometer.sequence + 1, seconds, PressurePa(altitude), altitude};
  }
  if (Due(elapsed, magnetometer.sequence, kSettings.magnetometer_interval_ms)) {
    const auto field = orientation.Conjugate().Rotate({kSettings.field_north_ut, 0, kSettings.field_down_ut});
    const auto angles = digital_twin::simulation::control::simple_flight::GroundTruthStateEstimator(state).RollPitchYawRad();
    const auto level = foundation::math::Quaternion::FromRollPitchYaw(angles.x, angles.y, 0).Rotate(field);
    const double heading = std::atan2(-level.y, level.x) * 180 / std::numbers::pi;
    magnetometer = {magnetometer.sequence + 1, seconds, std::fmod(heading + 360, 360),
                    {field.x, field.y, field.z}};
  }
  if (Due(elapsed, rangefinder.sequence, kSettings.rangefinder_interval_ms)) {
    const double down_component = orientation.Rotate({0, 0, 1}).z;
    const double distance = down_component > 1e-6 ? -state.position_ned_m.z / down_component : -1;
    const bool valid = distance >= 0 && distance <= kSettings.rangefinder_max_m;
    rangefinder = {rangefinder.sequence + 1, seconds, valid ? distance : 0.0, valid};
  }
}
}  // namespace aerodt::user_application::drone_native
