#include "aerodt/models/route_design.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <unordered_map>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "route_design_fields.hpp"

namespace aerodt::models {

using namespace route_design_fields;
using foundation::numeric::FloorModulo;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::records::OrNull;

namespace {

constexpr std::string_view kDefaultName = "새 항로망";
constexpr const char* kDefaultPad = "F1";

[[nodiscard]] std::string NamesOfPatterns() {
  std::string names;
  for (const DeckPatternOption& option : DeckPatternOptions()) {
    if (!names.empty()) names += ", ";
    names += option.id;
  }
  return names;
}

[[nodiscard]] std::optional<DeckPattern> PatternNamed(const Json& given) {
  if (given.IsText())
    for (const DeckPatternOption& option : DeckPatternOptions())
      if (option.id == given.AsText()) return option.pattern;
  return std::nullopt;
}

[[nodiscard]] std::optional<PadRole> RoleNamed(const Json& given) {
  return given.IsText() ? PadRoleNamed(given.AsText()) : std::nullopt;
}

[[nodiscard]] std::optional<CatalogSource> SourceOf(const Json& item) {
  const Json* const source = item.Find("source");
  if (!IsGiven(source)) return std::nullopt;
  if (!source->IsRecord()) Refuse("source: catalog reference expected");
  CatalogSource reference;
  reference.catalog = TextOf(source->Find("catalog"), "source.catalog", 180);
  reference.id = TextOf(source->Find("id"), "source.id", 40);
  return reference;
}

void AppendSource(Json::Record& record, const std::optional<CatalogSource>& source) {
  if (source) record.Append("source", Json::Object({{"catalog", source->catalog}, {"id", source->id}}));
}

[[nodiscard]] StudyPlace PlaceOf(const Json& item, const std::string& field) {
  const double latitude_deg = RoundToDigits(RealOf(item.Find("latitude"), field + ".latitude", -90, 90), 7);
  return {latitude_deg, RoundToDigits(RealOf(item.Find("longitude"), field + ".longitude", -180, 180), 7)};
}

[[nodiscard]] double BearingOf(const Json& item, const std::string& field, const char* key, double otherwise) {
  return RoundToDigits(FloorModulo(RealOf(item.Find(key), field + "." + key, -360, 360, otherwise), 360.0), 1);
}

using PadRoles = std::unordered_map<std::string, PadRole>;

[[nodiscard]] std::vector<StudyFato> FatosOf(const Json& item, const std::string& field, const std::string& vertiport,
                                             PadRoles& roles) {
  const Json* const given = item.Find("fatos");
  if (!given || !given->Truthy()) {
    roles[FatoId(vertiport, kDefaultPad)] = PadRole::kBoth;
    return {{kDefaultPad, PadRole::kBoth}};
  }
  if (!given->IsList() || given->Size() > static_cast<std::size_t>(kMaxFatos))
    Refuse(field + ".fatos: 1 to " + std::to_string(kMaxFatos) + " expected");
  std::vector<StudyFato> fatos;
  Names ids;
  for (const Json& fato : given->AsList()) {
    const std::string here = field + ".fatos[" + std::to_string(fatos.size()) + "]";
    if (!fato.IsRecord()) Refuse(here + ": object expected");
    const auto role = RoleNamed(fato.Get("role", "both"));
    if (!role) Refuse(here + ".role: one of takeoff, landing, both");
    const Json id = fato.Get("id", "F" + std::to_string(fatos.size() + 1));
    fatos.push_back({IdentifierOf(&id, here + ".id", ids), *role});
    roles[FatoId(vertiport, fatos.back().id)] = *role;
  }
  return fatos;
}

[[nodiscard]] StudyVertiport VertiportOf(const Json& item, const std::string& field, Names& ids, PadRoles& roles) {
  StudyVertiport port;
  port.id = IdentifierOf(item.Find("id"), field + ".id", ids);
  const Json stands = item.Get("stands", 4);
  if (!stands.IsInteger() || stands.AsInteger() < 1 || stands.AsInteger() > kMaxStudyStands)
    Refuse(field + ".stands: whole number from 1 to " + std::to_string(kMaxStudyStands));
  port.stands = static_cast<int>(stands.AsInteger());
  const auto pattern = PatternNamed(item.Get("pattern", "row"));
  if (!pattern) Refuse(field + ".pattern: one of " + NamesOfPatterns());
  port.pattern = *pattern;
  port.fatos = FatosOf(item, field, port.id, roles);
  port.name = TextOf(item.Find("name"), field + ".name", kNameLimit, port.id);
  port.place = PlaceOf(item, field);
  port.approach_deg = BearingOf(item, field, "approach_deg", 180.0);
  port.departure_deg = BearingOf(item, field, "departure_deg", 0.0);
  port.source = SourceOf(item);
  if (const Json* const definition = item.Find("definition")) {
    if (!definition->IsRecord()) Refuse("definition: 시설 정의가 필요합니다");
    port.definition = VertiportDefinition::Validated(*definition);
  }
  if (const Json* const deck = item.Find("deck")) {
    port.deck = DeckOutline::Validated(*deck);
    const Json* const kind = item.Find("deck_kind");
    port.deck_saved = kind && kind->IsText() && kind->AsText() == "saved";
  }
  return port;
}

[[nodiscard]] StudyWaypoint WaypointOf(const Json& item, const std::string& field, Names& ids, const Names& vertiports) {
  StudyWaypoint waypoint;
  const Json reference = item.Get("altitude_reference", "agl");
  if (!reference.IsText() || (reference.AsText() != "agl" && reference.AsText() != "msl"))
    Refuse(field + ".altitude_reference: agl or msl");
  waypoint.above_sea_level = reference.AsText() == "msl";
  waypoint.id = IdentifierOf(item.Find("id"), field + ".id", ids);
  waypoint.name = TextOf(item.Find("name"), field + ".name", kNameLimit, waypoint.id);
  waypoint.place = PlaceOf(item, field);
  waypoint.altitude_m = RealOf(item.Find("altitude_m"), field + ".altitude_m", 0, 10000, kDefaultRouteAltitudeM);
  if (const Json* const fix = item.Find("fix"); IsGiven(fix)) {
    const Json* const vertiport = fix->Find("vertiport");
    const Json* const role = fix->Find("role");
    if (!vertiport || !vertiport->IsText() || !vertiports.contains(vertiport->AsText()) || !role || !role->IsText() ||
        (role->AsText() != "exit" && role->AsText() != "entry"))
      Refuse(field + ".fix: a vertiport of this network and exit or entry expected");
    waypoint.fix = WaypointFix{vertiport->AsText(), role->AsText() == "entry"};
  }
  waypoint.source = SourceOf(item);
  return waypoint;
}

// The links of a network, each checked against the waypoints, the pads and the links before it.
class LinkReader {
 public:
  LinkReader(const Names& waypoints, const PadRoles& roles) : waypoints_(waypoints), roles_(roles) {}

  [[nodiscard]] StudyLink Read(const Json& item, const std::string& field) {
    const Json* const from = item.Find("from");
    const Json* const to = item.Find("to");
    for (const auto& [key, end] : {std::pair("from", from), std::pair("to", to)})
      if (!end || !end->IsText() || (!waypoints_.contains(end->AsText()) && !roles_.contains(end->AsText())))
        Refuse(field + "." + key + ": a waypoint or FATO of this network expected");
    StudyLink link;
    link.from = from->AsText();
    link.to = to->AsText();
    if (link.from == link.to) Refuse(field + ": a link joins two different points");
    const auto leaves = roles_.find(link.from);
    const auto arrives = roles_.find(link.to);
    const bool from_fato = leaves != roles_.end();
    const bool to_fato = arrives != roles_.end();
    if (from_fato && to_fato) Refuse(field + ": a link cannot join two FATOs");
    if (from_fato || to_fato) {
      link.segment = from_fato ? RouteSegment::kClimbOut : RouteSegment::kDescent;
    } else {
      const Json letter = item.Get("segment", "F");
      const auto segment = letter.IsText() ? RouteSegmentNamed(letter.AsText()) : std::nullopt;
      if (!segment) Refuse(field + ".segment: one of C, F, G");
      link.segment = *segment;
    }
    if (from_fato && leaves->second == PadRole::kLanding) Refuse(field + ".from: " + link.from + " is a landing FATO");
    if (to_fato && arrives->second == PadRole::kTakeoff) Refuse(field + ".to: " + link.to + " is a takeoff FATO");
    if (!pairs_.insert(PairKey(link.from, link.to)).second)
      Refuse(field + ": " + link.from + " and " + link.to + " are already linked");
    if (link.segment == RouteSegment::kCruise)
      link.width_m = RealOf(item.Find("width_m"), field + ".width_m", 20, 5000, kDefaultCorridorWidthM);
    link.id = IdentifierOf(item.Find("id"), field + ".id", ids_);
    link.name = foundation::text::FirstCharacters(foundation::records::LooseTextOf(item, "name"), kNameLimit);
    link.source = SourceOf(item);
    return link;
  }

 private:
  const Names& waypoints_;
  const PadRoles& roles_;
  Names ids_;
  std::set<std::pair<std::string, std::string>> pairs_;
};

[[nodiscard]] RecordStamps StampsOf(const Json& raw) {
  const auto stamp = [&](std::string_view key) {
    const Json* const value = raw.Find(key);
    return value && value->IsText() ? std::optional(value->AsText()) : std::nullopt;
  };
  return {stamp("id"), stamp("created_at"), stamp("updated_at")};
}

[[nodiscard]] StudyPlace StoredPlace(const Json& record) {
  return {record.At("latitude").AsReal(), record.At("longitude").AsReal()};
}

[[nodiscard]] std::optional<CatalogSource> StoredSource(const Json& record) {
  const Json* const source = record.Find("source");
  if (!IsGiven(source)) return std::nullopt;
  return CatalogSource{source->At("catalog").AsText(), source->At("id").AsText()};
}

template <typename Item, typename Read>
[[nodiscard]] std::vector<Item> StoredItems(const Json& record, const char* key, Read&& read) {
  std::vector<Item> items;
  for (const Json& stored : record.At(key).AsList()) items.push_back(read(stored));
  return items;
}

[[nodiscard]] Json PortRecord(const StudyVertiport& port) {
  Json::List fatos;
  for (const StudyFato& fato : port.fatos) fatos.push_back(Json::Object({{"id", fato.id}, {"role", NameOf(fato.role)}}));
  Json::Record record;
  record.Append("id", port.id);
  record.Append("name", port.name);
  record.Append("latitude", port.place.latitude_deg);
  record.Append("longitude", port.place.longitude_deg);
  record.Append("stands", port.stands);
  record.Append("pattern", OptionOf(port.pattern).id);
  record.Append("fatos", std::move(fatos));
  record.Append("approach_deg", port.approach_deg);
  record.Append("departure_deg", port.departure_deg);
  AppendSource(record, port.source);
  if (port.definition) record.Append("definition", port.definition->ToRecord());
  if (port.deck) {
    record.Append("deck", port.deck->ToRecord());
    record.Append("deck_kind", port.deck_saved ? "saved" : "generated");
  }
  return record;
}

[[nodiscard]] Json WaypointRecord(const StudyWaypoint& waypoint, bool of_study) {
  Json::Record record;
  record.Append("id", waypoint.id);
  record.Append("name", waypoint.name);
  record.Append("latitude", waypoint.place.latitude_deg);
  record.Append("longitude", waypoint.place.longitude_deg);
  record.Append("altitude_m", waypoint.altitude_m);
  record.Append("altitude_reference", waypoint.above_sea_level ? "msl" : "agl");
  if (!of_study) return record;
  if (waypoint.fix)
    record.Append("fix",
                  Json::Object({{"vertiport", waypoint.fix->vertiport}, {"role", waypoint.fix->entry ? "entry" : "exit"}}));
  AppendSource(record, waypoint.source);
  return record;
}

[[nodiscard]] Json LinkRecordOf(const StudyLink& link, bool of_study) {
  Json::Record record;
  record.Append("id", link.id);
  record.Append("name", link.name);
  record.Append("from", link.from);
  record.Append("to", link.to);
  record.Append("segment", NameOf(link.segment));
  record.Append("width_m", OrNull(link.width_m));
  if (of_study) AppendSource(record, link.source);
  return record;
}

template <typename Item>
[[nodiscard]] std::vector<Item> Chosen(const std::vector<Item>& items, const std::vector<std::size_t>& which) {
  std::vector<Item> chosen;
  chosen.reserve(which.size());
  for (const std::size_t at : which) chosen.push_back(items[at]);
  return chosen;
}

}  // namespace

double StudyDistanceM(const StudyPlace& a, const StudyPlace& b) {
  const double lat1 = Radians(a.latitude_deg);
  const double lat2 = Radians(b.latitude_deg);
  const double dlat = lat2 - lat1;
  const double dlon = Radians(b.longitude_deg - a.longitude_deg);
  const double h =
      Power(std::sin(dlat / 2), 2) + std::cos(lat1) * std::cos(lat2) * Power(std::sin(dlon / 2), 2);
  return 2 * kStudyEarthRadiusM * std::asin(MinOf(1.0, std::sqrt(h)));
}

StudyNetwork StudyNetwork::Validated(const Json& raw) {
  if (!raw.IsRecord()) Refuse("network: object expected");
  StudyNetwork network;
  const auto field = [](const char* list, std::size_t index) {
    return std::string(list) + "[" + std::to_string(index) + "]";
  };
  Names vertiport_ids, waypoint_ids;
  PadRoles roles;
  for (const Json& item : ItemsOf(raw, "vertiports", "vertiports", kMaxStudyVertiports))
    network.vertiports.push_back(VertiportOf(item, field("vertiports", network.vertiports.size()), vertiport_ids, roles));
  for (const Json& item : ItemsOf(raw, "nodes", "nodes", kMaxStudyWaypoints))
    network.waypoints.push_back(WaypointOf(item, field("nodes", network.waypoints.size()), waypoint_ids, vertiport_ids));
  LinkReader links(waypoint_ids, roles);
  for (const Json& item : ItemsOf(raw, "links", "links", kMaxStudyLinks))
    network.links.push_back(links.Read(item, field("links", network.links.size())));
  network.name = TextOf(raw.Find("name"), "name", kNameLimit, std::string(kDefaultName));
  network.stamps = StampsOf(raw);
  return network;
}

StudyNetwork StudyNetwork::FromRecord(const Json& record) {
  StudyNetwork network;
  network.name = record.TextIf("name").value_or(std::string());
  network.vertiports = StoredItems<StudyVertiport>(record, "vertiports", [](const Json& stored) {
    StudyVertiport port;
    port.id = stored.At("id").AsText();
    port.name = stored.TextIf("name").value_or(port.id);
    port.place = StoredPlace(stored);
    port.stands = static_cast<int>(stored.IntegerOr("stands", port.stands));
    if (const Json* const pattern = stored.Find("pattern")) port.pattern = PatternNamed(*pattern).value_or(port.pattern);
    port.fatos = StoredItems<StudyFato>(stored, "fatos", [](const Json& fato) {
      return StudyFato{fato.At("id").AsText(), RoleNamed(fato.At("role")).value_or(PadRole::kNone)};
    });
    port.approach_deg = stored.RealOr("approach_deg", port.approach_deg);
    port.departure_deg = stored.RealOr("departure_deg", port.departure_deg);
    port.source = StoredSource(stored);
    if (const Json* const definition = stored.Find("definition"); definition && definition->Truthy())
      port.definition = VertiportDefinition::FromRecord(*definition);
    if (const Json* const deck = stored.Find("deck"); deck && deck->Truthy()) port.deck = DeckOutline::FromRecord(*deck);
    port.deck_saved = stored.TextIf("deck_kind") == "saved";
    return port;
  });
  network.waypoints = StoredItems<StudyWaypoint>(record, "nodes", [](const Json& stored) {
    StudyWaypoint waypoint;
    waypoint.id = stored.At("id").AsText();
    waypoint.name = stored.TextIf("name").value_or(waypoint.id);
    waypoint.place = StoredPlace(stored);
    waypoint.altitude_m = stored.RealOr("altitude_m", waypoint.altitude_m);
    waypoint.above_sea_level = stored.TextIf("altitude_reference") == "msl";
    if (const Json* const fix = stored.Find("fix"); IsGiven(fix))
      waypoint.fix = WaypointFix{fix->At("vertiport").AsText(), fix->At("role").AsText() == "entry"};
    waypoint.source = StoredSource(stored);
    return waypoint;
  });
  network.links = StoredItems<StudyLink>(record, "links", [](const Json& stored) {
    StudyLink link;
    link.id = stored.At("id").AsText();
    link.name = stored.TextIf("name").value_or(std::string());
    link.from = stored.At("from").AsText();
    link.to = stored.At("to").AsText();
    const std::string& letter = stored.At("segment").AsText();
    const auto segment = RouteSegmentNamed(letter);
    if (!segment) throw foundation::records::MissingField(letter);
    link.segment = *segment;
    link.width_m = stored.RealIf("width_m");
    link.source = StoredSource(stored);
    return link;
  });
  network.stamps = StampsOf(record);
  return network;
}

Json StudyNetwork::ToRecord() const {
  Json::List port_records, waypoint_records, link_records;
  for (const StudyVertiport& port : vertiports) port_records.push_back(PortRecord(port));
  for (const StudyWaypoint& waypoint : waypoints) waypoint_records.push_back(WaypointRecord(waypoint, true));
  for (const StudyLink& link : links) link_records.push_back(LinkRecordOf(link, true));
  Json::Record record;
  record.Append("schema_version", kStudySchemaVersion);
  record.Append("name", name);
  record.Append("vertiports", std::move(port_records));
  record.Append("nodes", std::move(waypoint_records));
  record.Append("links", std::move(link_records));
  if (stamps.id) record.Append("id", *stamps.id);
  if (stamps.created_at) record.Append("created_at", *stamps.created_at);
  if (stamps.updated_at) record.Append("updated_at", *stamps.updated_at);
  return record;
}

Json StudyNetwork::ToExisting() const {
  Json::List definitions, waypoint_records, link_records;
  for (const StudyVertiport& port : vertiports) definitions.push_back(MapDefinition(port).ToRecord());
  for (const StudyWaypoint& waypoint : waypoints) waypoint_records.push_back(WaypointRecord(waypoint, false));
  for (const StudyLink& link : links) link_records.push_back(LinkRecordOf(link, false));
  return Json::Object({{"vertiports", std::move(definitions)},
                       {"routes", Json::Object({{"schema_version", 1},
                                                {"nodes", std::move(waypoint_records)},
                                                {"links", std::move(link_records)}})}});
}

StudyNetwork StudyNetwork::Part(const NetworkPart& part) const {
  return {name, Chosen(vertiports, part.vertiports), Chosen(waypoints, part.waypoints), Chosen(links, part.links), stamps};
}

VertiportDefinition MapDefinition(const StudyVertiport& port) {
  Json raw = port.definition ? port.definition->ToRecord() : Json::Object();
  Json::List fatos;
  for (const StudyFato& fato : port.fatos) {
    Json pad = Json::Object();
    if (port.definition) {
      // The side of the deck it stands on stays; the last of several with one id counts.
      for (const Json& original : raw.At("fatos").AsList())
        if (original.At("id").AsText() == fato.id) pad = original;
    }
    pad.Set("id", fato.id);
    pad.Set("role", NameOf(fato.role));
    fatos.push_back(std::move(pad));
  }
  raw.Set("id", port.id);
  raw.Set("name", port.name);
  raw.Set("latitude", port.place.latitude_deg);
  raw.Set("longitude", port.place.longitude_deg);
  if (!port.definition) raw.Set("heading_deg", port.departure_deg);
  raw.Set("gates", std::min(port.stands, kMaxGates));
  raw.Set("pattern", OptionOf(port.pattern).id);
  raw.Set("fatos", std::move(fatos));
  return VertiportDefinition::Validated(raw);
}

DeckOutline FacilityDeck(const StudyVertiport& port) {
  if (port.deck) return *port.deck;
  if (port.stands > kMaxGates)
    Refuse("stands: 자동 배치는 주기장 " + std::to_string(kMaxGates) + "개까지 지원합니다");
  return DeckOutline::Validated(GenerateLayout(MapDefinition(port)).ToRecord());
}

Json StudyOptions() {
  Json::List segments, roles;
  for (const RouteSegment segment : kRouteSegments) segments.emplace_back(NameOf(segment));
  for (const PadRole role : kPadRoles) roles.emplace_back(NameOf(role));
  return Json::Object({
      {"schema_version", kStudySchemaVersion},
      {"segments", std::move(segments)},
      {"fato_roles", std::move(roles)},
      {"patterns", DefinitionOptions().At("patterns")},
      {"defaults", Json::Object({{"altitude_m", kDefaultRouteAltitudeM}, {"width_m", kDefaultCorridorWidthM}})},
      {"limits", Json::Object({{"vertiports", kMaxStudyVertiports},
                               {"nodes", kMaxStudyWaypoints},
                               {"links", kMaxStudyLinks},
                               {"stands", kMaxStudyStands},
                               {"fatos", kMaxFatos}})},
  });
}

}  // namespace aerodt::models
