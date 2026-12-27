#pragma once

// One aircraft that flies its route on physics of its own.
//
// Nothing here moves it by interpolation. The route is handed to a compiled flight model as waypoints, and every step reads back
// where its physics has got to.
//
//   RouteFlight flight(*libraries, *route, heading, policy, TuningOf(*policy));
//   while (!flight.Advance(0.2).done) {}

#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/communication/python/native_pilot.hpp"
#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/contracts/pilot_vehicle.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/solutions/aam/mission/vehicle_execution.hpp"

namespace aerodt::solutions::aam::mission {

using communication::python::FlightPhysics;
using communication::python::NedPosition;
using communication::python::PilotWaypoint;
using engine::contracts::FlightWeather;
using engine::contracts::PilotSample;
using engine::contracts::PredictionWaypoint;
using engine::simulation::PilotPolicy;
using engine::simulation::Route;
using foundation::geodesy::Geodetic;

// The guidance numbers of a rule set, all of them, in the order the flight models take them (kTuningOrder).
[[nodiscard]] std::vector<double> TuningOf(const PilotPolicy& policy);

// The first point in the air. The physics counts metres north, east and down from here.
class FlightOrigin {
 public:
  explicit FlightOrigin(const Geodetic& place);
  [[nodiscard]] const Geodetic& Place() const { return place_; }
  [[nodiscard]] NedPosition ToNed(const Geodetic& place) const;
  [[nodiscard]] Geodetic FromNed(double north_m, double east_m, double down_m) const;

 private:
  Geodetic place_;
  double cos_latitude_;
};

// The part of a route that is flown, leg by leg. Every point of a phase but its first one is the end of a leg.
struct FlightProfile {
  std::vector<PilotWaypoint> waypoints;  // the ends of the legs, as the physics takes them
  std::vector<std::int64_t> phases;      // the phase of the route each of them belongs to
  // How many legs of the same phase lie before each; one more at the end, for a flight that has flown them all.
  std::vector<std::int64_t> segments;
  std::shared_ptr<const std::vector<PredictionWaypoint>> legs;  // the same legs for whoever predicts the flight
};

class RouteFlight {
 public:
  // On the ground, where the flown part of the route begins. `heading_deg` is the one at the end of the taxi out, `tuning` a
  // beginning of kTuningOrder. Throws std::invalid_argument for a route that cannot be flown and std::runtime_error when the
  // physics refuses it.
  RouteFlight(FlightLibraries& libraries, const Route& route, std::optional<double> heading_deg, std::shared_ptr<const PilotPolicy> policy,
              std::span<const double> tuning = {}, const std::optional<FlightWeather>& weather = {});

  // Flies on along the route, or to `hold` and waits there. Throws when the flight cannot go on: physics that failed, a waypoint
  // that is never reached, an aircraft far below its plan.
  PilotSample Advance(double seconds, const std::optional<Geodetic>& hold = {});
  // Flies the end of this route from now on. What has been flown and the leg under way stay as they are. False: refused.
  bool ReplaceArrival(const Route& route);
  // While it waits beside its route: goes on with this leg of it. False: refused.
  bool ContinueFrom(std::int64_t phase_index, std::int64_t segment_index);
  void Close() { physics_->Close(); }

  [[nodiscard]] const std::shared_ptr<FlightPhysics>& Physics() const { return physics_; }
  [[nodiscard]] const std::optional<std::string>& Model() const { return model_; }
  [[nodiscard]] const FlightOrigin& Origin() const { return origin_; }
  [[nodiscard]] const FlightProfile& Profile() const { return profile_; }
  [[nodiscard]] const std::shared_ptr<const PilotPolicy>& Policy() const { return policy_; }
  [[nodiscard]] double SpeedLimit() const { return max_speed_mps_; }  // the fastest any leg is flown
  [[nodiscard]] double Timeout() const { return timeout_s_; }         // of physics time, holds not counted
  [[nodiscard]] double Floor() const { return floor_m_; }             // the plan never goes down to here
  [[nodiscard]] double HoldTime() const { return hold_s_; }
  [[nodiscard]] std::int64_t PhaseIndex() const { return phase_; }
  [[nodiscard]] double PhaseStart() const { return phase_started_s_; }

 private:
  // Order matters: each is made with those before it.
  std::optional<std::string> model_;
  std::shared_ptr<const PilotPolicy> policy_;
  double max_speed_mps_;
  std::shared_ptr<const FlightLibrary> library_;
  FlightOrigin origin_;
  FlightProfile profile_;
  std::shared_ptr<FlightPhysics> physics_;
  std::int64_t phase_;        // of the route
  double phase_started_s_{};  // in physics time
  double hold_s_{};           // spent in holds
  double timeout_s_;
  double floor_m_;
};

}  // namespace aerodt::solutions::aam::mission
