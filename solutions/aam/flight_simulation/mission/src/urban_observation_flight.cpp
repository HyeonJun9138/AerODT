#include "aerodt/solutions/aam/flight_simulation/urban_observation_flight.hpp"

#include <cmath>
#include <iterator>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::VelocityRuntime;
using foundation::numeric::ClampOf;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::Json;
using foundation::records::RecordWriter;

constexpr FieldPoint kWaypoints[] = {{4.0, 0.0, 3.3}, {22.0, 0.8, 4.8}, {24.0, -1.4, 4.0}, {6.0, -1.4, 3.1}, {0.0, 0.0, 2.5}};
constexpr double kReachM = 0.85;
constexpr double kReachHeightM = 0.65;

}  // namespace

UrbanObservationFlight::UrbanObservationFlight(std::shared_ptr<VelocityRuntime> runtime, FlightSite site, FlightProfile profile,
                                               FlightScenario scenario, FlightOptions options)
    : DroneFlight(std::move(runtime), std::move(site), std::move(profile), std::move(scenario),
                  WithinTheField(std::move(options))) {
  allow_live_wind_ = false;
}

void UrbanObservationFlight::SetInput(const Json& axes) {
  DroneFlight::SetInput(axes);
  if (manual_ || !controls_.Any()) return;
  manual_ = true;
  Event("street_pass_manual");
}

DroneFlight::Command UrbanObservationFlight::PilotVelocity(const State& state) {
  if (manual_) return DroneFlight::PilotVelocity(state);
  if (leg_ == std::size(kWaypoints)) {
    phase_ = FlightPhase::kLanding;
    return {};
  }
  const FieldPoint& target = kWaypoints[leg_];
  const double north = target.north_m - state.north_m, east = target.east_m - state.east_m,
               up = target.altitude_m - state.altitude_m;
  const double distance = Hypot(north, east);
  if (distance < kReachM && std::fabs(up) < kReachHeightM) {
    ++leg_;
    Event("street_pass_waypoint", [this](RecordWriter& data) { data.Set("index", leg_); });
  }
  const double gain = MinOf(0.85, 3 / MaxOf(distance, 0.01));
  // The camera looks along the street, north.
  const double heading_error = FloorModulo(-state.heading_deg + 180, 360.0) - 180;
  return {north * gain, east * gain, ClampOf(up * 0.9, -1.2, 1.3), ClampOf(heading_error * 0.55, -26.0, 26.0)};
}

void UrbanObservationFlight::WriteSnapshot(const State& state, RecordWriter& record) const {
  DroneFlight::WriteSnapshot(state, record);
  record.Set("street_pass", Json::Object({{"leg", leg_},
                                          {"legs", std::size(kWaypoints)},
                                          {"manual", manual_},
                                          {"complete", !manual_ && leg_ == std::size(kWaypoints) && state.grounded}}));
}

}  // namespace aerodt::solutions::aam::flight_simulation
