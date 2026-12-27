#pragma once

// The pilots of a scenario: every aircraft in the air has one that flies its route on physics of its own.
//
// The traffic manager gives the permissions. A pilot reads the state of its own aircraft, flies what it was given and decides
// what a pilot decides: what it does about the traffic, when it asks for a landing, whether it lifts off behind somebody else.
//
//   auto libraries = std::make_shared<VehiclePilotLibraries>(root, models, dynamics);
//   PilotFleet pilots(libraries, models, {.policy = policy, .tuning = TuningOf(*policy), .crew = PilotCrew::Of(16, 5, sets)});
//   pilots.Start("A1", route, heading);
//   for (every aircraft in the air) pilots.HandOver({"A1", 0.2, std::nullopt});
//   for (const StepAnswer& answer : pilots.Collect()) ...  // flies them all at once; the answers in the order they were handed
//   over

#include <array>
#include <cstddef>
#include <cstdint>
#include <exception>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"
#include "aerodt/solutions/aam/mission/pilot_workers.hpp"
#include "aerodt/solutions/aam/mission/route_eta.hpp"
#include "aerodt/solutions/aam/mission/route_flight.hpp"
#include "aerodt/solutions/aam/mission/traffic_awareness.hpp"
#include "aerodt/solutions/aam/mission/vehicle_execution.hpp"
#include "aerodt/solutions/aam/mission/wind_in_turns.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::StepAnswer;
using engine::contracts::StepRequest;

// The flight models that cost several times a conventional airframe.
inline constexpr std::array<std::string_view, 4> kHeavyVariants{"front_tiltrotor_operational", "joby_tiltrotor", "amvlab_tiltrotor",
                                                                "kp2a_tiltrotor"};
// Whether an aircraft model is flown by one of them. A front tilt-rotor takes 4 to 6 ms of a performance core for a step of 0.2
// s and twice that on an efficiency core, the lightest model about 1 ms. The dynamics decide, not a measured step: on a busy
// computer light aircraft measured slow. A model nobody knows is not heavy.
[[nodiscard]] bool IsHeavy(const models::FlightModelCatalog& models, const std::optional<std::string>& model);

// The states of a flight within one step, for a reader that wants them closer together than the steps are.
struct SampleTrack {
  std::vector<std::pair<double, PilotSample>> samples;  // seconds into the step, and the state then
  std::shared_ptr<const std::vector<PredictionWaypoint>> legs;
  std::optional<Geodetic> hold;
};

class PilotFleet final : public engine::contracts::PilotSeat {
 public:
  static constexpr std::string_view kMode = "native-fastphysics-simpleflight";

  struct Setup {
    std::shared_ptr<const PilotPolicy> policy = std::make_shared<const PilotPolicy>();
    std::vector<double> tuning;  // of every flight, see TuningOf; none: the values the flight models were compiled with
    PilotCrew crew;              // out of the threads of the process, see PilotWorkers
  };
  PilotFleet(std::shared_ptr<FlightLibraries> libraries, std::shared_ptr<const models::FlightModelCatalog> models, Setup setup);
  ~PilotFleet() override;

  // ---- the seat, see pilot_seat.hpp ----
  [[nodiscard]] std::string_view Mode() const override { return kMode; }
  [[nodiscard]] engine::contracts::PilotSeatAbilities Abilities() const override { return {}; }
  void Start(const std::string& aircraft_id, std::shared_ptr<const Route> route, std::optional<double> heading_deg) override;
  void Finish(const std::string& aircraft_id) override;
  void Close() override;
  void SetTraffic(const std::string& aircraft_id, double right_m, double speed_factor) override;
  bool SetLandingYaw(const std::string& aircraft_id, double heading_deg) override;
  [[nodiscard]] bool CanReplaceArrival(const std::string& aircraft_id) const override;
  bool ReplaceArrival(const std::string& aircraft_id, std::shared_ptr<const Route> route) override;
  bool ContinueFrom(const std::string& aircraft_id, std::int64_t phase_index, std::int64_t segment_index) override;
  // Every step flies in `Collect`, the longest first: a thread that begins with one when the others are done keeps everybody
  // waiting. A defect of the program is thrown when all of them are flown.
  void HandOver(StepRequest request) override;
  std::vector<StepAnswer> Collect() override;
  StepAnswer Advance(const StepRequest& request) override;
  Instructions CommandTraffic(std::span<const TrafficRow> rows, const PilotPolicy& policy, double now_s) override;
  [[nodiscard]] engine::contracts::ArrivalRequestDecision DecideArrivalRequest(
      const engine::contracts::ArrivalRequestSituation& situation) const override;
  [[nodiscard]] std::vector<engine::contracts::DepartureBlocker> DepartureTraffic(
      const Geodetic& start, const Geodetic& climb_end, std::span<const engine::contracts::TrafficInSight> others,
      const PilotPolicy& policy) const override;
  [[nodiscard]] double SlowestOnWing(const engine::simulation::Route& route,
                                     const engine::simulation::PilotPolicy& policy) const override;
  [[nodiscard]] std::vector<engine::contracts::FlownPlace> FlownWay(const engine::contracts::WayAhead& ahead, double horizon_s,
                                                                    const PilotPolicy& policy) const override;
  [[nodiscard]] std::vector<Geodetic> SeparationCandidates(const engine::contracts::SeparationRow& own,
                                                           std::span<const engine::contracts::SeparationRow> rows,
                                                           const PilotPolicy& policy) const override;
  [[nodiscard]] bool SeparationClear(const engine::contracts::SeparationRow& own, const Geodetic& target,
                                     std::span<const engine::contracts::SeparationRow> rows, const PilotPolicy& policy) const override;
  void EstimateMany(std::span<const EntryRequest> requests, const Progress& progress) override;
  std::optional<double> EstimateToEntry(const EntryRequest& request) override;
  [[nodiscard]] std::optional<double> CachedEntryEstimate(const EntryRequest& request) override;
  bool PrepareEntryEstimate(const EntryRequest& request) override;
  [[nodiscard]] double RemainingRouteEstimate(const Route& route, const PilotPolicy& policy, const EtaObservation& observed) const override;
  void SetDepartureWeather(const std::optional<FlightWeather>& weather, std::span<const std::string> asset_ids) override;
  [[nodiscard]] std::optional<engine::contracts::PredictionPlan> PlanOf(const std::string& aircraft_id) const override;

  // ---- beyond the seat ----

  // A step whose answer the caller fetches itself, whenever it wants. Steps of one aircraft are flown one after the other.
  class Step;
  [[nodiscard]] std::shared_ptr<Step> Submit(StepRequest request);

  // As `EstimateMany`, with the answers in the order of the requests.
  std::vector<double> EstimateAll(std::span<const EntryRequest> requests, const Progress& progress);

  // Other rules for the flights and the estimates to come. The guidance numbers stay those of the setup.
  void SetPolicy(std::shared_ptr<const PilotPolicy> policy);

  // Keeps the states of every step from now on, `seconds` apart; nothing: only the last one is answered.
  void SetSampleCadence(std::optional<double> seconds) { sample_cadence_s_ = seconds; }
  // What was kept since the last call: the last step of every aircraft, by its identifier.
  [[nodiscard]] std::vector<std::pair<std::string, SampleTrack>> TakeSamples();

  [[nodiscard]] std::shared_ptr<RouteFlight> Find(const std::string& aircraft_id) const;  // null without a flight
  [[nodiscard]] std::vector<std::string> AircraftInFlight() const { return flights_.Keys(); }  // in the order they started
  [[nodiscard]] const std::shared_ptr<FlightLibraries>& Libraries() const { return libraries_; }
  [[nodiscard]] const std::shared_ptr<const PilotPolicy>& Policy() const { return policy_; }
  [[nodiscard]] const std::optional<FlightWeather>& Weather() const { return weather_; }
  [[nodiscard]] const PilotCrew& Crew() const { return crew_; }
  // std::invalid_argument while an aircraft flies: the weather cannot change then.
  void RequireOnGround() const;
  [[nodiscard]] TrafficAwareness& Awareness() { return awareness_; }
  // The threads that fly for it; none before the first step, after `Close` and in a crew of one.
  [[nodiscard]] std::vector<PilotWorkers::Report> Threads() const;

 private:
  static constexpr double kNotFlownYet = std::numeric_limits<double>::infinity();
  struct Flight {
    std::shared_ptr<RouteFlight> route_flight;
    bool heavy{};
    // How long the last two steps out of `Collect` were flown. The next one will take about as long as the shorter of them: the
    // other may have waited for a processor.
    std::array<double, 2> took_s{kNotFlownYet, kNotFlownYet};
    std::shared_ptr<Step> last_step{};  // that was asked for
  };
  struct StepBoard;  // the steps nobody has begun with, and the word that one is flown

  // Has a step flown, by a fast thread if it can be.
  void Give(const std::shared_ptr<Step>& step, bool fast);
  // Puts a step behind the others of its aircraft. False: whoever flies one of those flies this one too.
  bool LineUp(const std::shared_ptr<Step>& step);
  [[nodiscard]] std::vector<std::shared_ptr<Step>> LongestFirst(std::vector<std::shared_ptr<Step>> steps) const;
  [[nodiscard]] PilotSample Fly(const std::string& aircraft_id, RouteFlight& flight, double seconds, const std::optional<Geodetic>& hold);

  std::shared_ptr<const models::FlightModelCatalog> models_;
  std::vector<double> tuning_;
  PilotCrew crew_;
  // What a flight starts with.
  std::shared_ptr<FlightLibraries> libraries_;
  std::shared_ptr<const PilotPolicy> policy_;
  [[nodiscard]] GroundVector Wind() const;

  std::optional<FlightWeather> weather_;
  foundation::records::OrderedMap<std::string, Flight> flights_;
  TrafficAwareness awareness_;
  EntryEstimates estimates_;
  std::shared_ptr<StepBoard> board_;
  std::shared_ptr<PilotWorkers> workers_;  // from the first step on
  std::vector<std::shared_ptr<Step>> handed_over_;
  std::optional<double> sample_cadence_s_;
  std::mutex samples_mutex_;
  foundation::records::OrderedMap<std::string, SampleTrack> samples_;
};

class PilotFleet::Step final : public FlightStep {
 public:
  Step(PilotFleet& fleet, StepRequest request);  // see `Submit`

  // This step, and those of the same aircraft that were asked for meanwhile.
  bool Fly() override;
  [[nodiscard]] bool Done() const;
  // Waits for the answer, and flies meanwhile what nobody has begun with. An aircraft without a flight throws
  // records::MissingField, a defect of the program whatever it threw.
  [[nodiscard]] const StepAnswer& Answer();
  // Only waits, for so many seconds at most. False: it is not there yet.
  [[nodiscard]] bool WaitFor(double seconds) const;

 private:
  friend class PilotFleet;
  enum class State { kWaiting, kFlying, kFlown };
  void Wait();     // as `Answer`, for whoever does not want it
  void FlyOnce();  // on this thread, whatever the state

  PilotFleet& fleet_;
  std::shared_ptr<StepBoard> board_;
  StepRequest request_;
  std::shared_ptr<RouteFlight> flight_;
  double took_s_{};
  State state_{State::kWaiting};  // guarded by the board, as the next line is
  std::shared_ptr<Step> next_;    // of the same aircraft
  StepAnswer answer_;
  std::exception_ptr defect_;
};

// ---- decisions of a pilot ----

// When a pilot asks PSU for a landing: `lead_s` before the touchdown, or once it is near the end of the corridor. The simulation
// gives observations only. An automatic pilot asks at once; in a cockpit the same answer enables the control.
[[nodiscard]] engine::contracts::ArrivalRequestDecision ArrivalRequestDecisionOf(const engine::contracts::ArrivalRequestSituation& situation,
                                                                                 double lead_s);

// The aircraft in the air that a take-off now would come too close to, by flight, each with the first reason found.
//
// A follower can catch up with its leader where the climbs end, while it turns its rotors forward. An arrival can wait in that
// place, or come down through the climb. With everybody else the two paths up to the queue at the destination are compared in
// time. A pad that is only reserved is no traffic yet, and corridors that lead apart are flown together.
[[nodiscard]] std::vector<engine::contracts::DepartureBlocker> DepartureTrafficOf(
    const Geodetic& start, const Geodetic& climb_end, std::span<const engine::contracts::TrafficInSight> others,
    const PilotPolicy& policy, const models::FlightModelCatalog& models);

// What an automatic pilot reads back of the slot PSU gave it: whether the charge lasts, and how long it could still wait. Nothing
// without a slot, and for an aircraft a person flies.
[[nodiscard]] std::optional<engine::contracts::ArrivalReadback> ArrivalReadbackOf(const TrafficRow& row, double now_s);

}  // namespace aerodt::solutions::aam::mission
