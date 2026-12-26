// Networks made of the vertiports and routes that are stored already.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <unordered_map>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/models/route_design.hpp"
#include "route_design_fields.hpp"

namespace aerodt::models {

using namespace route_design_fields;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Radians;
using foundation::records::LooseReal;
using foundation::records::LooseText;
using foundation::records::OrderedMap;

namespace {

[[nodiscard]] double BearingBetween(const StudyPlace& a, const StudyPlace& b) {
  const double lat1 = Radians(a.latitude_deg);
  const double lat2 = Radians(b.latitude_deg);
  const double dlon = Radians(b.longitude_deg - a.longitude_deg);
  const double y = std::sin(dlon) * std::cos(lat2);
  const double x = std::cos(lat1) * std::sin(lat2) - std::sin(lat1) * std::cos(lat2) * std::cos(dlon);
  return FloorModulo(Degrees(std::atan2(y, x)), 360.0);
}

[[nodiscard]] StudyPlace PlaceIn(const Json& record) {
  return {record.At("latitude").AsReal(), record.At("longitude").AsReal()};
}

[[nodiscard]] double HeadingOf(const Json& record) {
  const Json heading = record.Get("heading_deg", 0.0);
  const auto value = LooseReal(heading);
  if (!value) Refuse("heading_deg: number expected");
  return *value;
}

// As many as a study can have of the gates that are stored, also when their number was typed as a text.
[[nodiscard]] std::int64_t StandsOf(const Json& record) {
  const Json gates = record.Get("gates", 4);
  std::optional<std::int64_t> count;
  if (gates.IsText()) {
    count = foundation::text::WholeNumberIn(gates.AsText());
  } else if (const auto real = LooseReal(gates)) {
    count = static_cast<std::int64_t>(std::clamp(*real, -1.0, kMaxStudyStands + 1.0));
  }
  if (!count) Refuse("gates: whole number expected");
  return std::clamp<std::int64_t>(*count, 1, kMaxStudyStands);
}

[[nodiscard]] const Json::List& ListUnder(const Json& record, std::string_view key) {
  static const Json::List kNone;
  const Json* const list = record.Find(key);
  return list ? list->AsList() : kNone;
}

[[nodiscard]] std::string PatternOf(const Json& record) {
  const Json* const given = record.Find("pattern");
  if (given && given->IsText())
    for (const DeckPatternOption& option : DeckPatternOptions())
      if (option.id == given->AsText()) return given->AsText();
  return "row";
}

// Ids of the copies: the original ones, or the next free number behind a prefix.
class NewNames {
 public:
  explicit NewNames(const StudyNetwork& network) {
    for (const StudyVertiport& port : network.vertiports) used_.insert(port.id);
    for (const StudyWaypoint& waypoint : network.waypoints) used_.insert(waypoint.id);
    for (const StudyLink& link : network.links) used_.insert(link.id);
  }
  [[nodiscard]] std::string Take(const std::string& original, const char* prefix, int& sequence) {
    std::string id = original;
    while (used_.contains(id)) {
      char number[16];
      std::snprintf(number, sizeof number, "%04d", ++sequence);
      id = std::string(prefix) + number;
    }
    used_.insert(id);
    return id;
  }

 private:
  Names used_;
};

using Renamed = std::unordered_map<std::string, std::string>;

// Copies of `items` behind those of `target` that did not come from the same place before. Answers which id each has now.
template <typename Item, typename Join>
[[nodiscard]] Renamed AppendCopies(std::vector<Item>& target, const std::vector<Item>& items, std::string_view source,
                                   NewNames& names, const char* prefix, Join&& join) {
  Renamed renamed;
  for (const Item& item : target)
    if (item.source && item.source->catalog == source) renamed[item.source->id] = item.id;
  const Renamed known = renamed;
  int sequence = 0;
  for (const Item& item : items) {
    if (known.contains(item.id)) continue;
    Item copy = item;
    copy.id = names.Take(item.id, prefix, sequence);
    copy.source = CatalogSource{std::string(source), item.id};
    renamed[item.id] = copy.id;
    join(copy);
    target.push_back(std::move(copy));
  }
  return renamed;
}

[[nodiscard]] const std::string& NewNameOf(const Renamed& renamed, const std::string& id) {
  const auto found = renamed.find(id);
  if (found == renamed.end()) throw foundation::records::MissingField(id);
  return found->second;
}

// The same end of a copied link: a waypoint or a pad under its new name.
[[nodiscard]] std::string CopiedEnd(const std::string& end, const Renamed& vertiports, const Renamed& waypoints) {
  if (!IsFatoId(end)) return NewNameOf(waypoints, end);
  const std::string rest = end.substr(kFatoPrefix.size());
  const std::size_t colon = rest.find(':');
  return FatoId(NewNameOf(vertiports, rest.substr(0, colon)), rest.substr(colon + 1));
}

}  // namespace

StudyNetwork StudyNetwork::FromExisting(std::span<const Json> vertiports, const Json& routes, std::string_view name) {
  OrderedMap<std::string, const Json*> waypoints;
  for (const Json& node : ListUnder(routes, "nodes")) waypoints.Set(node.At("id").AsText(), &node);
  const Json::List& stored_links = ListUnder(routes, "links");
  const auto end_of = [](const Json& link, const char* key) -> const std::string& { return link.At(key).AsText(); };
  Names pads;
  Json::List ports;
  for (const Json& record : vertiports) {
    const Json& id = record.At("id");
    const StudyPlace position = PlaceIn(record);
    Json::List fatos;
    Names own;
    for (const Json& fato : ListUnder(record, "fatos")) {
      own.insert(FatoId(LooseText(id), LooseText(fato.At("id"))));
      fatos.push_back(Json::Object({{"id", fato.At("id")}, {"role", fato.Get("role", "both")}}));
    }
    if (fatos.empty()) fatos.push_back(Json::Object({{"id", "F1"}, {"role", "both"}}));
    for (const Json& fato : fatos) pads.insert(FatoId(LooseText(id), LooseText(fato.At("id"))));
    // The first link that leaves one of its pads, and the first that arrives at one, say from where it is flown to.
    const auto other_end = [&](const char* pad, const char* waypoint) -> const Json* {
      for (const Json& link : stored_links)
        if (own.contains(end_of(link, pad)))
          if (const Json* const* const found = waypoints.Find(end_of(link, waypoint))) return *found;
      return nullptr;
    };
    const Json* const out = other_end("from", "to");
    const Json* const into = other_end("to", "from");
    const double heading_deg = HeadingOf(record);
    ports.push_back(Json::Object({
        {"id", id},
        {"name", record.Get("name", id)},
        {"latitude", record.At("latitude")},
        {"longitude", record.At("longitude")},
        {"stands", StandsOf(record)},
        {"pattern", PatternOf(record)},
        {"fatos", std::move(fatos)},
        {"departure_deg", out ? BearingBetween(position, PlaceIn(*out)) : heading_deg},
        {"approach_deg", into ? BearingBetween(position, PlaceIn(*into)) : FloorModulo(heading_deg + 180, 360.0)},
    }));
  }
  Json::List links;
  const auto there = [&](const std::string& end) { return waypoints.Contains(end) || pads.contains(end); };
  for (const Json& link : stored_links) {
    if (link.Flag("problem") || !there(end_of(link, "from")) || !there(end_of(link, "to"))) continue;
    links.push_back(Json::Object({{"id", link.At("id")},
                                  {"name", link.Get("name", "")},
                                  {"from", link.At("from")},
                                  {"to", link.At("to")},
                                  {"segment", link.Get("segment", "F")},
                                  {"width_m", link.Get("width_m")}}));
  }
  Json::List kept;
  for (const auto& [id, node] : waypoints) {
    Json::Record copy;
    for (const char* const key : {"id", "name", "latitude", "longitude", "altitude_m", "altitude_reference"})
      if (const Json* const value = node->Find(key)) copy.Append(key, *value);
    kept.emplace_back(std::move(copy));
  }
  return Validated(Json::Object(
      {{"name", name}, {"vertiports", std::move(ports)}, {"nodes", std::move(kept)}, {"links", std::move(links)}}));
}

StudyNetwork ImportCatalog(const CatalogImport& import) {
  StudyNetwork network = StudyNetwork::FromExisting(import.records, import.routes, import.name);
  std::unordered_map<std::string, const Json*> by_id;
  for (const Json& record : import.records) by_id[record.At("id").AsText()] = &record;
  std::set<std::string> wanted;
  bool known = import.selected.IsList() && import.selected.Size() > 0;
  if (known)
    for (const Json& id : import.selected.AsList()) {
      known = known && id.IsText() && by_id.contains(id.AsText());
      if (known) wanted.insert(id.AsText());
    }
  if (!known) Refuse("ids: 이 자료에 있는 시설을 한 곳 이상 선택하세요");
  StudyNetwork target =
      StudyNetwork::Validated(import.current.IsNull() ? Json::Object({{"name", import.name}}) : import.current);
  for (StudyVertiport& port : network.vertiports) {
    const Json& record = *by_id.at(port.id);
    port.definition = VertiportDefinition::Validated(record);
    const Json* const layout = record.Find("layout");
    const bool drawn = layout && layout->Truthy();
    port.deck = DeckOutline::Validated(drawn ? *layout : GenerateLayout(*port.definition).ToRecord());
    port.deck_saved = import.saved_layout && drawn;
  }
  // What was imported before from the same catalogue stays connected with what comes now.
  for (const StudyVertiport& port : target.vertiports)
    if (port.source && port.source->catalog == import.source && by_id.contains(port.source->id)) wanted.insert(port.source->id);
  const auto part = CatalogSubset(network, wanted);
  const StudyNetwork subset = part ? network.Part(*part) : std::move(network);
  NewNames names(target);
  const auto alone = [](auto&) {};
  const Renamed vertiports = AppendCopies(target.vertiports, subset.vertiports, import.source, names, "VP", alone);
  const Renamed waypoints = AppendCopies(target.waypoints, subset.waypoints, import.source, names, "WP", alone);
  static_cast<void>(AppendCopies(target.links, subset.links, import.source, names, "RL", [&](StudyLink& link) {
    link.from = CopiedEnd(link.from, vertiports, waypoints);
    link.to = CopiedEnd(link.to, vertiports, waypoints);
  }));
  return StudyNetwork::Validated(target.ToRecord());
}

}  // namespace aerodt::models
