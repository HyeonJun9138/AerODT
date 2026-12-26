#include "aerodt/engine/contracts/sdc.hpp"

#include <utility>

namespace aerodt::engine::contracts::sdc {
namespace {

using foundation::records::RecordError;
using foundation::records::TextOrNothing;

[[nodiscard]] Json Written(const Number& number) { return number.IsWhole() ? Json(number.Whole()) : Json(number.Real()); }

[[nodiscard]] Json Written(const Vector& vector) { return Json::Array({vector[0], vector[1], vector[2]}); }

[[nodiscard]] Json Written(const std::optional<double>& value) { return value ? Json(*value) : Json(); }

[[nodiscard]] Json Written(const std::vector<std::string>& texts) {
  Json::List list;
  list.reserve(texts.size());
  for (const std::string& text : texts) list.emplace_back(text);
  return Json(std::move(list));
}

[[nodiscard]] Number NumberOf(const Json& value) {
  return value.IsInteger() ? Number(value.AsInteger()) : Number(value.AsReal());
}

[[nodiscard]] Vector VectorAt(const Json& record, std::string_view key) {
  const auto& values = record.At(key).AsList();
  if (values.size() != 3) throw RecordError(std::string(key) + ": three numbers are needed");
  return {values[0].AsReal(), values[1].AsReal(), values[2].AsReal()};
}

[[nodiscard]] std::vector<std::string> TextsOf(const Json& value) {
  std::vector<std::string> texts;
  for (const Json& text : value.AsList()) texts.push_back(text.AsText());
  return texts;
}

template <typename Enumeration>
[[nodiscard]] Enumeration WordAt(const Json& record, std::string_view key) {
  const std::string& word = record.At(key).AsText();
  if (const auto value = Meaning<Enumeration>(word)) return *value;
  throw RecordError(std::string(key) + ": '" + word + "' is not known");
}

template <typename Record, typename Reader>
[[nodiscard]] std::vector<Record> RecordsAt(const Json& record, std::string_view key, Reader&& read) {
  std::vector<Record> records;
  for (const Json& item : record.At(key).AsList()) records.push_back(read(item));
  return records;
}

// ---- the parts of a view

[[nodiscard]] Json Written(const SatelliteView::Satellite& satellite) {
  return Json::Object({{"id", satellite.id},
                       {"latitude_deg", satellite.latitude_deg},
                       {"longitude_deg", satellite.longitude_deg},
                       {"altitude_km", satellite.altitude_km},
                       {"position_ecef_m", Written(satellite.position_ecef_m)},
                       {"velocity_ecef_mps", Written(satellite.velocity_ecef_mps)},
                       {"sunlit", satellite.sunlit},
                       {"battery_soc", satellite.battery_soc}});
}

[[nodiscard]] SatelliteView::Satellite SatelliteOf(const Json& record) {
  return {record.At("id").AsText(),           record.At("latitude_deg").AsReal(),    record.At("longitude_deg").AsReal(),
          record.At("altitude_km").AsReal(),  VectorAt(record, "position_ecef_m"),   VectorAt(record, "velocity_ecef_mps"),
          record.At("sunlit").Truthy(),       record.At("battery_soc").AsReal()};
}

[[nodiscard]] Json Written(const SatelliteView::Link& link) {
  return Json::Object({{"to", link.to},
                       {"kind", WordOf(link.kind)},
                       {"available", link.available},
                       {"delay_ms", link.delay_ms},
                       {"loss", Written(link.loss)},
                       {"capacity_mbps", Written(link.capacity_mbps)},
                       {"range_km", link.range_km}});
}

[[nodiscard]] SatelliteView::Link LinkOf(const Json& record) {
  return {record.At("to").AsText(),         WordAt<LinkKind>(record, "kind"),     record.At("available").Truthy(),
          record.At("delay_ms").AsReal(),   NumberOf(record.At("loss")),          NumberOf(record.At("capacity_mbps")),
          record.At("range_km").AsReal()};
}

[[nodiscard]] Json Written(const SatelliteView::Neighbour& neighbour) {
  return Json::Object({{"id", neighbour.id},
                       {"alive", neighbour.alive},
                       {"compute_busy", neighbour.compute_busy},
                       {"backlog", neighbour.backlog},
                       {"storage_free_mb", Written(neighbour.storage_free_mb)},
                       {"ground_in_view", neighbour.ground_in_view},
                       {"next_ground_contact_s", Written(neighbour.next_ground_contact_s)}});
}

[[nodiscard]] SatelliteView::Neighbour NeighbourOf(const Json& record) {
  return {
      record.At("id").AsText(),
      record.At("alive").Truthy(),
      record.At("compute_busy").Truthy(),
      record.At("backlog").AsInteger(),
      NumberOf(record.At("storage_free_mb")),
      record.At("ground_in_view").Truthy(),
      record.At("next_ground_contact_s").IsNull() ? std::nullopt : std::optional(record.At("next_ground_contact_s").AsReal())};
}

[[nodiscard]] Json Written(const SatelliteView::Datum& datum) {
  Json record = Json::Object({{"id", datum.id},
                              {"size_mb", Written(datum.size_mb)},
                              {"created_s", datum.created_s},
                              {"target_id", datum.target_id},
                              {"state", WordOf(datum.state)},
                              {"priority", WordOf(datum.priority)},
                              {"replicas", Written(datum.replicas)},
                              {"moving", datum.moving},
                              {"copying", datum.copying},
                              {"delivered", datum.delivered}});
  if (datum.scene) record.Set("scene", datum.scene->ToRecord());
  return record;
}

[[nodiscard]] SatelliteView::Datum DatumOf(const Json& record) {
  SatelliteView::Datum datum;
  datum.id = record.At("id").AsText();
  datum.size_mb = NumberOf(record.At("size_mb"));
  datum.created_s = record.At("created_s").AsReal();
  datum.target_id = record.At("target_id").AsText();
  datum.state = WordAt<DatumState>(record, "state");
  datum.priority = WordAt<Priority>(record, "priority");
  datum.replicas = TextsOf(record.At("replicas"));
  datum.moving = record.At("moving").Truthy();
  datum.copying = record.At("copying").Truthy();
  datum.delivered = record.At("delivered").Truthy();
  if (const Json* const scene = record.Find("scene"); scene && !scene->IsNull())
    datum.scene = SceneDescription::FromRecord(*scene);
  return datum;
}

[[nodiscard]] Json Written(const SatelliteView::Notice& notice) {
  return Json::Object({{"type", notice.type}, {"time_s", notice.time_s}, {"data_id", notice.data_id}, {"to", notice.to}});
}

[[nodiscard]] SatelliteView::Notice NoticeOf(const Json& record) {
  return {record.At("type").AsText(), record.At("time_s").AsReal(), record.At("data_id").AsText(), record.At("to").AsText()};
}

template <typename Record>
[[nodiscard]] Json Written(const std::vector<Record>& records) {
  Json::List list;
  list.reserve(records.size());
  for (const Record& record : records) list.push_back(Written(record));
  return Json(std::move(list));
}

// ---- a verdict inside a command

[[nodiscard]] std::optional<Verdict> VerdictOf(const Json& record) {
  Verdict verdict;
  if (!record.At("keep").IsBool()) return std::nullopt;
  verdict.keep = record.At("keep").AsBool();
  if (const Json* const alert = record.Find("alert"); alert && !alert->IsNull()) {
    verdict.alert = alert->IsText() ? Meaning<Priority>(alert->AsText()) : std::nullopt;
    if (!verdict.alert) return std::nullopt;
  }
  // These two are only told on: one that is no number is left out.
  if (const Json* const cloud = record.Find("cloud_fraction"); cloud && cloud->IsNumber())
    verdict.cloud_fraction = NumberOf(*cloud);
  if (const Json* const objects = record.Find("objects"); objects && objects->IsInteger())
    verdict.objects = objects->AsInteger();
  return verdict;
}

}  // namespace

std::span<const std::string_view> KeysOf(CommandKind kind) {
  static constexpr std::array<std::string_view, 2> kVerdict{"data_id", "keep"};
  static constexpr std::array<std::string_view, 2> kHandedOver{"data_id", "to"};
  switch (kind) {
    case CommandKind::kAnalyse: return kVerdict;
    case CommandKind::kReplicate:
    case CommandKind::kSend: return kHandedOver;
    case CommandKind::kDrop: break;
  }
  return std::span(kVerdict).first(1);
}

SatelliteState SatelliteState::FromRecord(const Json& record) {
  SatelliteState state;
  state.id = record.At("id").AsText();
  state.time_s = record.At("time_s").AsReal();
  state.position_ecef_m = VectorAt(record, "position_ecef_m");
  state.velocity_ecef_mps = VectorAt(record, "velocity_ecef_mps");
  state.latitude_deg = record.At("latitude_deg").AsReal();
  state.longitude_deg = record.At("longitude_deg").AsReal();
  state.altitude_km = record.At("altitude_km").AsReal();
  state.sunlit = record.At("sunlit").Truthy();
  state.battery_soc = record.At("battery_soc").AsReal();
  state.generation_w = NumberOf(record.At("generation_w"));
  state.load_w = record.At("load_w").AsReal();
  return state;
}

Json SatelliteState::ToRecord() const {
  return Json::Object({{"id", id},
                       {"time_s", time_s},
                       {"position_ecef_m", Written(position_ecef_m)},
                       {"velocity_ecef_mps", Written(velocity_ecef_mps)},
                       {"latitude_deg", latitude_deg},
                       {"longitude_deg", longitude_deg},
                       {"altitude_km", altitude_km},
                       {"sunlit", sunlit},
                       {"battery_soc", battery_soc},
                       {"generation_w", Written(generation_w)},
                       {"load_w", load_w}});
}

LinkState LinkState::FromRecord(const Json& record) {
  LinkState link;
  link.id = record.At("id").AsText();
  link.a = record.At("a").AsText();
  link.b = record.At("b").AsText();
  link.kind = WordAt<LinkKind>(record, "kind");
  link.available = record.At("available").Truthy();
  link.range_km = record.At("range_km").AsReal();
  link.elevation_deg = record.RealIf("elevation_deg");
  link.delay_ms = record.At("delay_ms").AsReal();
  link.loss = NumberOf(record.At("loss"));
  link.capacity_mbps = NumberOf(record.At("capacity_mbps"));
  link.fault = record.Flag("fault");
  return link;
}

Json LinkState::ToRecord() const {
  Json::Record record{{"id", id}, {"a", a}, {"b", b}, {"kind", WordOf(kind)}, {"available", available}, {"range_km", range_km}};
  if (elevation_deg) record.Append("elevation_deg", *elevation_deg);
  record.Append("delay_ms", delay_ms);
  record.Append("loss", Written(loss));
  record.Append("capacity_mbps", Written(capacity_mbps));
  if (fault) record.Append("fault", true);
  return Json(std::move(record));
}

SceneDescription SceneDescription::FromRecord(const Json& record) {
  SceneDescription scene;
  for (const auto& [key, value] : record.AsRecord().Members()) {
    if (key == "content" && value.IsText()) {
      scene.content = value.AsText();
    } else if (key == "cloud_fraction" && value.IsNumber()) {
      scene.cloud_fraction = NumberOf(value);
    } else if (key == "objects" && value.IsInteger()) {
      scene.objects = value.AsInteger();
    } else {
      scene.more.Append(key, value);
    }
  }
  return scene;
}

Json SceneDescription::ToRecord() const {
  Json::Record record;
  if (!content.empty()) record.Append("content", content);
  if (cloud_fraction) record.Append("cloud_fraction", Written(*cloud_fraction));
  if (objects) record.Append("objects", *objects);
  for (const auto& [key, value] : more.Members()) record.Append(key, value);
  return Json(std::move(record));
}

Scene Scene::FromRecord(const Json& record) {
  Scene scene;
  scene.satellite_id = record.At("satellite_id").AsText();
  scene.target_id = record.At("target_id").AsText();
  scene.time_s = record.At("time_s").AsReal();
  scene.latitude_deg = record.At("latitude_deg").AsReal();
  scene.longitude_deg = record.At("longitude_deg").AsReal();
  scene.size_mb = NumberOf(record.At("size_mb"));
  scene.description = SceneDescription::FromRecord(record.At("scene"));
  return scene;
}

Json Scene::ToRecord() const {
  return Json::Object({{"satellite_id", satellite_id},
                       {"target_id", target_id},
                       {"time_s", time_s},
                       {"latitude_deg", latitude_deg},
                       {"longitude_deg", longitude_deg},
                       {"size_mb", Written(size_mb)},
                       {"scene", description.ToRecord()}});
}

Capacity Capacity::FromRecord(const Json& record) {
  return {NumberOf(record.At("storage_mb")), record.IntegerOr("jobs", 1)};
}

Json Capacity::ToRecord() const { return Json::Object({{"storage_mb", Written(storage_mb)}, {"jobs", jobs}}); }

SatelliteView SatelliteView::FromRecord(const Json& record) {
  SatelliteView view;
  view.run_id = record.At("run_id").AsText();
  view.sequence = record.At("seq").AsInteger();
  view.time_s = record.At("sim_time_s").AsReal();
  view.utc = record.At("utc").AsText();
  view.satellite = SatelliteOf(record.At("satellite"));
  const Json& resources = record.At("resources");
  view.resources = {resources.At("compute_busy").Truthy(), NumberOf(resources.At("storage_used_mb")),
                    NumberOf(resources.At("storage_capacity_mb"))};
  view.links = RecordsAt<Link>(record, "links", LinkOf);
  view.neighbours = RecordsAt<Neighbour>(record, "neighbours", NeighbourOf);
  if (const Json& contact = record.At("next_ground_contact_s"); !contact.IsNull())
    view.next_ground_contact_s = contact.AsReal();
  view.data = RecordsAt<Datum>(record, "data", DatumOf);
  view.events = RecordsAt<Notice>(record, "events", NoticeOf);
  if (const Json* const paths = record.Find("routes"); paths && !paths->IsNull()) {
    view.routes.emplace();
    for (const auto& [target, path] : paths->AsRecord().Members()) view.routes->Set(target, TextsOf(path));
  }
  return view;
}

Json SatelliteView::ToRecord() const {
  Json::Record record{{"run_id", run_id},
                      {"seq", sequence},
                      {"sim_time_s", time_s},
                      {"utc", utc},
                      {"satellite", Written(satellite)},
                      {"resources", Json::Object({{"compute_busy", resources.compute_busy},
                                                  {"storage_used_mb", Written(resources.storage_used_mb)},
                                                  {"storage_capacity_mb", Written(resources.storage_capacity_mb)}})},
                      {"links", Written(links)},
                      {"neighbours", Written(neighbours)},
                      {"next_ground_contact_s", Written(next_ground_contact_s)},
                      {"data", Written(data)},
                      {"events", Written(events)}};
  if (routes) {
    Json::Record paths;
    for (const auto& [target, path] : *routes) paths.Append(target, Written(path));
    record.Append("routes", Json(std::move(paths)));
  }
  return Json(std::move(record));
}

foundation::records::OrderedMap<std::string, const SatelliteView::Link*> SatelliteView::LinksUp() const {
  foundation::records::OrderedMap<std::string, const Link*> up;
  for (const Link& link : links) {
    if (link.available) up.Set(link.to, &link);
  }
  return up;
}

Command Command::Analyse(OperatingFunction function, std::string data_id, Verdict verdict) {
  Command command;
  command.function = function;
  command.kind = CommandKind::kAnalyse;
  command.data_id = std::move(data_id);
  command.verdict = std::move(verdict);
  return command;
}

Command Command::Replicate(OperatingFunction function, std::string data_id, std::string to) {
  Command command;
  command.function = function;
  command.kind = CommandKind::kReplicate;
  command.data_id = std::move(data_id);
  command.to = std::move(to);
  return command;
}

Command Command::Send(OperatingFunction function, std::string data_id, std::string to) {
  Command command = Replicate(function, std::move(data_id), std::move(to));
  command.kind = CommandKind::kSend;
  return command;
}

Command Command::Drop(OperatingFunction function, std::string data_id) {
  Command command;
  command.function = function;
  command.kind = CommandKind::kDrop;
  command.data_id = std::move(data_id);
  return command;
}

Command Command::FromRecord(const Json& record) {
  Command command;
  if (const Json* const name = record.Find("command")) command.name = *name;
  const auto kind = command.name.IsText() ? Meaning<CommandKind>(command.name.AsText()) : std::nullopt;
  if (!kind) {
    command.defect = Defect::kUnknownCommand;
    return command;
  }
  command.kind = *kind;
  for (const std::string_view key : KeysOf(*kind)) {
    if (record.Contains(key)) continue;
    command.defect = Defect::kMissingField;
    return command;
  }
  command.function = Meaning<OperatingFunction>(TextOrNothing(record, "function"));
  command.data_id = TextOrNothing(record, "data_id");
  if (*kind == CommandKind::kAnalyse) command.verdict = VerdictOf(record);
  if (*kind == CommandKind::kReplicate || *kind == CommandKind::kSend) command.to = TextOrNothing(record, "to");
  return command;
}

Json Command::ToRecord() const {
  Json::Record record;
  if (function) record.Append("function", WordOf(*function));
  record.Append("command", WordOf(kind));
  record.Append("data_id", data_id);
  if (kind == CommandKind::kReplicate || kind == CommandKind::kSend) record.Append("to", to);
  if (kind == CommandKind::kAnalyse && verdict) {
    record.Append("keep", verdict->keep);
    if (verdict->cloud_fraction) record.Append("cloud_fraction", Written(*verdict->cloud_fraction));
    if (verdict->objects) record.Append("objects", *verdict->objects);
    if (verdict->alert) record.Append("alert", WordOf(*verdict->alert));
  }
  return Json(std::move(record));
}

}  // namespace aerodt::engine::contracts::sdc
