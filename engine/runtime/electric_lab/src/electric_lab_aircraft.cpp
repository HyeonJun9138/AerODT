#include "aerodt/engine/runtime/electric_lab_aircraft.hpp"

#include <algorithm>
#include <memory>
#include <utility>

namespace aerodt::engine::runtime {

using contracts::VelocityState;

namespace {

class MeasuredState final : public contracts::AircraftReport {
 public:
  explicit MeasuredState(ElectricFlightState state) : state_(std::move(state)) {}
  void WriteTo(foundation::records::RecordWriter& record) const override {
    const foundation::records::Json members = state_.ToRecord();
    for (const auto& [name, value] : members.AsRecord().Members()) record.Set(name, value);
  }

 private:
  ElectricFlightState state_;
};

[[nodiscard]] VelocityState SeenFrom(ElectricFlightState measured) {
  VelocityState state;
  state.time_s = measured.time_s;
  state.grounded = measured.grounded;
  state.north_m = measured.north_m;
  state.east_m = measured.east_m;
  state.altitude_m = measured.altitude_m;
  state.heading_deg = measured.heading_deg;
  state.north_mps = measured.north_mps;
  state.east_mps = measured.east_mps;
  state.climb_mps = measured.climb_mps;
  state.rotors_turning = std::ranges::any_of(measured.rotors_rpm, [](double rpm) { return rpm != 0.; });
  state.hovering = measured.regime == ElectricFlightRegime::kHover;
  state.battery_pct = measured.battery_pct;
  state.report = std::make_shared<MeasuredState>(std::move(measured));
  return state;
}

}  // namespace

VelocityState ElectricLabAircraft::Observe() { return SeenFrom(flight_.Observe()); }

VelocityState ElectricLabAircraft::Step(const contracts::VelocityCommand& command, double elapsed_s) {
  return SeenFrom(flight_.Step({.north_mps = command.north_mps,
                                .east_mps = command.east_mps,
                                .climb_mps = command.climb_mps,
                                .yaw_rate_deg_s = command.yaw_rate_deg_s},
                               elapsed_s));
}

std::optional<contracts::AircraftWind> ElectricLabAircraft::Wind() const {
  const auto& [north, east, down] = flight_.Wind();
  contracts::AircraftWind wind;
  wind.ned_mps = {north, east, down};
  return wind;
}

void ElectricLabAircraft::SetWind(const contracts::WindVelocity& ned_mps) {
  flight_.SetWind({ned_mps[0], ned_mps[1], ned_mps[2]});
}

}  // namespace aerodt::engine::runtime
