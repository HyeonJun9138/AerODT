#pragma once

// One airframe of a scheduled day, flown by a person instead of the model.
//
// Two things change with the hand-over. Its place comes from whoever holds the stick and not from the route, and its permissions
// have to be asked for. Everything else stays: it keeps its flight, its stand and its place in the sequence, and the others see
// it where it is, wait for the pad it is on and are held behind it when it is late.
//
// A person can also leave without a permission or fly through a hold. The service puts aircraft into an order and stops none, so
// nothing is prevented here: it is said to the pilot and written down.

#include <array>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/simulation/hand_leg.hpp"
#include "aerodt/engine/simulation/manual_altitude.hpp"
#include "aerodt/engine/simulation/manual_procedure.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation::manual_takeover {

using manual_procedure::Answer;

// The phase of an aircraft in the air under a hand: none of the ground phases, and none that walks along a route.
inline constexpr const char* kPhaseInAir = "manual";
// Taxiing out, or waiting at the stand with a permission to.
inline constexpr const char* kPhaseOnGround = "gate_out";
// How long before its off-block time a flight is offered: shorter and a quiet hour offers nothing, longer and the list is full of
// flights that are not ready for an hour.
inline constexpr double kOfferWindowS = 2700.0;
inline constexpr double kInitialDeparturePriorityS = 120.0;

// ---- which flight ------------------------------------------------------------------------------

// The flight that is flown or comes next; null when there is none.
[[nodiscard]] FlightPtr FlightOf(const ScenarioEngine& engine, const Aircraft& aircraft);

struct OfferQuestion {
  std::optional<std::string> asset_id;
  std::optional<std::string> vertiport;
  std::optional<std::int64_t> seats;  // before the day is made there are cabin sizes and no aircraft; 0 fits no aircraft
  double within_s{kOfferWindowS};
};
struct Offer {
  AircraftPtr aircraft;
  FlightPtr flight;
  double off_block_s{};
  double due_in_s{};  // below zero: late, and still offered
  bool ready{};

  [[nodiscard]] Json ToRecord() const;
};
// The flights whose aircraft still stands at its gate, by their off-block time.
[[nodiscard]] std::vector<Offer> Candidates(const ScenarioEngine& engine, const OfferQuestion& question,
                                            std::optional<double> now_s = std::nullopt);
// The airframes among them, those with most flights first: asset_id, label, seats, flights, vertiports.
[[nodiscard]] Json Models(const ScenarioEngine& engine, const OfferQuestion& question, std::optional<double> now_s = std::nullopt);
// What this airframe flies after the flight that was reported at the gate; null before that and at the end of the day.
[[nodiscard]] Json NextFlight(const ScenarioEngine& engine, const Aircraft& aircraft, std::optional<double> now_s = std::nullopt);

// ---- taking it over ----------------------------------------------------------------------------

// These two throw std::invalid_argument with the text for the user when it is not possible, and answer as AssignmentOf.
Json HandOver(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s = std::nullopt);
// The next flight of the same aircraft with the same pilot. `battery_pct` is what the cockpit measures; nothing is no answer.
Json ContinueFlight(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> battery_pct,
                    std::optional<double> now_s = std::nullopt);
// What the person did to it stays. False when nobody flew it.
bool Release(ScenarioEngine& engine, const std::string& aircraft_id);
// The aircraft, the flight and where it goes; null when nobody flies it by hand.
[[nodiscard]] Json AssignmentOf(const ScenarioEngine& engine, const std::string& aircraft_id);

// Looks for the pads of the first flight while its two minutes last, once a second, and gives them back after that.
void PrepareInitialDeparture(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s);
// Who may start before the parked aircraft that wants to leave this port, or to land on that pad. A request that was made in the
// two minutes counts until it is answered or taken back. `fleet` names those to look at; nothing: all.
[[nodiscard]] std::optional<std::string> InitialDepartureOwner(const ScenarioEngine& engine, const std::string& origin,
                                                               double now_s, const std::optional<std::string>& destination = {},
                                                               const std::optional<std::string>& arrival_fato = {},
                                                               const std::vector<AircraftPtr>* fleet = nullptr);

// ---- where it is -------------------------------------------------------------------------------

// What the cockpit measures. Only the names with a value are copied.
struct MeasuredChannels {
  std::optional<double> pitch_deg;
  std::optional<double> roll_deg;
  std::optional<double> tilt_deg;
  std::optional<double> rotor_radps;
  std::optional<std::array<double, 4>> control_surface_deg;
  std::optional<std::array<double, 3>> velocity_ned_mps;
  bool sent_velocity{};  // a velocity was sent, though maybe none that can be used
};
struct ManualPose {
  Geodetic place;  // by the drawn decks when there are contact heights
  std::optional<double> heading_deg;
  std::optional<double> step_s;  // the time it took to get here
  std::optional<bool> airborne;
  std::optional<double> speed_mps;
  MeasuredChannels measured;
  std::optional<ContactHeights> contact_heights;
};
// From now on everybody sees it there. False when nobody flies it by hand or the place is no place.
bool Place(ScenarioEngine& engine, const std::string& aircraft_id, const ManualPose& pose);

// ---- asking the service ------------------------------------------------------------------------

// The permission to taxi out. Asked again, it keeps its place in the queue.
Answer RequestDeparture(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s = std::nullopt);
// Looks again at a request that waits, once a second.
void AdvanceRequest(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s);
// A landing number. `eta_s` is the pilot's own estimate.
Answer RequestArrival(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> eta_s = std::nullopt,
                      std::optional<double> now_s = std::nullopt);
// The pilot cannot go on: a number and a bay, or that there is room. On the ground it takes back the request to leave.
Answer RequestHold(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s = std::nullopt);

struct RequestDetail {
  std::string message_id;  // empty: it gets a number of its own
  bool message_id_is_name{true};  // a list or an object was sent as the name
  Json sequence;           // as it was sent: only a whole number above the last one counts
  Json eta_s;              // as it was sent: "600" counts too
  std::optional<std::string> reference_message_id;
  std::string reason;
};
// One message of the pilot. The same message sent twice is answered once. Throws std::invalid_argument for one that cannot be.
Answer Request(ScenarioEngine& engine, const std::string& aircraft_id, std::string_view kind, const RequestDetail& detail);

// ---- what it is told ---------------------------------------------------------------------------

// Everything the service says to this pilot at present; null when nobody flies it by hand. Not only a question: a missing gate or
// bay is assigned here.
[[nodiscard]] Json Advisory(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s = std::nullopt);
// Writes down what the pilot does without a permission, and answers what it found.
std::vector<std::shared_ptr<ManualViolation>> Check(ScenarioEngine& engine, const std::string& aircraft_id,
                                                    std::optional<double> now_s = std::nullopt);

}  // namespace aerodt::engine::simulation::manual_takeover
