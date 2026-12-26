#pragma once

// What happens in an SDC verification run, as its record keeps it.
//
// Every event has a number, a time and a type; what else it tells depends on the type. The
// record of a run is shown, saved and hashed (missions.hpp), so the words and keys are fixed.

#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::satellite::verification {

namespace seats = engine::contracts::sdc;

// Where an injected fault sits.
enum class FaultKind { kNode, kLink, kStation };

// Why a command was not carried out. The first two are defects of the command itself.
enum class Refusal {
  kUnknownCommand,
  kMissingField,
  kNotHeld,
  kAlreadyAnalysed,
  kInvalidVerdict,
  kBusy,
  kAlreadyMoving,
  kAnalysing,
  kInvalidTarget,
  kAlreadyThere,
  kNoLink,
  kAlreadyUnderWay,
};

}  // namespace aerodt::solutions::satellite::verification

template <>
struct aerodt::engine::contracts::sdc::Spelling<aerodt::solutions::satellite::verification::FaultKind> {
  static constexpr std::array<std::string_view, 3> kWords{"node", "link", "station"};
};
template <>
struct aerodt::engine::contracts::sdc::Spelling<aerodt::solutions::satellite::verification::Refusal> {
  static constexpr std::array<std::string_view, 12> kWords{
      "unknown_command", "missing_field", "not_held",       "already_analysed", "invalid_verdict", "busy",
      "already_moving",  "analysing",     "invalid_target", "already_there",    "no_link",         "already_under_way"};
};

namespace aerodt::solutions::satellite::verification {

// ---- satellites and faults

struct PowerLow {
  static constexpr std::string_view kType = "power.low";
  std::string satellite;
  double battery_pct{};
};
struct FaultInjected {
  static constexpr std::string_view kType = "fault.injected";
  std::string fault;
  FaultKind kind{FaultKind::kNode};
  std::string target;
  double duration_s{};
};
struct FaultCleared {
  static constexpr std::string_view kType = "fault.cleared";
  std::string fault;
  FaultKind kind{FaultKind::kNode};
  std::string target;
};
struct NodeRestart {
  static constexpr std::string_view kType = "node.restart";
  std::string satellite;
  bool recovered{};
};

// ---- data

struct DataCaptured {
  static constexpr std::string_view kType = "data.captured";
  std::string satellite;
  std::string data;
  std::string target;
};
struct DataSeeded {
  static constexpr std::string_view kType = "data.seeded";
  std::string data;
  std::vector<std::string> holders;
  double size_mb{};
  seats::Priority priority{seats::Priority::kNormal};
  bool delivered{};
};
struct DataAnalysed {
  static constexpr std::string_view kType = "data.analysed";
  std::string satellite;
  std::string data;
  bool keep{};
  seats::Source source{seats::Source::kSimulation};
};
struct DataAlert {
  static constexpr std::string_view kType = "data.alert";
  std::string satellite;
  std::string data;
  std::string source;  // the scene that shows the event
  seats::Priority priority{seats::Priority::kNormal};
};
struct DataLost {
  static constexpr std::string_view kType = "data.lost";
  std::string satellite;
  std::string data;
};
struct StorageOverflow {
  static constexpr std::string_view kType = "storage.overflow";
  std::string satellite;
  std::string data;
  std::string_view reason;  // capture, alert or transfer
};

// ---- transfers

struct TransferAborted {
  static constexpr std::string_view kType = "transfer.aborted";
  std::string data;
  std::string source;
  std::string target;
};
// A copy reached another satellite, or a datum was handed on to it.
struct DataReplicated {
  static constexpr std::string_view kType = "data.replicated";
  std::string data;
  std::string source;
  std::string target;
};
struct DataForwarded {
  static constexpr std::string_view kType = "data.forwarded";
  std::string data;
  std::string source;
  std::string target;
};
struct DataDelivered {
  static constexpr std::string_view kType = "data.delivered";
  std::string data;
  std::string station;
  std::string satellite;
  double latency_s{};
  bool hash_match{};
};
// It had reached the ground before.
struct DataDuplicate {
  static constexpr std::string_view kType = "data.duplicate";
  std::string data;
  std::string station;
  std::string satellite;
};

struct CommandRejected {
  static constexpr std::string_view kType = "command.rejected";
  std::string satellite;
  seats::Source source{seats::Source::kSimulation};
  Refusal reason{Refusal::kUnknownCommand};
  foundation::records::Json command;  // the name it was given, whatever that was
};

using EventDetail = std::variant<PowerLow, FaultInjected, FaultCleared, NodeRestart, DataCaptured, DataSeeded, DataAnalysed,
                                 DataAlert, DataLost, StorageOverflow, TransferAborted, DataReplicated, DataForwarded,
                                 DataDelivered, DataDuplicate, CommandRejected>;

struct Event {
  std::int64_t number{};  // "seq" in the record, from 1
  double time_s{};
  EventDetail detail;

  [[nodiscard]] std::string_view Type() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

}  // namespace aerodt::solutions::satellite::verification
