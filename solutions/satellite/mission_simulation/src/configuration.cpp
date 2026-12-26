#include "aerodt/solutions/satellite/mission_simulation/configuration.hpp"

#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::satellite::mission_simulation {
namespace {

using engine::contracts::sdc::Meaning;
using engine::contracts::sdc::Source;
using foundation::records::Json;
using foundation::records::Number;
using foundation::records::RecordError;
using foundation::records::TextOrNothing;

[[nodiscard]] Number NumberAt(const Json& record, std::string_view key) {
  const Json& value = record.At(key);
  return value.IsInteger() ? Number(value.AsInteger()) : Number(value.AsReal());
}

// The seed as Python writes it into a text.
[[nodiscard]] std::string SeedText(const Json& seed) {
  switch (seed.kind()) {
    case Json::Kind::kText: return seed.AsText();
    case Json::Kind::kInteger: return std::to_string(seed.AsInteger());
    case Json::Kind::kReal: return foundation::numeric::ShortestText(seed.AsReal());
    case Json::Kind::kBool: return seed.AsBool() ? "True" : "False";
    case Json::Kind::kNull: return "None";
    case Json::Kind::kList:
    case Json::Kind::kRecord: break;
  }
  throw RecordError("scenario.seed: a number or a text is needed");
}

template <typename Item>
[[nodiscard]] std::vector<Item> ItemsAt(const Json& document, std::string_view key) {
  std::vector<Item> items;
  for (const Json& item : document.At(key).AsList()) items.push_back(Item::FromRecord(item));
  return items;
}

}  // namespace

Scenario Scenario::FromRecord(const Json& record, double epoch_unix_s) {
  Scenario scenario;
  scenario.id = record.At("id").AsText();
  scenario.epoch_unix_s = epoch_unix_s;
  scenario.duration_s = record.At("duration_s").AsReal();
  scenario.step_s = record.At("step_s").AsReal();
  scenario.seed = SeedText(record.At("seed"));
  return scenario;
}

Station Station::FromRecord(const Json& record) {
  return {record.At("id").AsText(), TextOrNothing(record, "name"), record.At("latitude_deg").AsReal(),
          record.At("longitude_deg").AsReal(), record.At("min_elevation_deg").AsReal()};
}

Target Target::FromRecord(const Json& record) {
  return {record.At("id").AsText(), TextOrNothing(record, "name"), record.At("latitude_deg").AsReal(),
          record.At("longitude_deg").AsReal(), record.At("radius_km").AsReal()};
}

PowerParameters PowerParameters::FromRecord(const Json& record) {
  return {NumberAt(record, "panel_w"),            record.At("base_load_w").AsReal(), record.At("compute_load_w").AsReal(),
          record.At("transmit_load_w").AsReal(), record.At("battery_wh").AsReal(),  record.At("initial_soc").AsReal()};
}

CommunicationParameters CommunicationParameters::FromRecord(const Json& record) {
  return {record.At("isl_max_range_km").AsReal(), NumberAt(record, "isl_capacity_mbps"),
          NumberAt(record, "ground_capacity_mbps"), NumberAt(record, "isl_loss"), record.At("ground_loss_at_mask").AsReal()};
}

ResourceParameters ResourceParameters::FromRecord(const Json& record) { return {NumberAt(record, "storage_mb")}; }

MissionParameters MissionParameters::FromRecord(const Json& record) {
  return {record.At("analysis_s_per_mb").AsReal(), record.At("transfer_timeout_s").AsReal()};
}

ObservationParameters ObservationParameters::FromRecord(const Json& record) {
  return {record.At("capture_interval_s").AsReal(), NumberAt(record, "scene_mb"), record.At("min_sun_elevation_deg").AsReal()};
}

Parameters Parameters::FromRecord(const Json& record) {
  return {PowerParameters::FromRecord(record.At("power")), CommunicationParameters::FromRecord(record.At("communication")),
          ResourceParameters::FromRecord(record.At("resource")), MissionParameters::FromRecord(record.At("mission")),
          ObservationParameters::FromRecord(record.At("observation"))};
}

ExecutionTarget ExecutionTarget::FromRecord(const Json& record) {
  const auto kind = Meaning<Source>(record.At("kind").AsText());
  if (!kind || *kind == Source::kSimulation) throw RecordError("bindings: em or sw runs outside the twin");
  return {*kind, record.At("host").AsText(), record.At("port").AsInteger()};
}

Requirement Requirement::FromRecord(const Json& record) {
  Requirement requirement;
  requirement.id = record.At("id").AsText();
  requirement.kpi = TextOrNothing(record, "kpi");
  const std::string& compare = record.At("compare").AsText();
  if (compare != ">=" && compare != "<=") throw RecordError("requirements: compare is >= or <=");
  requirement.compare = compare == ">=" ? Comparison::kAtLeast : Comparison::kAtMost;
  requirement.threshold = record.At("threshold").AsReal();
  requirement.document = record;
  return requirement;
}

Configuration Configuration::FromRecord(const Json& document, double epoch_unix_s) {
  Configuration configuration;
  configuration.scenario = Scenario::FromRecord(document.At("scenario"), epoch_unix_s);
  configuration.constellation = Shell::FromRecord(document.At("constellation"));
  configuration.stations = ItemsAt<Station>(document, "stations");
  configuration.targets = ItemsAt<Target>(document, "targets");
  for (const auto& [seat, model] : document.At("models").AsRecord().Members()) configuration.models.Set(seat, model.AsText());
  configuration.parameters = Parameters::FromRecord(document.At("parameters"));
  for (const auto& [satellite, target] : document.At("bindings").AsRecord().Members())
    configuration.bindings.Set(satellite, ExecutionTarget::FromRecord(target));
  configuration.requirements = ItemsAt<Requirement>(document, "requirements");
  return configuration;
}

}  // namespace aerodt::solutions::satellite::mission_simulation
