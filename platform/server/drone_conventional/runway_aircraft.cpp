#include "aerodt/platform/drone_conventional/runway_aircraft.hpp"

#include <algorithm>
#include <cstddef>
#include <iterator>
#include <stdexcept>
#include <string_view>

#include "aerodt/platform/drone_native/sensor_record.hpp"

namespace aerodt::platform::drone_conventional {
namespace {

using engine::contracts::AircraftWind;
using engine::contracts::RunwaySurfaces;
using engine::contracts::StickCommand;
using engine::contracts::StickState;
using engine::contracts::WindVelocity;
using foundation::records::Json;
using foundation::records::RecordWriter;

constexpr const char* kPhaseNames[] = {"parked", "ground_roll", "airborne", "landing_roll"};

// Rotors that a runway aircraft shares with its vertical relative: which of them turn on the runway.
struct RunwayRotors {
  std::string_view id;
  double front_tilt_deg;
  int rotor_count;
  std::array<bool, 4> powered;
};
constexpr RunwayRotors kRunwayRotors[] = {
#include "runway_rotors.inc"
};

class RunwayReport final : public engine::contracts::AircraftReport {
 public:
  explicit RunwayReport(const ConventionalRuntime& plane) : now(plane.Observe()), loads(plane.Loads()) {
    const std::string_view model = plane.Identify().model;
    const auto found = std::find_if(std::begin(kRunwayRotors), std::end(kRunwayRotors),
                                    [&](const RunwayRotors& item) { return item.id == model; });
    if (found != std::end(kRunwayRotors)) rotors_ = &*found;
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
    record.Set("prop_rpm", now.prop_rpm);
    record.Set("throttle", now.throttle);
    record.Set("airspeed_mps", now.airspeed_mps);
    record.Set("ground_speed_mps", now.ground_speed_mps);
    record.Set("along_runway_m", now.along_runway_m);
    record.Set("cross_runway_m", now.cross_runway_m);
    record.Set("battery_pct", now.battery_pct);
    record.Set("alpha_deg", now.alpha_deg);
    const auto load = record.Open("runway_loads");
    load->Set("aileron_deg", loads.aileron_deg);
    load->Set("elevator_deg", loads.elevator_deg);
    load->Set("rudder_deg", loads.rudder_deg);
    load->Set("thrust_n", loads.thrust_n);
    load->Set("normal_n", loads.normal_n);
    load->Set("longitudinal_n", loads.longitudinal_n);
    load->Set("lateral_n", loads.lateral_n);
    load->Set("grip_n", loads.grip_n);
    Json::List rpm;
    if (rotors_ != nullptr) {
      record.Set("front_tilt_deg", rotors_->front_tilt_deg);
      for (int i = 0; i < rotors_->rotor_count; ++i) {
        rpm.emplace_back(rotors_->powered[static_cast<std::size_t>(i)] ? now.prop_rpm : 0.0);
      }
    } else {
      for (int i = 0; i < now.prop_count; ++i) rpm.emplace_back(now.prop_rpm);
    }
    record.Set("rotors_rpm", Json(std::move(rpm)));
    record.Set("grounded", now.grounded != 0);
    record.Set("on_runway", now.on_runway != 0);
    record.Set("stalled", now.stalled != 0);
    record.Set("flight_phase", kPhaseNames[static_cast<std::size_t>(now.flight_phase)]);
    drone_native::WriteSensors(record, now.imu, now.gps, now.barometer, now.magnetometer, now.rangefinder);
  }

  const Observation now;
  const RunwayLoads loads;

 private:
  const RunwayRotors* rotors_{};
};

}  // namespace

RunwayAircraft::RunwayAircraft(std::string_view model, const Start& start) : wind_ned_mps_(start.wind_ned_mps) {
  plane_ = Ask([&] {
    const auto& wind = start.wind_ned_mps;
    return std::make_unique<ConventionalRuntime>(ProfileOf(model), start.heading_deg, start.home,
                                                 foundation::math::Vector3{wind[0], wind[1], wind[2]}, start.runway_length_m,
                                                 start.runway_width_m);
  });
}

ConventionalRuntime& RunwayAircraft::Open() const {
  if (!plane_) throw std::runtime_error("Conventional flight runtime is closed.");
  return *plane_;
}

StickState RunwayAircraft::Present() const {
  const auto report = std::make_shared<const RunwayReport>(Open());
  const Observation& now = report->now;
  StickState state;
  state.time_s = now.time_s;
  state.grounded = now.grounded != 0;
  state.north_m = now.north_m;
  state.east_m = now.east_m;
  state.altitude_m = now.altitude_m;
  state.heading_deg = now.heading_deg;
  state.north_mps = now.north_mps;
  state.east_mps = now.east_mps;
  state.climb_mps = now.climb_mps;
  state.pitch_deg = now.pitch_deg;
  state.roll_deg = now.roll_deg;
  state.airspeed_mps = now.airspeed_mps;
  state.ground_speed_mps = now.ground_speed_mps;
  state.along_runway_m = now.along_runway_m;
  state.cross_runway_m = now.cross_runway_m;
  state.battery_pct = now.battery_pct;
  state.on_runway = now.on_runway != 0;
  state.stalled = now.stalled != 0;
  state.parked = now.flight_phase == static_cast<std::int32_t>(GroundPhase::parked);
  state.surfaces = RunwaySurfaces{report->loads.aileron_deg, report->loads.elevator_deg, report->loads.rudder_deg};
  state.report = report;
  return state;
}

StickState RunwayAircraft::Observe() {
  const std::lock_guard<std::mutex> held(lock_);
  return Present();
}

StickState RunwayAircraft::Step(const StickCommand& command, double elapsed_s) {
  const std::lock_guard<std::mutex> held(lock_);
  ConventionalRuntime& plane = Open();
  Ask([&] { plane.Step({command.throttle, command.pitch, command.roll, command.yaw}, elapsed_s); });
  return Present();
}

std::optional<AircraftWind> RunwayAircraft::Wind() const { return AircraftWind{wind_ned_mps_, std::nullopt, std::nullopt}; }

void RunwayAircraft::SetWind(const WindVelocity& ned_mps) {
  const std::lock_guard<std::mutex> held(lock_);
  ConventionalRuntime& plane = Open();
  Ask([&] { plane.SetWind({ned_mps[0], ned_mps[1], ned_mps[2]}); });
  wind_ned_mps_ = ned_mps;
}

void RunwayAircraft::Close() {
  const std::lock_guard<std::mutex> held(lock_);
  plane_.reset();
}

drone_native::AircraftIdentity RunwayAircraft::Identify() const {
  const std::lock_guard<std::mutex> held(lock_);
  return drone_native::AircraftIdentity(Open().Identify());
}

}  // namespace aerodt::platform::drone_conventional
