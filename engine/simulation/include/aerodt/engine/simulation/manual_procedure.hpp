#pragma once

// What a pilot who flies by hand asks, reports and is told: permissions, reports and the texts of the cockpit, over the PSU and
// the observations of the day.
//
// Nothing here moves an aircraft. A reservation is no permission to take off or to land, and a report cannot make up a movement
// that was not observed. Every function works on an aircraft that has a HandLeg.

#include <optional>
#include <string>
#include <utility>

#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/engine/simulation/hand_leg.hpp"
#include "aerodt/engine/simulation/psu_permits.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation::manual_procedure {

using contracts::PilotMessageKind;
// "state" and "reason" and what belongs to them, in the order in which the page and the log get it.
using Answer = Json::Record;
[[nodiscard]] inline Answer Said(const char* state, std::string reason) {
  return {{"state", state}, {"reason", std::move(reason)}};
}

// ---- where it stands ---------------------------------------------------------------------------

// Over the ground, in metres.
[[nodiscard]] double Distance(const Aircraft& aircraft, const Geodetic& point);
// The pad of the flight at the height of the deck; nothing when the vertiport has no such pad.
[[nodiscard]] std::optional<Geodetic> PadPoint(ScenarioEngine& engine, const models::FlightRow& flight, PadOperation operation);
// Within 7 m of the middle. Heights are not compared: the cockpit knows the drawn deck, the day the calculated one, and whether
// the wheels are on the ground is known from the phase.
[[nodiscard]] bool IsAtPad(ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight,
                           PadOperation operation);
// What is missing for the request to take off, and for the report at the gate; empty when nothing is.
[[nodiscard]] std::string DepartureStopReason(ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight);
[[nodiscard]] std::string ArrivalGateStopReason(ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight,
                                                const Permit& clearance);
// Whether the last pose came less than 3 seconds ago, by the clock on the wall.
[[nodiscard]] bool IsFresh(const Aircraft& aircraft);
// Not before the plan, the turnaround and the place in the arrival stream allow it.
[[nodiscard]] double EarliestDeparture(const ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight);

// ---- asking and answering ----------------------------------------------------------------------

// Whether the pilot should ask for a landing number by now; the first time is written into the log. The PSU is not asked.
contracts::ArrivalRequestDecision ArrivalRequestReadiness(
    ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, double now_s,
    const std::optional<contracts::ArrivalRequestDecision>& known = std::nullopt);
// Keeps the answer and writes it into the log, unless `record` says that nothing has changed. What comes back has the message
// of the PSU in it when the pilot sent one.
Answer Respond(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, PilotMessageKind kind, Answer answer,
               double now_s, bool record = true, PilotMessagePtr message = {});
// The message of the pilot and the answer to it, once per click.
Answer Exchange(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, PilotMessageKind kind,
                Answer answer, double now_s, const PilotMessagePtr& message);
// A new pose has come: lift-off, touchdown and the pads and paths it has left are taken from it.
void Observe(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, bool was_airborne, double now_s);

// Why an arrival has to wait. No reason: it does not.
struct ArrivalWait {
  std::string reason;
  bool keeps_coming{};  // it may go on along its cleared path, only the last part of it is not due yet

  [[nodiscard]] explicit operator bool() const { return !reason.empty(); }
};
// For the request and for the display alike: for the approach, or with `final` for the landing.
[[nodiscard]] ArrivalWait WaitOfArrival(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, double now_s,
                                        bool final = false);
// Take-off, approach, landing and the three reports.
Answer Act(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, PilotMessageKind kind, double now_s);

// ---- what the cockpit shows --------------------------------------------------------------------

// The way over the deck that was assigned and who stands there. No permission.
[[nodiscard]] Json GroundChart(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight);
// The card with the next step. Asking for it takes back a permission whose reason is gone.
[[nodiscard]] Json Guidance(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, double now_s);

}  // namespace aerodt::engine::simulation::manual_procedure
