#include "aerodt/solutions/satellite/verification/run_events.hpp"

#include <utility>

namespace aerodt::solutions::satellite::verification {
namespace {

using foundation::records::Json;
using seats::WordOf;

// What each event tells besides its number, time and type, in the order the record has it.

void Tell(Json::Record& record, const PowerLow& event) {
  record.Append("satellite", event.satellite);
  record.Append("battery_pct", event.battery_pct);
}

void Tell(Json::Record& record, const FaultInjected& event) {
  record.Append("fault", event.fault);
  record.Append("kind", WordOf(event.kind));
  record.Append("target", event.target);
  record.Append("duration_s", event.duration_s);
}

void Tell(Json::Record& record, const FaultCleared& event) {
  record.Append("fault", event.fault);
  record.Append("kind", WordOf(event.kind));
  record.Append("target", event.target);
}

void Tell(Json::Record& record, const NodeRestart& event) {
  record.Append("satellite", event.satellite);
  record.Append("recovered", event.recovered);
}

void Tell(Json::Record& record, const DataCaptured& event) {
  record.Append("satellite", event.satellite);
  record.Append("data", event.data);
  record.Append("target", event.target);
}

void Tell(Json::Record& record, const DataSeeded& event) {
  Json holders = Json::Array();
  for (const std::string& holder : event.holders) holders.Append(holder);
  record.Append("data", event.data);
  record.Append("holders", std::move(holders));
  record.Append("size_mb", event.size_mb);
  record.Append("priority", WordOf(event.priority));
  record.Append("delivered", event.delivered);
}

void Tell(Json::Record& record, const DataAnalysed& event) {
  record.Append("satellite", event.satellite);
  record.Append("data", event.data);
  record.Append("keep", event.keep);
  record.Append("source", WordOf(event.source));
}

void Tell(Json::Record& record, const DataAlert& event) {
  record.Append("satellite", event.satellite);
  record.Append("data", event.data);
  record.Append("source", event.source);
  record.Append("priority", WordOf(event.priority));
}

void Tell(Json::Record& record, const DataLost& event) {
  record.Append("satellite", event.satellite);
  record.Append("data", event.data);
}

void Tell(Json::Record& record, const StorageOverflow& event) {
  record.Append("satellite", event.satellite);
  record.Append("data", event.data);
  record.Append("reason", event.reason);
}

void TellTransfer(Json::Record& record, const std::string& data, const std::string& source, const std::string& target) {
  record.Append("data", data);
  record.Append("source", source);
  record.Append("target", target);
}

void Tell(Json::Record& record, const TransferAborted& event) {
  TellTransfer(record, event.data, event.source, event.target);
  record.Append("reason", "link");
}

void Tell(Json::Record& record, const DataReplicated& event) { TellTransfer(record, event.data, event.source, event.target); }

void Tell(Json::Record& record, const DataForwarded& event) { TellTransfer(record, event.data, event.source, event.target); }

void Tell(Json::Record& record, const DataDelivered& event) {
  record.Append("data", event.data);
  record.Append("station", event.station);
  record.Append("satellite", event.satellite);
  record.Append("latency_s", event.latency_s);
  record.Append("hash_match", event.hash_match);
}

void Tell(Json::Record& record, const DataDuplicate& event) {
  record.Append("data", event.data);
  record.Append("station", event.station);
  record.Append("satellite", event.satellite);
}

void Tell(Json::Record& record, const CommandRejected& event) {
  record.Append("satellite", event.satellite);
  record.Append("source", WordOf(event.source));
  record.Append("reason", WordOf(event.reason));
  record.Append("command", event.command);
}

}  // namespace

std::string_view Event::Type() const {
  return std::visit([](const auto& told) { return told.kType; }, detail);
}

Json Event::ToRecord() const {
  Json::Record record{{"seq", number}, {"time_s", time_s}, {"type", Type()}};
  std::visit([&](const auto& told) { Tell(record, told); }, detail);
  return Json(std::move(record));
}

}  // namespace aerodt::solutions::satellite::verification
