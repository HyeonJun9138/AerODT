#pragma once

// A whole day of flights, flown as the clock reaches them.
//
// Not worked out in advance and played back: at every step the engine asks what every aircraft is doing now, and a flight that
// has to wait finds that out as a real one does. It asks the service, and the answer comes back late. The engine owns positions
// and phases. Who lands next is the PSU's business, how an aircraft flies the pilots', who may taxi the ground controller's:
// they sit in the four seats.
//
// What one aircraft does between two decks does not depend on the day: `flight_plan` builds the taxi, the lift, the way and the
// descent. So a route is built once for every pair of stands and every way between them, with heights above the ellipsoid (of
// the decks where they stand, of the terrain where it is known), and shared by all flights that use it. The timing is not
// shared: that is what the day is about.
//
// A virtual method is one in whose place somebody puts a function: a test, a study of the traffic. The engine calls its methods
// by their plain names, so that such a function counts everywhere. One thread at a time owns an engine, the one with the lock
// of its session. docs/architecture/day_engine.md has the order of a step, the rules and the way to change them.

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <typeinfo>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/ground_control_seat.hpp"
#include "aerodt/engine/contracts/obstacle_source.hpp"
#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/engine/contracts/terrain_source.hpp"
#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"
#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/engine/simulation/holding_queue.hpp"
#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/engine/simulation/psu_permits.hpp"
#include "aerodt/engine/simulation/psu_seat.hpp"
#include "aerodt/engine/simulation/route_clearance.hpp"
#include "aerodt/engine/simulation/route_key.hpp"
#include "aerodt/engine/simulation/scenario_state.hpp"
#include "aerodt/engine/simulation/skid_transport.hpp"
#include "aerodt/engine/simulation/terminal_reservations.hpp"
#include "aerodt/engine/simulation/terminal_visits.hpp"
#include "aerodt/engine/simulation/wait_cycles.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/models/ground_routes.hpp"
#include "aerodt/models/models_uam_energy.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/models/route_network.hpp"
#include "aerodt/models/uam_operating_profile.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::engine::simulation {

// What the queue, the bays and the remaining time read of an aircraft is there only while it flies: said, not read past.
inline void RequireRoute(const Aircraft& aircraft) {
  if (!aircraft.route) throw foundation::records::MissingPart(typeid(Route), aircraft.aircraft_id);
}
inline void RequireFlight(const Aircraft& aircraft) {
  if (!aircraft.flight) throw foundation::records::MissingPart(typeid(models::FlightRow), aircraft.aircraft_id);
}

struct AircraftNow;  // aircraft_now.hpp
class ScenarioEngine;

// How often the world is stepped: a cruise at 45 m/s moves less than ten metres, and a whole day is still cheap.
inline constexpr double kStepSeconds = 0.2;
// The ring around a deck in which arrivals wait: far enough out to be clear of the corridors, a floor under its lowest height.
// The pattern shrinks with the wait, for nobody flies far for a short one, down to the smaller radius.
inline constexpr double kHoldRadiusM = 600.0;
inline constexpr double kHoldMinRadiusM = 400.0;
inline constexpr std::int64_t kHoldTiers = 6;
inline constexpr std::int64_t kHoldSlots = 12;
inline constexpr std::size_t kRoutesKept = 4096;
inline constexpr std::size_t kPadVacatesKept = 256;

using LayoutPtr = std::shared_ptr<const models::VertiportLayout>;
using Vertiports = Table<const models::VertiportRecord>;
using DetailRecord = Json::Record;  // what a line of the log says besides its head, in the order of the call
// How far the preparation of a day has come: "initialize" or "forecast", how many of how many.
using Progress = std::function<void(std::string_view stage, std::int64_t done, std::int64_t total)>;

// ---- what the day is given ---------------------------------------------------------------------

// The way back to the engine for whoever it owns: the PSU asks for the stands of a port, the route clearance for the ground.
// Null once the engine is gone, and an answer is then an error: somebody may keep `engine.psu` longer than the engine.
struct EngineLink {
  const ScenarioEngine* engine{};
};

// What an airframe of the schedule flies with, looked up once: the first part of the key of its routes, and what the plan of a
// flight needs of it. (Whether it stands on skids depends on the single aircraft: skid_variant of skid_transport.hpp.)
struct AircraftType {
  RouteKey package;
  models::AircraftChoice choice;
  models::AircraftDoor door;
};
using AircraftTypes = std::function<std::shared_ptr<const AircraftType>(const std::string& asset_id)>;

// Where the cable goes into an airframe, seen from its middle; the pack knows a place for one that does not say.
struct ChargingPort {
  double forward_m{};
  std::optional<double> right_m;
  std::optional<double> height_m;
  double worker_forward_m{};  // how far ahead of it the hand with the cable stands
};
using ChargingPorts = std::function<ChargingPort(const std::string& asset_id)>;

// How long an arrival needs from the touchdown until it is clear of its pad, and what that was worked out from.
struct PadVacate {
  std::vector<Geodetic> way;  // over the deck to the stand
  double speed_mps{};
  double radius_m{};
  bool early_release{};
  double seconds{};
};

struct DaySetup {
  std::shared_ptr<const models::DaySchedule> schedule;
  std::shared_ptr<Vertiports> vertiports;
  std::shared_ptr<const models::RouteNetwork> network;
  std::shared_ptr<const contracts::TerrainSource> elevation;   // null: the decks are the only heights known
  std::shared_ptr<const contracts::ObstacleSource> obstacles;  // null is not an empty source: routes are then chosen otherwise
  std::shared_ptr<PsuSeat> psu;                                // null: one of its own (MakePsu)
  std::shared_ptr<contracts::PilotSeat> pilots;                // null: a rehearsal, every phase takes the time of the plan
  std::shared_ptr<contracts::GroundControlSeat> ground_control;           // null: nobody asks before it taxies
  std::shared_ptr<contracts::VertiportOperatorSeat> vertiport_operators;  // null: nobody reports the pads and stands
  std::shared_ptr<DecisionPolicy> policy;                                 // null: the rule book
  std::string policy_id;                                                  // whose text it is: the caller has the text
  std::optional<models::OperatingProfile> profile;
  std::vector<std::string> provisional_names;           // nodes a plan may name though the network has them only for now
  std::unordered_map<std::string, double> initial_soc;  // by aircraft
  std::shared_ptr<const models::EnergyTable> energy;    // energy.json of the airframe
  AircraftTypes aircraft_types;
  ChargingPorts charging_ports;
};

// ---- small answers -----------------------------------------------------------------------------

struct StandPlace {
  Geodetic position;
  double heading_deg{};
};

// What the options of a departure depend on: who stands and moves on that deck, and what the controller has given away there.
struct DeckStamp {
  std::vector<contracts::GroundObservation> observations;
  std::shared_ptr<const contracts::GroundReviewStamp> claims;  // never null
  friend bool operator==(const DeckStamp& a, const DeckStamp& b) {
    return a.observations == b.observations && *a.claims == *b.claims;
  }
};

// Whether the PSU keeps this arrival waiting, and where it flies meanwhile.
struct QueueAnswer {
  bool queued{};
  std::optional<Geodetic> target;
};

// Where on its route an aircraft flown by hand is.
struct RouteProjection {
  std::int64_t phase_index{};
  std::int64_t segment_index{};
  Geodetic point;
  PhasePtr phase;
};

// Everything the time to the touchdown is worked out from. Within one step the same question comes up many times: every
// candidate for a departure asks for every arrival.
struct RemainingQuestion {
  RoutePtr route;
  std::int64_t index{};
  std::array<double, 3> position{};
  std::int64_t segment_index{};
  std::optional<std::array<double, 3>> velocity_ned_mps;
  std::optional<double> tilt_deg;
  std::optional<double> heading_deg;
  PilotPolicy rules;
  std::shared_ptr<const contracts::PilotSeat> pilots;
  std::optional<std::array<double, 3>> rejoin;  // of the bay it still has to leave
  friend bool operator==(const RemainingQuestion&, const RemainingQuestion&) = default;
};
struct RemainingAnswer {
  RemainingQuestion question;
  double seconds{};
};
// By aircraft: the last answer without and with the queue.
using RemainingTimes = std::unordered_map<std::string, std::array<std::optional<RemainingAnswer>, 2>>;

// Out of the corridor, the wait, and back.
struct HoldPlan {
  PhasePtr exit;
  PhasePtr hold;
  PhasePtr back;
};
struct HoldingFix {
  Geodetic point;
  HoldSlot slot;
};

// Everybody who is seen from one aircraft, itself included.
struct SeparationPicture {
  std::size_t own{};
  std::vector<contracts::SeparationRow> rows;
};

// What a new stand for an arrival comes with.
struct GateChange {
  std::optional<std::string> expected_departure;       // the flight that has to leave the stand first
  std::shared_ptr<const models::TaxiRoute> ground_route;  // null: the shortest one
  bool post_touchdown{};
  std::optional<std::string> reason;
};

// The robots in the way of an aircraft, one after the other: most questions end at the first ones.
class CarrierTrafficSource {
 public:
  virtual ~CarrierTrafficSource() = default;
  [[nodiscard]] virtual std::optional<CarrierTraffic> Next() = 0;
};

// A step the pilots were asked for in this tick, with the route it was decided with.
struct HandedOver {
  AircraftPtr aircraft;
  RoutePtr route;
  std::optional<Geodetic> target;
};

// Everybody who could leave now if there is a stand for it.
struct ReadyDepartures {
  Table<models::FlightRow> flights;       // rows of the plan, in the order in which the aircraft were asked
  std::vector<BundleCandidate> in_order;  // the same in the order of LeavesBefore
};
// A departure that has waited long at its gate, and for what.
struct GateWait {
  std::string aircraft_id;
  std::string vertiport;
  double since_s{};
  std::optional<std::string> fato;  // the pad it waits for. Without: its taxi way
  std::string way_id;               // its taxi way
  RoutePtr route;
  std::vector<std::string> blocked_by;
};

// What a departure is told that waits only because another one has waited longer.
inline constexpr const char* kWaitsInLine = "먼저 기다린 출발편 우선 (GATE 유지)";

// Some who wait for each other, so that none of them would ever move.
struct CircularWait {
  std::vector<std::string> members;  // in alphabetical order
  double since_s{};
  double released_s{-1.0e9};  // when one of them was let go first the last time
  std::string released;       // which one; empty: nobody's way was free
  double room_s{-1.0e9};      // when somebody was told to make room for one of them
};

// Somebody who will use the air over a deck within the next minutes.
struct DeckComing {
  std::string flight_id;
  DeckUse use;
  bool moves{};  // without: it stands at its gate
};

// What the departures of one pass share. Nobody moves meanwhile.
struct DispatchPass {
  std::vector<AircraftPtr> due;                   // those whose time has come
  std::shared_ptr<const ReadyDepartures> ready;   // null: to be asked again, somebody left or changed his mind
  std::shared_ptr<const ParkingBalances> parking;  // null: to be counted again
  std::uint64_t parking_reports{};                 // as of this many reports of the operators
  std::vector<GateWait> waits;                     // who stands in line at the gates for the next pass
  std::unordered_map<std::string, std::shared_ptr<const std::vector<DeckComing>>> coming;  // by port
};

using Proposals = std::vector<std::shared_ptr<const contracts::GroundRouteProposal>>;  // of the ground controller
using TaxiRoutes = std::vector<std::shared_ptr<const models::TaxiRoute>>;              // the same ways as places on the globe
using Corridors = foundation::records::OrderedMap<std::string, std::set<std::int64_t>>;  // whole degrees, by port
// Until when a stand has to be free. Asked at most once, and only if nothing else has decided before.
using ClearBy = std::function<std::optional<double>()>;

// ---- the engine --------------------------------------------------------------------------------

class ScenarioEngine {
 public:
  // An engine without a day: the rule book, no ports, no aircraft, a PSU of its own and nobody in the other seats.
  ScenarioEngine();
  // Keeps what it is given and nothing more: the Python class has not put its methods in place yet. The work is done
  // afterwards, by SetOut of the binding: ReadPlan, the operators to the PSU, Reset, WarmEntryEstimates.
  explicit ScenarioEngine(DaySetup setup);
  ScenarioEngine(const ScenarioEngine&) = delete;
  ScenarioEngine& operator=(const ScenarioEngine&) = delete;
  virtual ~ScenarioEngine();

  // ---- the day: scenario_engine.cpp ----
  // The corridors, the routes that the plan names, the rows, the aircraft. What is wrong with a route is written into its row.
  // Throws std::invalid_argument for a day with more aircraft than stands.
  void ReadPlan();
  void Reset();
  virtual void Close();
  // An empty one for a port nobody has placed, never null.
  [[nodiscard]] virtual LayoutPtr Layout(const std::string& vertiport) const;
  [[nodiscard]] std::vector<std::string> StandsOf(const std::string& vertiport) const;
  [[nodiscard]] bool SameFato(const std::string& vertiport, const std::string& first, const std::string& second) const;
  // What is virtual below is answered by the bindings. A part on which tests put functions has to be an object of its Python
  // class.
  virtual std::shared_ptr<PsuSeat> MakePsu();
  // `StandsOf` for a part that may outlive the engine.
  [[nodiscard]] std::function<std::vector<std::string>(const std::string&)> StandsQuestion() const;
  virtual std::shared_ptr<TerminalReservations> MakeTerminal(const TerminalRules& rules);
  [[nodiscard]] virtual bool HasProposalsOfItsOwn() const { return false; }  // somebody replaced DepartureGroundProposals
  // Somebody replaced `States` or `State`: a fleet is read from those rows then, and not with `Fleet`.
  [[nodiscard]] virtual bool HasStatesOfItsOwn() const { return false; }
  // Set before a run by whoever knows that no Python code has had the day since the run before: its seats are the same then,
  // and nobody has to ask Python for them. A run empties it.
  bool seats_known{false};
  virtual void LookAtSeats() {}
  [[nodiscard]] virtual std::vector<std::string> PythonParts() const { return {}; }  // none: a step asks for no lock of Python
  // Work that takes long and asks nothing of Python: its lock is given back meanwhile.
  virtual void WithoutPythonLock(const std::function<void()>& work) { work(); }

  // ---- routes ----
  [[nodiscard]] virtual double GroundHeightAt(double latitude_deg, double longitude_deg, double fallback) const;
  double ResolvedHeight(double altitude_m, const models::HeightDatum& datum, double latitude_deg, double longitude_deg,
                        double unknown_ground_m);
  double DeckHeightOf(const std::string& vertiport);  // keeps its first answer for good
  virtual StandPlace StandPlaceOf(const std::string& vertiport, const std::string& stand);
  [[nodiscard]] Corridors CorridorBearings() const;
  // The taxiways of a port as the ground controller takes them; a test that draws a deck of its own answers here too.
  [[nodiscard]] virtual contracts::TaxiGraph TaxiGraphOf(const std::string& vertiport) const;
  void ConfigureGroundRoutes();
  void ConfigureDeck(const std::string& vertiport);
  [[nodiscard]] std::shared_ptr<const AircraftType> TypeOf(const std::string& asset_id);  // looked up once
  virtual RoutePtr RouteOf(const FlightPtr& flight);  // throws when the network does not join its pads
  virtual RoutePtr BuildRoute(const FlightPtr& flight, const RouteKey& key);
  virtual void WarmEntryEstimates(const Progress& progress = {});

  // ---- the log ----
  virtual void Record(double now_s, const std::string& kind, const FlightPtr& flight, DetailRecord detail = {});
  void RecordDecision(double now_s, const FlightPtr& flight, const std::string& node, const std::string& outcome,
                      const std::string& reason, DetailRecord detail = {});  // only when it differs from the last one
  void RecordDiagnostic(double now_s, const std::string& component, const std::string& kind, DetailRecord detail = {});
  void AuditGroundRouteProposals(double now_s, const FlightPtr& flight, const DepartureOptions& options);
  virtual void AuditClearances(double now_s);

  // ---- pads ----
  [[nodiscard]] std::vector<HeldResource> ActivePadItems() const;
  [[nodiscard]] virtual std::optional<std::string> ActivePadOwner(const PadKey& pad) const;
  void ObservePadOccupied(const PadKey& pad, const std::string& flight_id, double now_s);
  virtual bool CommitFinalArrival(const AircraftPtr& aircraft, const PadKey& pad, double now_s);
  bool ReleasePadObservation(const PadKey& pad, const std::optional<std::string>& flight_id = std::nullopt,
                             std::optional<double> now_s = std::nullopt);
  virtual void ReleasePadsByOwner(const std::string& flight_id, double now_s);
  Proposals LocalDepartureProposals(const FlightPtr& flight);
  virtual TaxiRoutes DepartureGroundProposals(const FlightPtr& flight);
  // Who is in the way on the route that was chosen; nothing when the controller does not offer it any more.
  std::optional<std::vector<std::string>> SelectedGroundBlockers(const FlightPtr& flight, const std::string& route_id);
  virtual TaxiRoutes ArrivalGroundProposals(const AircraftPtr& aircraft, const std::string& stand,
                                            const ObservationsPtr& observations = {});
  virtual std::vector<std::string> PendingDepartureIds(const std::string& vertiport, double now_s);
  virtual ArrivalCapacityDecision ArrivalDepartureCapacity(const std::string& vertiport, const std::string& fato,
                                                           const std::string& flight_id, double now_s);
  void TerminalRelease(const AircraftPtr& aircraft, TerminalOperation operation, double now_s);
  void ReleaseArrivalPad(const AircraftPtr& aircraft, double now_s);

  // ---- departures: dispatch ----
  std::vector<PermitBlocker> ResourceDepartureBlockers(const FlightPtr& flight, const RoutePtr& route);
  std::optional<DepartureWindow> DepartureArrivalWindow(const FlightPtr& flight, const RoutePtr& route,
                                                        const AircraftPtr& arrival);
  virtual std::vector<PermitBlocker> DepartureBlockers(const FlightPtr& flight, const RoutePtr& route);
  virtual PlannedFlight SelectFatos(const FlightPtr& flight, double now_s);  // not a question: it decides and writes
  void StandInLine(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route,
                   const std::optional<std::string>& pad, std::vector<std::string> blocked_by, double now_s);
  const GateWait* FirstInLine(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route);
  bool TaxiWaysMeet(const GateWait& wait, const std::string& way_id, const Route& route, double clearance_m);

  // ---- when to leave, by how busy the decks are: deck_load ----
  // The traffic is always that of now, by the clock of the engine: whoever asks may mean to leave later.
  std::shared_ptr<const std::vector<DeckComing>> ComingOver(const std::string& vertiport);
  double WaitsOverDeck(const std::string& vertiport, const std::string& flight_id, const DeckUse& own, bool mature);
  double WaitsOnItsPad(const Aircraft& aircraft, const models::FlightRow& flight, const std::string& pad, double taxi_s);
  ObservationsPtr DepartureObservations();
  std::optional<DeckStamp> GroundReviewStampOf(const std::string& vertiport);  // nothing: ask anew every time
  virtual std::shared_ptr<const DepartureOptions> OptionsOf(const FlightPtr& flight, bool dynamic_ground);
  [[nodiscard]] bool EnergyReady(const AircraftPtr& aircraft, const FlightPtr& flight, double horizon_s = 0.0) const;
  FlightPtr ReadyDeparture(const AircraftPtr& aircraft, double now_s);
  void MaybeDepart(const AircraftPtr& aircraft, double now_s);
  ParkingBalances ParkingAdmissionFacts(double now_s);
  virtual std::shared_ptr<PreparedDeparture> PrepareDeparture(const AircraftPtr& aircraft, double now_s);  // null: not now
  void DeferDeparture(const std::shared_ptr<PreparedDeparture>& prepared, double now_s, const std::string& reason);
  void CommitDeparture(const std::shared_ptr<PreparedDeparture>& prepared, double now_s);
  // For everybody who writes what a departure depends on: a booking, or the next flight of an aircraft.
  void ForgetReadyDepartures() {
    if (!dispatch) return;
    dispatch->ready = nullptr;
    dispatch->coming.clear();
  }

  // ---- predictions and the entry to a port: forecast ----
  virtual void RefreshPredictions(double now_s);
  contracts::ArrivalRequestDecision PilotArrivalRequestDecision(const AircraftPtr& aircraft);
  virtual void AskPsu(const AircraftPtr& aircraft, double now_s);
  // Another pad or stand for an arrival that is still far out: arrival_allocation::Review. A test switches it off here.
  virtual void ReviewArrivalAllocation(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations = {});
  virtual std::shared_ptr<EntryBooking> PreviewArrivalEntry(const AircraftPtr& aircraft, const FlightPtr& flight,
                                                            const RoutePtr& route, double now_s, bool cached_only = false,
                                                            const std::shared_ptr<EntryBooking>& mature_booking = {});
  virtual bool MeterArrivalEntry(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route, double now_s);

  // ---- the deck: ground ----
  [[nodiscard]] double GroundRadius(const AircraftPtr& aircraft) const;
  [[nodiscard]] virtual contracts::GroundPoint GroundXy(const std::string& vertiport, const Geodetic& point) const;
  models::RouteGeometryPtr PhaseGroundGeometry(const std::string& vertiport, const PhasePtr& phase);
  ObservationsPtr GroundObservations();  // the picture of the tick, or a new one when somebody has moved
  virtual ObservationsPtr GroundObservationsNow();
  virtual bool PushbackFits(const AircraftPtr& aircraft, const std::vector<Geodetic>& path, const std::string& vertiport);
  void StartGround(const AircraftPtr& aircraft, double now_s);
  [[nodiscard]] std::optional<std::string> ShutsIn(const AircraftPtr& departure, double now_s);
  void ReplaceGroundPhase(const AircraftPtr& aircraft, const PhasePtr& phase);  // a new route with the OLD key
  void GroundPermissions(double now_s, const ObservationsPtr& observations = {});
  bool DepartureMergeClear(const AircraftPtr& aircraft, double now_s);  // not a question: it writes
  // The arrivals at the other pads of its port that come down through the space it is about to climb in.
  std::vector<contracts::DepartureBlocker> ArrivalColumnBlockers(const AircraftPtr& aircraft, const Geodetic& pad);
  // Everybody in the air whom its pilot has to look at before the take-off.
  [[nodiscard]] std::vector<contracts::TrafficInSight> TrafficFor(const Aircraft& aircraft, const Geodetic& pad) const;
  void FlyGround(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations = {});
  void ObserveGroundDeparture(const AircraftPtr& aircraft, double now_s);

  // ---- the robots that carry aircraft on skids: carriers ----
  std::unique_ptr<CarrierTrafficSource> CarrierTrafficOf(const AircraftPtr& aircraft, const ObservationsPtr& observations);
  std::shared_ptr<const CarrierHomes> CarrierHomesOf(const std::string& vertiport);
  // The way of a robot to the pad of an arrival; null when there is none.
  models::RouteGeometryPtr RobotWay(const std::string& vertiport, const std::string& equipment, const Aircraft& arrival);
  [[nodiscard]] std::vector<AircraftPtr> CarrierRequests(const std::optional<std::string>& vertiport = std::nullopt) const;
  void DispatchCarriers(double now_s, const ObservationsPtr& observations);
  void GoOnWithCarrier(const AircraftPtr& aircraft, const GroundJob& before);
  // Whether a robot works for it. One that has brought it to its pad and stands in its bay again is free for the next one.
  [[nodiscard]] bool HasRobotAtWork(const Aircraft& aircraft) const;
  Json CarrierStatus(const std::string& vertiport);
  bool ServiceSkids(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations);

  // ---- in the air: flight ----
  virtual void Fly(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations = {});
  void FlyNative(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations = {});
  virtual void ObserveNative(const AircraftPtr& aircraft, const RoutePtr& route, const std::optional<Geodetic>& target,
                             const contracts::PilotSample& sample, double now_s);
  virtual void NativeFailed(const AircraftPtr& aircraft, double now_s, const std::string& problem);
  virtual void Arrive(const AircraftPtr& aircraft, double now_s);
  // Around the flights of one step, for whoever makes it: from the first on FlyNative hands its steps over where the pilots
  // can take them, the second waits for them and observes, the third throws away what a step that failed has left.
  void BeginHandingOver();
  void ObserveHandedOver(double now_s);
  void DropHandedOver() noexcept;
  // The holds of a rehearsal without pilots.
  std::optional<HoldPlan> HoldPhases(const AircraftPtr& aircraft, const PhasePtr& finished, double now_s,
                                     const ObservationsPtr& observations = {});  // not a question: it writes
  void EnterHold(const AircraftPtr& aircraft, const HoldPlan& plan, double now_s);
  HoldingFix HoldingFixAt(const std::string& vertiport, const Geodetic& entry,
                          std::optional<double> radius_m = std::nullopt);

  // ---- places to wait: bays ----
  virtual std::optional<WaitingRoute> BuildWaitingRoute(const AircraftPtr& aircraft, const FlightPtr& flight,
                                                        const RoutePtr& route, double now_s);
  // Nothing: every bay is taken.
  bool TakesOtherPad(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route, double leaves_s, double now_s);
  void CommitWaitingRoute(const std::shared_ptr<BayReservation>& reservation, const FlightPtr& flight,
                          const RoutePtr& route, double now_s);
  bool PrepareWaitingRoute(const AircraftPtr& aircraft, double now_s);
  std::shared_ptr<BayReservation> ReserveManualBay(const AircraftPtr& aircraft, double now_s);
  virtual bool NearQueueEntry(const AircraftPtr& aircraft);
  virtual std::vector<TrafficObservation> QueueObservations();
  virtual bool QueueTransferClear(const AircraftPtr& aircraft, const Geodetic& target,
                                  const std::optional<Geodetic>& origin = std::nullopt);
  bool QueueTransferOverGround(const AircraftPtr& aircraft, const Geodetic& target,
                               const std::optional<Geodetic>& origin = std::nullopt);
  virtual bool QueueReturnClear(const AircraftPtr& aircraft);
  // Marks it for good.
  bool PlannedBayPassed(const AircraftPtr& aircraft, const std::shared_ptr<BayReservation>& reservation);
  [[nodiscard]] bool FliesToBay(const AircraftPtr& aircraft, const std::shared_ptr<BayReservation>& reservation);
  RoutePtr ArrivalAuthorityRoute(const RoutePtr& route);  // the same route when nothing was cut off
  virtual Geodetic QueueAnchor(const AircraftPtr& aircraft, const RoutePtr& route = {});
  virtual std::int64_t ArrivalQueueRank(const AircraftPtr& aircraft);
  std::int64_t HoldingLegIndex(const RoutePtr& route);
  std::int64_t PlannedHoldingRank(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route);
  [[nodiscard]] double HoldingFloorAt(double latitude_deg, double longitude_deg, double radius_m,
                                      double open_ground_margin_m = 5.0) const;
  [[nodiscard]] std::string HoldingWaitReason() const;
  [[nodiscard]] virtual bool HoldingLegClear(const Geodetic& start, const Geodetic& target) const;
  [[nodiscard]] Geodetic HoldingEndpoint(const models::RouteNode& node, double fallback) const;
  // The places above a pad where nobody has surveyed any: FatoPositions of the queue. A test gives places of its own here.
  [[nodiscard]] virtual std::vector<BayCandidate> HoldingPlaces(const Geodetic& anchor, std::int64_t rank,
                                                                double horizontal_m) const;
  // One after the other: whether there is a bay at all is asked far more often than for all of them.
  virtual std::unique_ptr<BayCandidates> QueueCandidates(const AircraftPtr& aircraft, const FlightPtr& flight = {},
                                                         const RoutePtr& route = {});
  [[nodiscard]] std::string TerminalWaitReason(const std::vector<TerminalBlocker>& blockers) const;

  // ---- the queue in the air: queue ----
  virtual QueueAnswer QueueInstruction(const AircraftPtr& aircraft, bool waiting, double now_s, double step_s,
                                       const std::string& hold_reason = {}, bool pause_return = false);
  SeparationPicture SeparationObservations(const AircraftPtr& aircraft);
  bool HoldingAboveFinal(const AircraftPtr& aircraft);
  std::optional<Geodetic> SeparationFix(const AircraftPtr& aircraft);

  // ---- turns over a deck: deck ----
  [[nodiscard]] bool SharesDeckAir() const;
  bool AtDeckEdge(const AircraftPtr& aircraft);
  [[nodiscard]] std::shared_ptr<const BayReservation> BayAside(const Aircraft& aircraft) const;
  bool GoesAside(const AircraftPtr& aircraft, double now_s);
  OnTheWayToBay GoesOnToBay(const AircraftPtr& aircraft, const Geodetic& bay, double now_s);
  void GoOnFromBay(const AircraftPtr& aircraft);
  void GoOnPastCorner(const AircraftPtr& aircraft);
  [[nodiscard]] bool HasPadOf(const Aircraft& departure, const Aircraft& arrival) const;
  [[nodiscard]] bool WaitsForDepartureOnItsPad(const Aircraft& arrival, double now_s) const;
  [[nodiscard]] bool DepartureOnItsPad(const Aircraft& arrival, double now_s) const;
  [[nodiscard]] bool TurnsOffSoon(const Aircraft& aircraft) const;
  [[nodiscard]] RoutePtr WayPastBay(const AircraftPtr& aircraft, bool shortly_before) const;
  bool PassBay(const AircraftPtr& aircraft, const RoutePtr& way, double now_s);
  bool ComesByBayAgain(const AircraftPtr& aircraft, double now_s);
  [[nodiscard]] FlownWayPtr Foresee(const contracts::WayAhead& ahead, bool stays = false) const;
  [[nodiscard]] FlownWayPtr Stands(const Geodetic& place) const;
  [[nodiscard]] FlownWayPtr Stops(const Aircraft& aircraft, double goes_on_s, const std::optional<Geodetic>& place = {}) const;
  FlownWayPtr GoesOn(const AircraftPtr& aircraft, double now_s);
  [[nodiscard]] FlownWayPtr Released(const AircraftPtr& aircraft) const;
  [[nodiscard]] FlownWayPtr ComesDown(const Aircraft& aircraft) const;
  [[nodiscard]] double WaitsOverPadFor(const Aircraft& aircraft, double now_s) const;
  [[nodiscard]] std::optional<double> StandsBackFor(const AircraftPtr& aircraft, double now_s);
  [[nodiscard]] bool CanStandBackFor(const Aircraft& arrival, const Aircraft& departure, double waits_s, double now_s);
  double LandsIn(const AircraftPtr& aircraft, double now_s);
  bool GiveTurn(const AircraftPtr& aircraft, const PadKey& pad, double now_s);
  void GiveTurnBack(const AircraftPtr& aircraft, double now_s);
  [[nodiscard]] bool PadClosed(const PadKey& pad, double now_s) const;
  [[nodiscard]] bool PadClosedTo(const Aircraft& aircraft, const PadKey& pad, double now_s) const;
  [[nodiscard]] bool PadTakes(const Aircraft& aircraft, const PadKey& pad, double now_s) const;
  bool LandsBehind(const AircraftPtr& aircraft, const PadKey& pad) const;
  std::vector<DeckNeighbour> PadKeepers(const AircraftPtr& aircraft, double now_s);
  bool PadFreeInTime(const AircraftPtr& aircraft, const PadKey& pad, double now_s);
  struct Neighbour {
    AircraftPtr aircraft;
    FlownWayPtr way;
  };
  std::vector<Neighbour> Around(const AircraftPtr& aircraft, double range_m, double now_s,
                                const std::function<bool(const Aircraft&)>& matters);
  struct Meeting {
    double in_s{std::numeric_limits<double>::infinity()};
    std::string aircraft_id;  // the first one
    double nearness{};        // to all of them, 0 when it keeps the limits (NearnessOf)
  };
  [[nodiscard]] FlownWayPtr GoesFirstOn(const AircraftPtr& aircraft, double now_s) const;
  std::vector<Neighbour> InTheWayOf(const AircraftPtr& aircraft, double now_s);
  bool WayIsFree(const AircraftPtr& aircraft, double now_s);
  bool MakesRoomFor(const AircraftPtr& aircraft, const std::vector<std::string>& members, double now_s);
  // Above zero: standing is clearly better than going on, by the meetings it brings. Below: it is clearly worse.
  [[nodiscard]] static int StandsBetter(const Meeting& stands, const Meeting& goes);
  [[nodiscard]] static Meeting FirstMeeting(const FlownWayPtr& own, const std::vector<Neighbour>& others,
                                            const AirLimits& limits);
  GivingWay GivesWay(const AircraftPtr& aircraft, double now_s);
  std::optional<Geodetic> PlaceBeside(const AircraftPtr& aircraft, const std::function<bool(const Geodetic&)>& is_good);
  std::optional<Geodetic> PlaceBeside(const AircraftPtr& aircraft, const std::vector<Neighbour>& others, const AirLimits& limits);
  std::optional<Geodetic> PlaceOffTheWayOf(const Neighbour& waits, const AircraftPtr& aircraft, double now_s);
  FlownWayPtr SeenFromOthers(const AircraftPtr& aircraft, const Aircraft& by, double now_s);
  std::optional<Neighbour> LetsGo(const AircraftPtr& aircraft, const FlownWayPtr& way, double now_s);
  [[nodiscard]] bool SlowsBetter(const Aircraft& aircraft, const FlownWay& goes_on, const Meeting& stands,
                                 const std::vector<Neighbour>& others, const AirLimits& limits) const;
  [[nodiscard]] bool SlowsFor(const std::string& aircraft_id, const std::string& other_id, double now_s);
  [[nodiscard]] std::optional<OnTheWay> AheadOnItsWay(const Neighbour& own, const Geodetic& place, double within_m,
                                                      double beside_m) const;
  double FollowsAt(const Neighbour& follower, const Neighbour& other, bool stands_too = false) const;
  bool KeepsBehind(const Neighbour& follower, const Neighbour& other) const;
  double ComesPastAt(const AircraftPtr& aircraft, double now_s);
  bool MovesIntoTheWay(const AircraftPtr& aircraft, const std::string& other_id, double right_m, double now_s);
  double PaceFor(const AircraftPtr& aircraft, double now_s);
  // Whether that took the other one into account.
  bool HasLookedAt(const Aircraft& aircraft, const std::string& other_id, double now_s);
  [[nodiscard]] double BrakingWay(const Aircraft& aircraft, bool at_most = false) const;
  [[nodiscard]] Geodetic Ahead(const Aircraft& aircraft, double distance_m) const;
  std::optional<Geodetic> StopsOnItsWay(const AircraftPtr& aircraft, double now_s);
  std::optional<Geodetic> StopsBefore(const AircraftPtr& aircraft, double now_s, bool on_its_way = false);
  std::optional<Geodetic> StopsBehind(const AircraftPtr& aircraft, double now_s);
  std::optional<Geodetic> StopsAtLane(const AircraftPtr& aircraft, double now_s);
  std::optional<Geodetic> StepsAside(const AircraftPtr& aircraft, double now_s);
  FlownWayPtr ComesToStand(const Aircraft& aircraft) const;
  FlownWayPtr FliesToWait(const Aircraft& aircraft, const Geodetic& place, double goes_on_s = 0.0) const;
  [[nodiscard]] double AskedSpeed(const Aircraft& aircraft) const;
  [[nodiscard]] double RotorsUpIn(const Aircraft& aircraft) const;
  FlownWayPtr MovesOn(const Aircraft& aircraft, double now_s) const;
  struct Pass {
    double apart_m{std::numeric_limits<double>::infinity()};
    std::string aircraft_id;
    bool on_its_wing{};
  };
  Pass NearestPass(const FlownWay& flies, const std::vector<Neighbour>& others, double now_s);
  void MovesOver(const AircraftPtr& aircraft, double now_s);
  RightSide KeepsRight(const Aircraft& aircraft, double right_m, double until_s) const;
  Geodetic StandBack(const AircraftPtr& aircraft, const Geodetic& stop, double now_s, double step_s);
  struct DeckScene;
  struct DeckOutlook;
  DeckScene LookOverDeck(const std::string& vertiport, double now_s);
  DeckOutlook OrderDeck(const std::string& vertiport, const DeckScene& scene, const DeckOrder::Port& port, double now_s);
  void PlanDeckAt(const std::string& vertiport, DeckOrder::Port& port, double now_s);
  [[nodiscard]] std::optional<double> TaxiesFor(const Aircraft& aircraft) const;
  [[nodiscard]] contracts::WayAhead FromBay(const Aircraft& aircraft, bool from_here = false) const;
  std::vector<contracts::DepartureBlocker> DeckBlockers(const AircraftPtr& aircraft, PadOperation operation, double now_s,
                                                        const RoutePtr& way = nullptr);

  // ---- waits that go round in a circle: waits ----
  std::vector<Wait> WaitsNow(double now_s);
  void LookForCircularWaits(double now_s);
  void ReleaseOne(CircularWait& circle, const std::vector<Wait>& waits, double now_s);
  [[nodiscard]] FlightPtr FlightOf(const AircraftPtr& aircraft) const;

  // ---- how long it still takes: time ----
  bool UnderActiveFinal(const AircraftPtr& aircraft, const PadKey& pad);
  virtual bool AtFinalGate(const AircraftPtr& aircraft);
  // Whether `Remaining` counts for it what the flight really takes. The order over a shared deck and the reports on the charge
  // hang on that time.
  [[nodiscard]] bool CountsAsFlown(const Aircraft& aircraft) const;
  double UnimpededRemaining(const AircraftPtr& aircraft);  // ComputeRemaining without the queue, never Remaining
  virtual double Remaining(const AircraftPtr& aircraft, bool include_queue = true);
  virtual double ComputeRemaining(const AircraftPtr& aircraft, bool include_queue = true);
  [[nodiscard]] virtual double RouteLegEta(const Geodetic& from, const Geodetic& to, const PhasePtr& phase) const;
  std::vector<double> PhaseLegEtas(const PhasePtr& phase);
  std::optional<RouteProjection> ManualRouteProjection(const AircraftPtr& aircraft);
  double ManualRemainingRouteEta(const AircraftPtr& aircraft);

  // ---- a stand for an arrival: gates ----
  PhasePtr ArrivalCandidate(const AircraftPtr& aircraft, const std::string& stand);  // null: no way to it
  std::optional<double> TaxiClearTime(const std::string& aircraft_id, const models::RouteGeometryPtr& geometry, double radius_m,
                                      double now_s);
  bool TaxiClearsBefore(const std::string& aircraft_id, const models::RouteGeometryPtr& geometry, double radius_m,
                        double now_s, double deadline_s);
  virtual RoutePtr ArrivalEntryRoute(const AircraftPtr& aircraft, double remaining_s);  // null: not part by part
  bool ArrivalStagingClear(const AircraftPtr& aircraft, const AircraftPtr& departure, const ObservationsPtr& observations);
  bool ForecastArrivalGate(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations,
                           std::optional<double> clear_by_s, bool native_final);  // not a question: it writes
  virtual std::vector<std::string> GatePathBlockers(const AircraftPtr& aircraft, const PhasePtr& phase,
                                                    const ObservationsPtr& observations = {},
                                                    std::optional<double> now_s = std::nullopt,
                                                    std::optional<double> clear_by_s = std::nullopt,
                                                    const models::RouteGeometryPtr& geometry = {});
  virtual void AssignLandedGates(double now_s, const ObservationsPtr& observations = {});
  // Not a question: it writes.
  virtual bool EnsureArrivalGate(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations = {},
                                 std::optional<double> clear_by_s = std::nullopt, const ClearBy& clear_by = {});
  bool RetargetArrivalGate(const AircraftPtr& aircraft, const std::string& stand, const GateChange& change = {});

  // ---- what others are shown: report ----
  virtual std::vector<Json> States();
  [[nodiscard]] double PhaseShare(const AircraftPtr& aircraft) const;
  [[nodiscard]] double Tilt(const AircraftPtr& aircraft) const;
  double TimeToTouchdown(const AircraftPtr& aircraft);                                // from its stand on
  [[nodiscard]] Json Adherence(const AircraftPtr& aircraft, double now_s);            // null outside of a flight
  [[nodiscard]] Json PassengerFlow(const AircraftPtr& aircraft, double now_s) const;  // null when nobody walks
  virtual Json State(const AircraftPtr& aircraft);
  [[nodiscard]] static Json GateAssignment(const AircraftPtr& aircraft);  // null outside of a flight
  [[nodiscard]] virtual Json Summary();
  Json Track(const std::string& aircraft_id);  // null for an aircraft nobody knows
  virtual Json FlightDetail(const std::string& flight_id);  // null for a flight nobody knows
  // For the session, in C++ only.
  [[nodiscard]] std::vector<AircraftNow> Fleet();  // a copy that shares nothing with the engine
  [[nodiscard]] AircraftNow Now(const AircraftPtr& aircraft);  // its row of Fleet
  // The nearer of these vertiports with the height of its deck; none when nobody knows where they are.
  [[nodiscard]] std::optional<contracts::SurfaceReference> NearestDeck(const std::vector<std::string>& ends, double latitude_deg,
                                                                       double longitude_deg);
  [[nodiscard]] bool DayDone() const;                    // closed, every aircraft finished, nobody charging or about to
  [[nodiscard]] bool AnyFailed() const;
  [[nodiscard]] std::int64_t ChargingCount() const;  // on a charger or about to be
  [[nodiscard]] std::vector<LogLine> DiagnosticsSince(std::int64_t sequence) const;
  // Of any flight when none is named. Null: none.
  [[nodiscard]] LogLine LastEvent(const std::optional<std::string>& flight_id, std::string_view kind) const;

  // ---- the clock: tick ----
  // Whole steps up to `to_s`, on a clock of whole nanoseconds. `enough` is asked after every step and ends the call. What is
  // left of the time comes back.
  virtual double AdvancePlayback(double to_s, const std::function<bool()>& enough = {});
  void Advance(double to_s);  // the other clock: it adds 0.2 to the time
  virtual void Step(double now_s, double step_s);
  virtual void StepObservations(double now_s, double step_s);

  // ---- the state ---------------------------------------------------------------------------------
  // Open to the modules that work on it (scenario_energy, arrival_allocation, the hand flying) and to the bindings. A table is
  // a shared_ptr, never null: Python may keep one that the engine has replaced.

  std::shared_ptr<const models::DaySchedule> schedule;
  std::shared_ptr<Vertiports> vertiports;
  std::unordered_map<std::string, std::shared_ptr<const contracts::TaxiGraph>> taxi_graphs;  // by port, read with it
  std::shared_ptr<const models::RouteNetwork> network;
  std::shared_ptr<const contracts::TerrainSource> elevation;
  std::shared_ptr<const contracts::ObstacleSource> obstacles;
  std::optional<RouteClearance> route_clearance;  // there exactly when `obstacles` is
  std::shared_ptr<PsuSeat> psu;                   // never null
  PartPtr<contracts::PilotSeat> pilots;
  PartPtr<contracts::GroundControlSeat> ground_control;
  PartPtr<contracts::VertiportOperatorSeat> vertiport_operators;
  std::shared_ptr<DecisionPolicy> policy;  // never null, read at every use: tests change a rule of an engine that flies
  std::string policy_id;                   // the first 16 digits of the sha256 of its sorted text, as the day began
  std::optional<models::OperatingProfile> profile;
  std::vector<std::string> provisional_names;
  std::unordered_map<std::string, double> initial_soc;
  std::shared_ptr<const models::EnergyTable> energy;  // null only in an engine without a day
  AircraftTypes aircraft_types;
  ChargingPorts charging_ports;
  std::unordered_map<std::string, std::shared_ptr<const AircraftType>> types;  // by asset, those of the schedule first
  std::shared_ptr<Table<models::FlightRow>> flights;  // of two with one id the last counts, in the place of the first
  std::shared_ptr<AircraftTable> fleet;               // engine.aircraft, in the order of the schedule
  std::shared_ptr<Corridors> corridors;
  double time_s{};
  double opens_s{};
  double closes_s{};

  // Kept over a reset.
  std::shared_ptr<foundation::records::OrderedMap<std::string, double>> deck_heights;
  // The ways that a plan names, by those names: the same nested key that stands in the key of a route.
  std::shared_ptr<foundation::records::OrderedMap<RouteKey, std::shared_ptr<const models::ResolvedAirPath>>> supplied_routes;
  std::unordered_map<RouteKey, RoutePtr> routes;  // null: the network does not join them, and that is remembered too
  std::vector<RouteKey> route_order;              // the oldest goes when there are more than kRoutesKept
  std::vector<PadVacate> pad_vacates;             // the oldest first; every prediction asks for the same few, and it takes long
  std::shared_ptr<Table<const CarrierHomes>> carrier_bays;  // though this one is emptied by a reset

  // New with every reset.
  models::InitialState initial_state;
  std::shared_ptr<std::vector<LogLine>> events;       // 20,000 lose the oldest 5,000
  std::shared_ptr<std::vector<LogLine>> diagnostics;  // 50,000 lose the oldest 10,000
  std::int64_t event_sequence{};
  std::int64_t diagnostic_sequence{};
  std::shared_ptr<std::vector<std::string>> problems;
  std::int64_t direct_flights{};
  bool started{};
  std::shared_ptr<Table<PortHolds>> holds;
  std::shared_ptr<Table<EntryBooking>> entry_forecasts;  // its order decides who enters first
  std::shared_ptr<Table<ArrivalReview>> arrival_reviews;
  std::unordered_map<std::string, contracts::ArrivalEnergyLevel> pilot_energy_reports;
  std::shared_ptr<foundation::records::OrderedMap<PadKey, std::string>> legacy_active_pads;  // who is on a pad, unreported
  std::shared_ptr<TerminalReservations> terminal;                                            // never null
  std::shared_ptr<foundation::records::OrderedMap<std::string, PlannedFlight>> assigned_plans;
  // By flight and stand: the options, and what they were made from.
  std::map<std::pair<std::string, std::string>, std::shared_ptr<const DepartureOptions>> assignment_options;
  std::map<std::pair<std::string, std::string>, std::optional<DeckStamp>> assignment_stamps;
  std::map<std::pair<std::string, std::string>, std::string> decision_states;  // by flight and node, the last decision as text
  std::unordered_map<std::string, std::string> ground_proposal_states;
  TerminalVisits terminal_visits;

  // Of the step that is running.
  std::optional<RemainingTimes> remaining_times;  // nothing outside of one: then every question is worked out
  ObservationsPtr dispatch_ground;              // one picture for all departures of a pass; a departure renews it
  std::optional<DispatchPass> dispatch;         // nothing outside of a pass: then the whole fleet counts
  std::vector<std::string> leaves_together;     // the flights that exchange places, while they are prepared
  std::vector<GateWait> gate_line;              // as of the last pass
  std::vector<CircularWait> circular_waits;     // as of the last look
  double circular_waits_looked_s{};
  std::unordered_map<std::string, bool> taxi_ways_meet;  // by the names of the two ways
  // What the pilots fly in this step, in the order of their answers. Nothing outside of one, or with a seat that cannot: then
  // an aircraft is flown and observed before the next one decides.
  std::optional<std::vector<HandedOver>> handed_over;

 private:
  struct CorridorIndex;  // the corridors of one network, found by the places they join
  class QueueBays;
  struct GroundPicture;
  struct ProjectedPhase;

  double KeptRemaining(const AircraftPtr& aircraft, bool include_queue);
  std::shared_ptr<const CorridorIndex> ProtectableCorridors();
  void ObserveAnswer(const HandedOver& step, const contracts::StepAnswer& answer, double now_s);  // throws what went wrong
  // The parts of RefreshPredictions.
  contracts::ArrivalObservation ObserveArrival(const AircraftPtr& aircraft, double remaining_s, double now_s,
                                               const ObservationsPtr& observations);
  void SequenceArrivals(const ArrivalObservations& expected, std::vector<contracts::TrafficRow>& traffic, double now_s);
  void InstructPilots(const std::vector<contracts::TrafficRow>& traffic, double now_s);
  [[nodiscard]] std::shared_ptr<const ReadyDepartures> ReadyDeparturesNow(double now_s);
  [[nodiscard]] std::shared_ptr<const ParkingBalances> ParkingNow(double now_s);
  std::shared_ptr<PreparedDeparture> PrepareMember(const AircraftPtr& aircraft, const std::string& flight_id, double now_s);
  [[nodiscard]] bool PromiseDeparture(PreparedDeparture& prepared, double now_s);

  std::shared_ptr<EngineLink> link_;  // emptied by the destructor
  std::shared_ptr<const CorridorIndex> corridor_index_;  // of `network` as it was at the last question
  // What the ground has worked out and may use again. Each is compared with what it was made of.
  std::shared_ptr<const GroundPicture> ground_picture_;
  std::unordered_map<const Phase*, std::shared_ptr<const ProjectedPhase>> projected_phases_;
  models::RouteOverlapTable carrier_overlaps_;
  std::map<std::pair<std::string, std::string>, models::RouteGeometryPtr> robot_ways_;  // by robot and pad; with carrier_bays
};

// ---- functions of their own --------------------------------------------------------------------

[[nodiscard]] TerminalRules TerminalRulesOf(const PsuPolicy& rules);
// What an aircraft is told that has its place in the order of arrivals and is not up yet.
[[nodiscard]] std::string EntryWaitReason(const models::FlightRow& flight);
// The pad at one end of a route, or the planned one when the route names none.
[[nodiscard]] std::string PadOf(const std::shared_ptr<const RouteEnd>& end, const std::string& planned);
// The pad it will land on.
[[nodiscard]] inline std::string ArrivalPadOf(const Route& route, const models::FlightRow& flight) {
  return PadOf(route.arrival, flight.arrival_fato);
}
// The place so far away on this bearing; the height stays.
[[nodiscard]] Geodetic Offset(const Geodetic& from, double bearing_deg, double distance_m);
[[nodiscard]] double AngleBetween(double first_deg, double second_deg);
// Whether an approach that was started earlier still has this pad before it. One that went back to the queue does not: the
// later one on short final would wait for it, and it for the way that the later one blocks.
[[nodiscard]] bool ArrivalAhead(const Permit& clearance, const std::vector<Permit>& clearances, const std::string& vertiport,
                                const std::string& fato);

// Whether somebody who waits at this point is in the way of the corridor between the two others.
[[nodiscard]] bool HoldingCorridorBlocked(const Geodetic& point, const Geodetic& first, const Geodetic& second,
                                          const Separation& separation, double width_m);
struct CorridorEdge {
  Geodetic from;
  Geodetic to;
  double width_m{};
};
// The same for a surveyed bay, which keeps out of the whole column of air over a corridor.
[[nodiscard]] bool SurveyedCorridorBlocked(const Geodetic& point, std::span<const CorridorEdge> corridors, double horizontal_m);
// The leg of a planned descent that comes closest to the ring of bays around the pad.
// The descent as whoever comes from a bay flies it: straight to the pad, without the way out of the lane.
[[nodiscard]] std::vector<Geodetic> WithoutMerge(const Phase& descent);
[[nodiscard]] std::size_t HoldingSegment(std::span<const Geodetic> points, const Geodetic& pad, double radius_m);

}  // namespace aerodt::engine::simulation
