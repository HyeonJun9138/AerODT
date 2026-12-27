#pragma once

// Cheap, nominal timing of a route for the order of landing, never a flight controller.
//
// No aircraft is flown here. Distances, the climb on the way, changes of speed, turns and the time the rotors take to tilt
// give the time of a flight nobody stands in the way of. With an observation the first leg runs from where the aircraft
// really is, at the speed it really has. Clearance from traffic and feasibility belong to PSU and to the flight itself.

#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::EntryRequest;
using engine::contracts::EtaObservation;
using engine::simulation::PilotPolicy;
using engine::simulation::Route;

struct LegTime {
  double seconds{};
  double end_speed_mps{};
};
// Constant acceleration to the requested speed, then on at that speed.
[[nodiscard]] LegTime TravelTime(double distance_m, double initial_speed_mps, double target_speed_mps,
                                 double acceleration_mps2);

// Seconds from the plan or the observed state to the beginning of phase `observed.end_index`. The taxi before the take-off
// counts only for an aircraft that is seen on it.
//
// `timing` is data of the aircraft's package for estimates, not a limit of its control. The requested cruise speed counts
// as it is, also above the speed the package was tested with: this is an estimate, not a test of the flight.
[[nodiscard]] double RemainingSeconds(const Route& route, const PilotPolicy& policy, const models::EtaPerformance& timing,
                                      const EtaObservation& observed = {});

[[nodiscard]] inline bool SamePlace(const engine::contracts::Geodetic& a, const engine::contracts::Geodetic& b) {
  return a.latitude_deg == b.latitude_deg && a.longitude_deg == b.longitude_deg && a.altitude_m == b.altitude_m;
}

// A point of a route and when it is reached, in seconds from the observation.
struct TimedPoint {
  double seconds{};
  engine::contracts::Geodetic place;
};
// The points of `RemainingSeconds` one after the other: `from`, then the end of every leg.
[[nodiscard]] std::vector<TimedPoint> TimedPath(const Route& route, const PilotPolicy& policy,
                                                const models::EtaPerformance& timing, const EtaObservation& observed,
                                                const engine::contracts::Geodetic& from);
// The same up to the beginning of the descent, from the place that is observed or from the start of the phase. Empty once the
// descent has begun.
[[nodiscard]] std::vector<TimedPoint> EntryPath(const Route& route, const PilotPolicy& policy,
                                                const models::EtaPerformance& timing, EtaObservation observed);

// Flying times from the pad to the queue at the other end, kept for everybody who asks the same question again. Whoever
// decides about departures owns one.
//
// Two questions are the same when the model, the airborne phases before the descent and the heading (to a thousandth of a
// degree) are, with the same rules and the same weather. The answer is the one of whoever asked first, with the heading
// that one gave. Before the 1,025th answer is added all are thrown away; a route everybody knew then has none until
// somebody asks again. Both are part of the results of a day: without an answer the engine books a rougher time.
class EntryEstimates {
 public:
  using Progress = std::function<void(int done, int total)>;
  static constexpr std::size_t kMostKept = 1024;

  EntryEstimates(std::shared_ptr<const models::FlightModelCatalog> models, const PilotPolicy& policy);

  // From now on by other rules, all of them counted: a rule no estimate depends on makes another question too. The answers by
  // the earlier rules stay for whoever returns to them.
  void SetPolicy(const PilotPolicy& policy) { policy_ = std::make_shared<const PilotPolicy>(policy); }
  // An estimate does not depend on the weather, but its place here does: a day that gets its weather after the routes were
  // timed asks again.
  void SetWeather(const std::optional<engine::contracts::FlightWeather>& weather) { weather_ = weather; }

  // What is known already; nothing when nobody has asked. A route of an unknown model throws std::invalid_argument.
  [[nodiscard]] std::optional<double> Known(const EntryRequest& request) const;
  double Estimate(const EntryRequest& request);
  // One calculation for each different question, in the order they first appear but with the heading of the last one that
  // is the same. The answers are looked up afterwards, in the order of the requests.
  std::vector<double> EstimateMany(std::span<const EntryRequest> requests, const Progress& progress = {});

  [[nodiscard]] std::size_t Count() const { return kept_.size(); }

 private:
  struct Question {
    foundation::records::PartPtr<const Route> route;
    double heading_deg{};
    foundation::records::PartPtr<const PilotPolicy> policy;
    std::optional<engine::contracts::FlightWeather> weather;
    std::size_t hash{};  // of the way and the heading; rules and weather are the same for nearly all questions

    bool operator==(const Question& other) const;
  };
  struct HashOf {
    std::size_t operator()(const Question& question) const { return question.hash; }
  };

  [[nodiscard]] Question QuestionOf(const EntryRequest& request) const;
  double Answer(const Question& question, const EntryRequest& request);

  std::shared_ptr<const models::FlightModelCatalog> models_;
  std::shared_ptr<const PilotPolicy> policy_;
  std::optional<engine::contracts::FlightWeather> weather_;
  std::unordered_map<Question, double, HashOf> kept_;
};

}  // namespace aerodt::solutions::aam::mission
