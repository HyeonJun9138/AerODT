#include "aerodt/platform/drone_native/civil_drone.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/platform/drone_native/sensor_record.hpp"

namespace aerodt::platform::drone_native {
namespace {

using engine::contracts::AircraftWind;
using engine::contracts::CameraImuSample;
using engine::contracts::VelocityCommand;
using engine::contracts::VelocityState;
using engine::contracts::WindVelocity;
using foundation::records::Json;
using foundation::records::RecordWriter;
namespace numeric = foundation::numeric;

constexpr const char* kRegimeNames[] = {"hover", "transition_to_cruise", "cruise", "transition_to_hover"};
constexpr const char* kOutsideBounds = "Drone command outside native bounds.";

class DroneReport final : public engine::contracts::AircraftReport {
 public:
  DroneReport(const DroneRuntime& drone, std::shared_ptr<const std::vector<std::string>> surface_names)
      : now(drone.Observe()),
        propulsion(drone.Propulsion()),
        surfaces(drone.Surfaces()),
        surface_names_(std::move(surface_names)) {
    if (const FrontHingeObservation* const hinges = drone.FrontHinges()) hinges_ = *hinges;
  }

  void WriteTo(RecordWriter& record) const override {
    record.Set("time_s", now.time_s);
    record.Set("north_m", now.north_m);
    record.Set("east_m", now.east_m);
    record.Set("altitude_m", now.altitude_m);
    record.Set("north_mps", now.north_mps);
    record.Set("east_mps", now.east_mps);
    record.Set("climb_mps", now.climb_mps);
    record.Set("heading_deg", now.heading_deg);
    record.Set("pitch_deg", now.pitch_deg);
    record.Set("roll_deg", now.roll_deg);
    if (hinges_) {
      const auto pair = [](const std::array<double, 2>& sides) { return Json::Array({sides[0], sides[1]}); };
      record.Set("nacelles", Json::Object({{"tilt_from_vertical_deg", pair(hinges_->actual_deg)},
                                           {"tilt_target_from_vertical_deg", pair(hinges_->target_deg)},
                                           {"tilt_rate_deg_s", pair(hinges_->rate_deg_s)}}));
      const double mean = (hinges_->actual_deg[0] + hinges_->actual_deg[1]) / 2;
      record.Set("front_tilt_deg", numeric::ClampOf(90.0 - mean, 0.0, 90.0));
    }
    if (!surface_names_->empty()) {
      const auto angles = record.Open("surfaces_deg");
      for (std::size_t i = 0; i < surface_names_->size(); ++i) angles->Set((*surface_names_)[i], surfaces.angle_deg[i]);
    }
    record.Set("grounded", now.grounded != 0);
    record.Set("rotors_rpm",
               Json(Json::List(propulsion.rotors_rpm.begin(), propulsion.rotors_rpm.begin() + propulsion.rotor_count)));
    record.Set("flight_regime", kRegimeNames[static_cast<std::size_t>(propulsion.flight_regime)]);
    record.Set("wing_lift_n", propulsion.wing_lift_n);
    WriteSensors(record, now.imu, now.gps, now.barometer, now.magnetometer, now.rangefinder);
  }

  // The angle of the surface with this name, if there is one.
  [[nodiscard]] std::optional<double> Surface(std::string_view name) const {
    const auto found = std::find(surface_names_->begin(), surface_names_->end(), name);
    if (found == surface_names_->end()) return std::nullopt;
    return surfaces.angle_deg[static_cast<std::size_t>(found - surface_names_->begin())];
  }

  const DroneObservation now;
  const PropulsionObservation propulsion;
  const SurfaceObservation surfaces;

 private:
  std::optional<FrontHingeObservation> hinges_;
  std::shared_ptr<const std::vector<std::string>> surface_names_;
};

}  // namespace

CivilDrone::CivilDrone(std::string_view model, const Start& start) : wind_ned_mps_(start.wind_ned_mps) {
  drone_ = Ask([&] {
    const auto& wind = start.wind_ned_mps;
    return std::make_unique<DroneRuntime>(MakeConfig(model, start.heading_deg, start.home, {wind[0], wind[1], wind[2]}));
  });
  std::vector<std::string> names;
  for (const auto& surface : drone_->Config().lifting_surfaces) names.push_back(surface.link_id);
  surface_names_ = std::make_shared<const std::vector<std::string>>(std::move(names));
}

DroneRuntime& CivilDrone::Open() const {
  if (!drone_) throw std::runtime_error("Drone runtime is closed.");
  return *drone_;
}

VelocityState CivilDrone::Present() const {
  const auto report = std::make_shared<const DroneReport>(Open(), surface_names_);
  const DroneObservation& now = report->now;
  VelocityState state;
  state.time_s = now.time_s;
  state.grounded = now.grounded != 0;
  state.north_m = now.north_m;
  state.east_m = now.east_m;
  state.altitude_m = now.altitude_m;
  state.heading_deg = now.heading_deg;
  state.north_mps = now.north_mps;
  state.east_mps = now.east_mps;
  state.climb_mps = now.climb_mps;
  const auto& rpm = report->propulsion.rotors_rpm;
  state.rotors_turning =
      std::any_of(rpm.begin(), rpm.begin() + report->propulsion.rotor_count, [](double value) { return value != 0.0; });
  state.hovering = report->propulsion.flight_regime == Regime::hover;
  const auto left = report->Surface("WingL"), right = report->Surface("WingR"), elevator = report->Surface("Elevator");
  if (left && right && elevator) state.surfaces = {*left, *right, *elevator};
  state.report = report;
  return state;
}

VelocityState CivilDrone::Observe() {
  const std::lock_guard<std::mutex> held(lock_);
  return Present();
}

VelocityState CivilDrone::Step(const VelocityCommand& command, double elapsed_s) {
  const std::lock_guard<std::mutex> held(lock_);
  DroneRuntime& drone = Open();
  Ask([&] { drone.Step(command.north_mps, command.east_mps, command.climb_mps, command.yaw_rate_deg_s, elapsed_s); });
  return Present();
}

VelocityState CivilDrone::StepCameraImu(const VelocityCommand& command, double elapsed_s, std::vector<CameraImuSample>& samples) {
  if (!std::isfinite(elapsed_s) || elapsed_s < 0.0 || elapsed_s > 30.0) throw std::invalid_argument(kOutsideBounds);
  const std::lock_guard<std::mutex> held(lock_);
  DroneRuntime& drone = Open();
  // In pieces as long as the sensor's interval, so that no reading is passed over.
  const std::int64_t interval_ns = drone.Config().sensors.imu.at(0).sample_interval.count();
  std::uint64_t previous = drone.Imu().sequence;
  for (std::int64_t remaining_ns = numeric::RoundToInteger(elapsed_s * 1e9); remaining_ns > 0;) {
    const std::int64_t duration_ns = std::min(interval_ns, remaining_ns);
    Ask([&] {
      drone.Step(command.north_mps, command.east_mps, command.climb_mps, command.yaw_rate_deg_s,
                 static_cast<double>(duration_ns) / 1e9);
    });
    const ImuObservation& imu = drone.Imu();
    if (imu.sequence > previous) {
      samples.push_back({imu.sequence, imu.time_s, imu.angular_velocity_radps, imu.specific_force_mps2});
      previous = imu.sequence;
    }
    remaining_ns -= duration_ns;
  }
  return Present();
}

void CivilDrone::SetCruise(bool enabled) {
  const std::lock_guard<std::mutex> held(lock_);
  DroneRuntime& drone = Open();
  Ask([&] { drone.SetCruise(enabled); });
}

std::optional<AircraftWind> CivilDrone::Wind() const { return AircraftWind{wind_ned_mps_, std::nullopt, std::nullopt}; }

void CivilDrone::SetWind(const WindVelocity& ned_mps) {
  const std::lock_guard<std::mutex> held(lock_);
  DroneRuntime& drone = Open();
  Ask([&] { drone.SetWind({ned_mps[0], ned_mps[1], ned_mps[2]}); });
  wind_ned_mps_ = ned_mps;
}

void CivilDrone::Close() {
  const std::lock_guard<std::mutex> held(lock_);
  drone_.reset();
}

AircraftIdentity CivilDrone::Identify() const {
  const std::lock_guard<std::mutex> held(lock_);
  return AircraftIdentity(Open().Identify());
}

}  // namespace aerodt::platform::drone_native
