#pragma once

// Direction-specific operational messages between a pilot and a PSU.
//
// Requests and reports travel from the pilot to the PSU; responses, clearances and directives travel from the PSU to the pilot.
// These messages authorize or describe an operation; none of them is a vehicle control command.

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

inline constexpr std::int64_t kPilotPsuSchemaVersion = 1;

// What a pilot sends: requests first, then reports.
enum class PilotMessageKind {
  kDeparture,
  kTakeoff,
  kArrival,
  kHold,
  kApproach,
  kLanding,
  kReportAirborne,
  kReportLanded,
  kReportGate,
  kAcknowledgement,
  kUnable,
};
inline constexpr PilotMessageKind kPilotRequestKinds[] = {PilotMessageKind::kDeparture, PilotMessageKind::kTakeoff,
                                                          PilotMessageKind::kArrival,   PilotMessageKind::kHold,
                                                          PilotMessageKind::kApproach,  PilotMessageKind::kLanding};
inline constexpr PilotMessageKind kPilotReportKinds[] = {PilotMessageKind::kReportAirborne, PilotMessageKind::kReportLanded,
                                                         PilotMessageKind::kReportGate, PilotMessageKind::kAcknowledgement,
                                                         PilotMessageKind::kUnable};
[[nodiscard]] constexpr bool IsReport(PilotMessageKind kind) { return kind >= PilotMessageKind::kReportAirborne; }

enum class PsuMessageKind {
  kDepartureResponse,
  kTakeoffClearance,
  kArrivalSequence,
  kHoldDirective,
  kResumeDirective,
  kApproachClearance,
  kLandingClearance,
  kReportAcknowledgement,
  kRequestRefused,
  kClearanceAmendment,
  kClearanceCancellation,
  kTrafficInformation,
};
inline constexpr PsuMessageKind kPsuMessageKinds[] = {
    PsuMessageKind::kDepartureResponse,  PsuMessageKind::kTakeoffClearance,     PsuMessageKind::kArrivalSequence,
    PsuMessageKind::kHoldDirective,      PsuMessageKind::kResumeDirective,      PsuMessageKind::kApproachClearance,
    PsuMessageKind::kLandingClearance,   PsuMessageKind::kReportAcknowledgement, PsuMessageKind::kRequestRefused,
    PsuMessageKind::kClearanceAmendment, PsuMessageKind::kClearanceCancellation, PsuMessageKind::kTrafficInformation};

enum class PsuOutcome { kGranted, kHolding, kHold, kRefused, kAccepted, kInformation };
inline constexpr PsuOutcome kPsuOutcomes[] = {PsuOutcome::kGranted, PsuOutcome::kHolding,  PsuOutcome::kHold,
                                              PsuOutcome::kRefused, PsuOutcome::kAccepted, PsuOutcome::kInformation};

[[nodiscard]] std::string_view NameOf(PilotMessageKind kind);  // "report_landed"
[[nodiscard]] std::string_view NameOf(PsuMessageKind kind);    // "hold_directive"
[[nodiscard]] std::string_view NameOf(PsuOutcome outcome);     // "granted"
// Throw std::invalid_argument for a name that such a message may not have.
[[nodiscard]] PilotMessageKind PilotRequestKindOf(std::string_view name);
[[nodiscard]] PilotMessageKind PilotReportKindOf(std::string_view name);
[[nodiscard]] PsuMessageKind PsuMessageKindOf(std::string_view name);
[[nodiscard]] PsuOutcome PsuOutcomeOf(std::string_view name);

// `Validate` of the three messages throws std::invalid_argument when nobody may send one like this, for the first of its
// members that is wrong: version, identifiers, kind and outcome, times, sequence.

// From the pilot to the PSU. Sending it never grants authority by itself.
struct PilotPsuRequest {
  std::string message_id;
  std::string flight_id;
  std::string aircraft_id;
  std::string pilot_id;
  std::string psu_id;
  PilotMessageKind kind{PilotMessageKind::kDeparture};
  double issued_at_s{};
  std::int64_t sequence{1};  // counts up from 1 with every message of the pilot
  std::optional<double> eta_s;
  std::int64_t schema_version{kPilotPsuSchemaVersion};

  void Validate() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// From the pilot to the PSU: an observed fact, an acknowledgement or an inability.
struct PilotPsuReport {
  std::string message_id;
  std::string flight_id;
  std::string aircraft_id;
  std::string pilot_id;
  std::string psu_id;
  PilotMessageKind kind{PilotMessageKind::kReportAirborne};
  double issued_at_s{};
  std::int64_t sequence{1};
  std::optional<std::string> reference_message_id;  // the message of the PSU it answers
  std::string reason;
  std::int64_t schema_version{kPilotPsuSchemaVersion};

  void Validate() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// From the PSU to the pilot: a response, clearance, directive or information.
struct PsuPilotMessage {
  std::string message_id;
  std::string request_message_id;
  std::string flight_id;
  std::string aircraft_id;
  std::string psu_id;
  std::string pilot_id;
  PsuMessageKind kind{PsuMessageKind::kDepartureResponse};
  PsuOutcome outcome{PsuOutcome::kGranted};
  std::string reason;
  double issued_at_s{};
  double expires_at_s{};
  std::int64_t sequence{1};  // counts up from 1 with every message to this pilot
  std::optional<std::string> vertiport_id;
  std::optional<std::string> fato_id;
  std::optional<std::string> stand_id;
  std::int64_t schema_version{kPilotPsuSchemaVersion};

  void Validate() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Which message of the PSU answers a request or a report with this outcome.
[[nodiscard]] PsuMessageKind AnswerKind(PilotMessageKind asked, PsuOutcome outcome);

// A new one every time: "pilot-" and 32 hexadecimal digits (a random UUID).
[[nodiscard]] std::string NewMessageId(std::string_view prefix);

}  // namespace aerodt::engine::contracts
