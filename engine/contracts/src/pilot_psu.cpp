#include "aerodt/engine/contracts/pilot_psu.hpp"

#include <cmath>
#include <cstddef>
#include <random>
#include <stdexcept>

namespace aerodt::engine::contracts {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;

constexpr const char* kRequest = "Pilot -> PSU request";
constexpr const char* kReport = "Pilot -> PSU report";
constexpr const char* kAnswer = "PSU -> Pilot message";

[[nodiscard]] std::invalid_argument Unsupported(std::string_view what, std::string_view name) {
  return std::invalid_argument("unsupported " + std::string(what) + ": " + std::string(name));
}

template <typename Value, std::size_t kCount>
[[nodiscard]] Value ValueOf(std::string_view name, const Value (&values)[kCount], std::string_view what) {
  for (const Value value : values) {
    if (NameOf(value) == name) return value;
  }
  throw Unsupported(what, name);
}

// Who writes to whom, and in which version.
template <typename Message>
void ValidateEnvelope(const Message& message, const char* what) {
  if (message.schema_version != kPilotPsuSchemaVersion) {
    throw std::invalid_argument(std::string("unsupported ") + what + " schema");
  }
  if (message.message_id.empty() || message.flight_id.empty() || message.aircraft_id.empty() || message.pilot_id.empty() ||
      message.psu_id.empty()) {
    throw std::invalid_argument("message, flight, aircraft, pilot and PSU identifiers are required");
  }
}

void RequireFinite(double time_s, const char* name) {
  if (!std::isfinite(time_s)) throw std::invalid_argument(std::string(name) + " must be finite");
}

void RequireSequence(std::int64_t sequence) {
  if (sequence <= 0) throw std::invalid_argument("sequence must be a positive integer");
}

// The members both messages of a pilot begin with.
template <typename Message>
[[nodiscard]] Json::Record PilotRecord(const Message& message, const char* message_type) {
  return {{"schema_version", message.schema_version},
          {"message_type", message_type},
          {"direction", "pilot_to_psu"},
          {"message_id", message.message_id},
          {"flight_id", message.flight_id},
          {"aircraft_id", message.aircraft_id},
          {"pilot_id", message.pilot_id},
          {"psu_id", message.psu_id},
          {"kind", NameOf(message.kind)},
          {"issued_at_s", message.issued_at_s},
          {"sequence", message.sequence}};
}

}  // namespace

std::string_view NameOf(PilotMessageKind kind) {
  switch (kind) {
    case PilotMessageKind::kDeparture: return "departure";
    case PilotMessageKind::kTakeoff: return "takeoff";
    case PilotMessageKind::kArrival: return "arrival";
    case PilotMessageKind::kHold: return "hold";
    case PilotMessageKind::kApproach: return "approach";
    case PilotMessageKind::kLanding: return "landing";
    case PilotMessageKind::kReportAirborne: return "report_airborne";
    case PilotMessageKind::kReportLanded: return "report_landed";
    case PilotMessageKind::kReportGate: return "report_gate";
    case PilotMessageKind::kAcknowledgement: return "acknowledgement";
    case PilotMessageKind::kUnable: return "unable";
  }
  return "";
}

std::string_view NameOf(PsuMessageKind kind) {
  switch (kind) {
    case PsuMessageKind::kDepartureResponse: return "departure_response";
    case PsuMessageKind::kTakeoffClearance: return "takeoff_clearance";
    case PsuMessageKind::kArrivalSequence: return "arrival_sequence";
    case PsuMessageKind::kHoldDirective: return "hold_directive";
    case PsuMessageKind::kResumeDirective: return "resume_directive";
    case PsuMessageKind::kApproachClearance: return "approach_clearance";
    case PsuMessageKind::kLandingClearance: return "landing_clearance";
    case PsuMessageKind::kReportAcknowledgement: return "report_acknowledgement";
    case PsuMessageKind::kRequestRefused: return "request_refused";
    case PsuMessageKind::kClearanceAmendment: return "clearance_amendment";
    case PsuMessageKind::kClearanceCancellation: return "clearance_cancellation";
    case PsuMessageKind::kTrafficInformation: return "traffic_information";
  }
  return "";
}

std::string_view NameOf(PsuOutcome outcome) {
  switch (outcome) {
    case PsuOutcome::kGranted: return "granted";
    case PsuOutcome::kHolding: return "holding";
    case PsuOutcome::kHold: return "hold";
    case PsuOutcome::kRefused: return "refused";
    case PsuOutcome::kAccepted: return "accepted";
    case PsuOutcome::kInformation: return "information";
  }
  return "";
}

PilotMessageKind PilotRequestKindOf(std::string_view name) { return ValueOf(name, kPilotRequestKinds, kRequest); }
PilotMessageKind PilotReportKindOf(std::string_view name) { return ValueOf(name, kPilotReportKinds, kReport); }
PsuMessageKind PsuMessageKindOf(std::string_view name) { return ValueOf(name, kPsuMessageKinds, kAnswer); }
PsuOutcome PsuOutcomeOf(std::string_view name) { return ValueOf(name, kPsuOutcomes, "PSU outcome"); }

void PilotPsuRequest::Validate() const {
  ValidateEnvelope(*this, kRequest);
  if (IsReport(kind)) throw Unsupported(kRequest, NameOf(kind));
  RequireFinite(issued_at_s, "issued_at_s");
  RequireSequence(sequence);
  if (eta_s) RequireFinite(*eta_s, "eta_s");
}

void PilotPsuReport::Validate() const {
  ValidateEnvelope(*this, kReport);
  if (!IsReport(kind)) throw Unsupported(kReport, NameOf(kind));
  RequireFinite(issued_at_s, "issued_at_s");
  RequireSequence(sequence);
}

void PsuPilotMessage::Validate() const {
  ValidateEnvelope(*this, kAnswer);
  if (request_message_id.empty()) throw std::invalid_argument("request_message_id is required");
  RequireFinite(issued_at_s, "issued_at_s");
  RequireFinite(expires_at_s, "expires_at_s");
  if (expires_at_s < issued_at_s) throw std::invalid_argument("expires_at_s cannot precede issued_at_s");
  RequireSequence(sequence);
}

Json PilotPsuRequest::ToRecord() const {
  Json::Record record = PilotRecord(*this, "pilot_psu_request");
  record.Append("eta_s", OrNull(eta_s));
  return record;
}

Json PilotPsuReport::ToRecord() const {
  Json::Record record = PilotRecord(*this, "pilot_psu_report");
  record.Append("reference_message_id", OrNull(reference_message_id));
  record.Append("reason", reason);
  return record;
}

Json PsuPilotMessage::ToRecord() const {
  return Json::Object({{"schema_version", schema_version},
                       {"message_type", "psu_pilot_message"},
                       {"direction", "psu_to_pilot"},
                       {"message_id", message_id},
                       {"request_message_id", request_message_id},
                       {"flight_id", flight_id},
                       {"aircraft_id", aircraft_id},
                       {"psu_id", psu_id},
                       {"pilot_id", pilot_id},
                       {"kind", NameOf(kind)},
                       {"outcome", NameOf(outcome)},
                       {"reason", reason},
                       {"issued_at_s", issued_at_s},
                       {"expires_at_s", expires_at_s},
                       {"sequence", sequence},
                       {"vertiport_id", OrNull(vertiport_id)},
                       {"fato_id", OrNull(fato_id)},
                       {"stand_id", OrNull(stand_id)}});
}

PsuMessageKind AnswerKind(PilotMessageKind asked, PsuOutcome outcome) {
  if (IsReport(asked)) {
    return outcome == PsuOutcome::kAccepted ? PsuMessageKind::kReportAcknowledgement : PsuMessageKind::kRequestRefused;
  }
  if (outcome == PsuOutcome::kRefused) return PsuMessageKind::kRequestRefused;
  if (outcome == PsuOutcome::kHold || outcome == PsuOutcome::kHolding) return PsuMessageKind::kHoldDirective;
  switch (asked) {
    case PilotMessageKind::kDeparture: return PsuMessageKind::kDepartureResponse;
    case PilotMessageKind::kTakeoff: return PsuMessageKind::kTakeoffClearance;
    case PilotMessageKind::kArrival: return PsuMessageKind::kArrivalSequence;
    case PilotMessageKind::kHold: return PsuMessageKind::kResumeDirective;
    case PilotMessageKind::kApproach: return PsuMessageKind::kApproachClearance;
    default: return PsuMessageKind::kLandingClearance;
  }
}

std::string NewMessageId(std::string_view prefix) {
  constexpr std::string_view kDigits = "0123456789abcdef";
  std::random_device source;
  std::string id(prefix);
  id += '-';
  for (std::size_t word = 0; word < 4; ++word) {
    std::uint32_t bits = source();
    if (word == 1) bits = (bits & 0xffff0fffU) | 0x4000U;       // version 4: random
    if (word == 2) bits = (bits & 0x3fffffffU) | 0x80000000U;  // the variant of RFC 4122
    for (int shift = 28; shift >= 0; shift -= 4) id += kDigits[(bits >> shift) & 0xfU];
  }
  return id;
}

}  // namespace aerodt::engine::contracts
