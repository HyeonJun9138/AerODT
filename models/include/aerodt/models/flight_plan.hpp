#pragma once

// A whole flight, from the stand it leaves to the charger at the stand it comes to.
//
// A route network says where an aircraft may fly and a vertiport's layout says how it moves on a deck; neither says what
// one flight looks like. Here they are joined into a timed plan: taxi out of the stand along the deck's own taxiways, lift
// off the pad, climb, cruise the corridor, descend, land on the arrival's pad, taxi to a stand and charge there.
//
// Every leg carries its path, how long it takes, and what it costs the battery, so a display can put an aircraft anywhere in
// the flight by asking for a time rather than running a simulation. The aircraft is a tiltrotor, so a leg also says where its
// rotors point (flight_mode.hpp): up for a hover, forward for a cruise, and turning through the climb and the descent the way
// the transition really runs.
//
// Heights are left as they were designed, each with its datum (height_datum.hpp). The numbers are representative ones of a
// plausible air taxi, not a certified performance deck.
//
// Nothing is stored and nothing is fetched. A plan does not change once it is made: share its parts.

#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/flight_mode.hpp"
#include "aerodt/models/ground_motion.hpp"
#include "aerodt/models/height_datum.hpp"
#include "aerodt/models/models_uam_energy.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/models/route_network.hpp"
#include "aerodt/models/uam_operating_profile.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {

inline constexpr int kFlightPlanVersion = 1;

// How near an aircraft has to come to a point of its route for the point to count as reached.
inline constexpr double kHoverCaptureM = 8.0;
inline constexpr double kRouteCaptureM = 150.0;

// One policy for a single flight and for the fleet; a turn of the cruise is never flown as a hover.
[[nodiscard]] double WaypointCapture(bool vertical, double rise_m, double hover_m = kHoverCaptureM,
                                     double route_m = kRouteCaptureM);

// ------------------------------------------------------------------------------------------------ what is asked for

// The largest cabin a caller may declare. Not a rule about airframes: a bound, so that a stranger's file cannot ask for a
// thousand people to walk across a deck.
inline constexpr int kMaximumSeats = 20;
// What a flight is planned to leave with and come back above.
inline constexpr double kDefaultBatteryStartPct = 100.0;
inline constexpr double kDefaultChargeTargetPct = 100.0;
// Turnaround at the stand before the charger is plugged in, and the pause at either end of the deck taxi. Small, but a plan
// without them reads as a vehicle that teleports between stages.
inline constexpr double kGateHoldS = 30.0;

struct PlanRequest {
  std::string from_vertiport;
  std::string to_vertiport;
  // A stand that the deck does not have is replaced by its first one, a pad is not: whoever names one means it.
  std::optional<std::string> from_gate;
  std::optional<std::string> to_gate;
  std::optional<std::string> from_fato;
  std::optional<std::string> to_fato;
  int passengers{};
  std::optional<int> seat_capacity;  // the schedule's; else the aircraft's
  double battery_start_pct{kDefaultBatteryStartPct};
  double charge_target_pct{kDefaultChargeTargetPct};
};

// ------------------------------------------------------------------------------------------------ what it is flown with

// What the aircraft draws in each stage. Power is what makes a battery readout mean anything: a hover costs several times
// what a cruise does.
struct StagePower {
  double gate_out_kw{};
  double gate_in_kw{};
  double takeoff_kw{};
  double climb_kw{};
  double cruise_kw{};
  double descent_kw{};
  double landing_kw{};
  double charge_kw{};

  [[nodiscard]] double Of(FlightStage stage) const;  // 0 for a stage that no plan has
};

// An aircraft with the figures its flight is timed and charged by.
struct PlannedAircraft {
  std::string id;
  std::string label;
  std::string asset_id;  // the model the display draws it with
  int passenger_capacity{};
  double cruise_mps{};
  double climb_mps{};
  double descent_mps{};
  double vertical_mps{};
  double taxi_mps{};
  double battery_capacity_kwh{};
  double charge_power_kw{};
  StagePower power;

  // The representative air taxi: the quad tiltrotor of the model library with the pack of the two-seat class (a pilot and
  // two passengers at true size).
  [[nodiscard]] static PlannedAircraft AirTaxi(const EnergyProfile& two_seats);
  [[nodiscard]] static PlannedAircraft FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Which of the drawn aircraft flies, and what moves it.
struct AircraftChoice {
  std::string asset_id;
  std::string name;
  std::string flight_model_label;
  foundation::records::Json flight_model;  // the reference that a plan carries; it finds the package again

  // An aircraft of the Flight Lab brings its own figures and is flown by its own model.
  struct Design {
    foundation::records::Json visual;  // as the lab lists it
    double hover_kw{};
    double cruise_kw{};
    double battery_kwh{};
    double cruise_mps{};  // the fastest it was designed for
  };
  std::optional<Design> design;
};

// ------------------------------------------------------------------------------------------------ the plan

// Longitude and latitude to seven decimals, the height to centimetres.
struct PlanPoint {
  double longitude_deg{};
  double latitude_deg{};
  double altitude_m{};
  HeightDatum datum;
};

struct FlightLeg {
  // Over a deck: the way it follows and how that is driven.
  struct Taxi {
    TaxiRoute route;
    std::shared_ptr<const GroundMotionProfile> motion;  // nothing when there is no way to drive
  };
  // At the stand, plugged in.
  struct Charge {
    std::optional<std::string> charger;
    std::string gate;
    double energy_kwh{};
    double power_kw{};
    std::optional<double> passenger_hold_s;  // the stand is needed at least this long: people get off
  };

  FlightStage stage{FlightStage::kOther};
  std::string name;  // "G1 → F1"
  std::vector<PlanPoint> path;
  double distance_m{};
  double duration_s{};
  double speed_mps{};

  // By the kind of the stage, one of these.
  std::vector<std::string> waypoints;  // through the air: the places it passes
  std::optional<double> climb_m;       // off the deck or back to it
  std::optional<Taxi> taxi;
  std::optional<Charge> charge;

  // When it runs, counted from the start of the plan, and what it does to the battery.
  double start_s{};
  double end_s{};
  double energy_kwh{};  // below zero: charged
  double battery_start_pct{};
  double battery_end_pct{};
  std::optional<double> shutdown_hold_s;  // of a plan that was flown: the end of its taxi, while the motors stop

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The kinds a stage is drawn and summed by.
enum class LegKind { kGround, kVertical, kAir };
[[nodiscard]] std::string_view NameOf(LegKind kind);  // "ground"

// The stages of a flight in their order, with what each is called on a screen. The three that are flown match the route
// network's segments (C climb, F cruise, G descent), so a leg can be read against the links it came from; the rest belong to
// the vertiport.
struct PlanStage {
  FlightStage stage;
  std::string_view label;
  LegKind kind;
  std::string_view segment;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] std::span<const PlanStage> PlanStages();
[[nodiscard]] const PlanStage& PlanStageOf(FlightStage stage);  // throws std::out_of_range for a stage that no plan has

// One end of the flight.
struct PlanEnd {
  std::string vertiport;
  std::optional<std::string> name;
  std::string gate;
  std::string fato;
  double deck_height_m{};
  double hover_m{};                    // over the deck
  std::optional<std::string> charger;  // of the arrival's stand

  [[nodiscard]] HeightDatum Datum() const { return HeightDatum::Deck(vertiport); }
  [[nodiscard]] foundation::records::Json ToRecord(bool of_arrival) const;  // with the charger of an arrival
};

struct FlightPlan {
  PlanRequest request;
  std::shared_ptr<const BoardingSchedule> boarding;  // nothing when nobody walks
  std::shared_ptr<const BoardingSchedule> alighting;
  PlannedAircraft aircraft;
  AircraftChoice choice;
  OperatingProfile profile;
  PlanEnd departure;
  PlanEnd arrival;
  std::vector<FlightLeg> legs;  // the charge is the last one
  // Of the whole flight.
  double duration_s{};
  double air_distance_m{};
  double ground_distance_m{};
  double energy_kwh{};
  std::size_t waypoints{};

  // The plan as it is stored and shown. `request` is written as it came, with whatever else it says.
  [[nodiscard]] foundation::records::Json ToRecord(foundation::records::Json request) const;
};

// The route network does not join the two pads. Only this, never a taxiway or a permit that is missing now: the network does
// not change, so whoever asks may remember it. A ValueError for whoever goes on after one (problem.hpp).
class UnconnectedAirRoute : public foundation::records::Problem {
 public:
  UnconnectedAirRoute();
};

// What a flight is planned from.
struct PlanSources {
  const VertiportRecord* departure{};  // nothing: there is no such vertiport
  const VertiportRecord* arrival{};
  const RouteNetwork& network;
  const PlannedAircraft& air_taxi;
  const AircraftChoice& aircraft;
  const AircraftDoor& door;
  // How fast it is flown: the taxi, the lift, the cruise. It decides speeds and nothing else: where the flight goes and how
  // high are the route network's, and the aircraft climbs and descends along the route it was assigned.
  OperatingProfile profile;
  const ResolvedAirPath* supplied{};  // the way that a schedule names; else the network's shortest one
  const TaxiRoute* departure_taxi{};  // the way that ground control proposed; else the deck's shortest one
};

// The whole flight as timed legs. Throws std::invalid_argument ("field: reason") that names what stopped it, and
// UnconnectedAirRoute.
[[nodiscard]] FlightPlan BuildPlan(const PlanRequest& request, const PlanSources& sources);

// The taxi of a plan on its own. The way out to the pad and the way back in are driven at different speeds.
[[nodiscard]] FlightLeg GroundLeg(FlightStage stage, std::string name, const TaxiRoute& way, const HeightDatum& deck,
                                  double speed_mps);

// ------------------------------------------------------------------------------------------------ what can be asked for

// A vertiport that a flight can leave from or go to.
struct PlanChoice {
  std::string id;
  std::vector<std::string> gates;
  std::optional<std::string> takeoff_fato;
  std::optional<std::string> landing_fato;
  // The other ones that the links reach from its takeoff pad, by their ids. Nothing when nothing takes off here.
  std::optional<std::vector<std::string>> reachable;
};

// Those of the vertiports that have a stand and a pad that can be used, in their order.
[[nodiscard]] std::vector<PlanChoice> PlanChoices(const std::vector<VertiportRecord>& vertiports, const RouteNetwork& network);

}  // namespace aerodt::models
