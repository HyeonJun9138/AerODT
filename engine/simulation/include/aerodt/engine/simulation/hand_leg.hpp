#pragma once

// The leg of one aircraft that somebody flies by hand: since when, what was asked, cleared and reported. manual_takeover makes
// a new one at every hand-over, manual_procedure and manual_takeover write into it.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "aerodt/engine/contracts/pilot_psu.hpp"
#include "aerodt/engine/simulation/scenario_state.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"

namespace aerodt::engine::simulation {

// What does not come from the day: how long a pose is known, and the number of a message. Comparisons put their own here.
struct HandFlyingSources {
  std::function<double()> steady_clock;  // seconds that only go up
  std::function<std::string(std::string_view prefix)> new_message_id;

  // The clock of the computer and random numbers. Never null.
  [[nodiscard]] static const std::shared_ptr<const HandFlyingSources>& OfProgram();
};

// What the pilot did without a permission. One of a kind for each flight.
struct ManualViolation {
  std::optional<std::string> kind;
  std::optional<std::string> reason;
  std::optional<double> time_s;  // the last time it was seen
  std::optional<std::string> flight_id;

  [[nodiscard]] Json ToRecord() const;
};

// One line of the conversation as the cockpit shows it.
struct Communication {
  std::optional<double> time_s;
  std::optional<std::string> kind;
  std::optional<std::string> state;
  std::optional<std::string> reason;
  std::optional<std::string> flight_id;

  [[nodiscard]] Json ToRecord() const;
};

using PilotMessage = std::variant<contracts::PilotPsuRequest, contracts::PilotPsuReport>;
using PilotMessagePtr = std::shared_ptr<const PilotMessage>;

// A message that was answered: sent again under the same number it gets the same answer.
struct AnsweredMessage {
  Json::List inputs;  // kind, sequence, eta_s, reference_message_id, reason as they were sent
  Json::Record answer;
};

// Times are seconds of the day. A name that has no value has not happened, or was taken back.
struct HandLeg final : HandFlownLeg {
  std::optional<double> since_s;
  std::optional<std::string> flight_id;
  std::optional<bool> departed;
  foundation::records::PartPtr<std::vector<std::shared_ptr<ManualViolation>>> violations;

  // Where it stood parked when the leg began. Given back without a permission to leave it stands there again.
  std::optional<Geodetic> gate;
  std::optional<double> gate_heading_deg;

  // The first two minutes, in which its request to leave comes before those of parked aircraft.
  std::optional<double> initial_priority_from_s;
  std::optional<double> initial_priority_until_s;
  std::optional<double> initial_prepare_s;  // when the pads are looked for again

  bool departure_pending{};  // asked, and not answered with a permission yet
  std::optional<double> departure_requested_s;
  std::optional<double> departure_check_s;  // when it is looked at again

  std::optional<double> pose_received;  // by the steady clock
  std::optional<double> observed_takeoff_s;
  std::optional<double> observed_landing_s;
  std::optional<double> takeoff_cleared_s;
  std::optional<double> approach_cleared_s;
  std::optional<double> landing_cleared_s;
  bool arrival_request_ready{};
  bool completed{};
  foundation::records::PartPtr<foundation::records::OrderedMap<std::string, double>> reports;  // by kind; null before the first request

  foundation::records::PartPtr<std::vector<std::shared_ptr<Communication>>> communications;  // the last 30
  std::shared_ptr<const Json> last_answer;
  std::shared_ptr<const Json> last_psu_message;
  std::optional<std::int64_t> psu_message_sequence;
  std::optional<std::int64_t> pilot_message_sequence;
  // The last request of every kind; null before the first one.
  foundation::records::PartPtr<foundation::records::OrderedMap<std::string, PilotMessagePtr>> active_psu_requests;
  foundation::records::PartPtr<foundation::records::OrderedMap<std::string, AnsweredMessage>> answered;  // by number, the last 64

  std::optional<RouteProgress> pilot_route_progress;
  Json::Record others;  // names that nobody here reads

  std::shared_ptr<const HandFlyingSources> sources = HandFlyingSources::OfProgram();  // never null

  [[nodiscard]] bool Departed() const override { return departed.value_or(false); }
  [[nodiscard]] std::optional<RouteProgress> Progress() const override { return pilot_route_progress; }
  void SetProgress(const RouteProgress& progress) override { pilot_route_progress = progress; }

  [[nodiscard]] bool HasReported(contracts::PilotMessageKind kind) const {
    return reports && reports->Contains(std::string(contracts::NameOf(kind)));
  }
};

using LegPtr = foundation::records::PartPtr<HandLeg>;  // null: nobody flies it by hand
[[nodiscard]] inline LegPtr LegOf(const Aircraft& aircraft) {
  return std::static_pointer_cast<HandLeg>(aircraft.external);
}

}  // namespace aerodt::engine::simulation
