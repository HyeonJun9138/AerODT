#include "aerodt/models/route_network_definition.hpp"

#include <algorithm>
#include <cstddef>
#include <unordered_set>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/field_checks.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {

using foundation::numeric::RoundToDigits;
using foundation::records::FormReal;
using foundation::records::Json;
using foundation::records::LooseReal;
using foundation::records::LooseText;
using foundation::records::LooseTextOf;
using foundation::records::OrNull;
using foundation::records::OrderedMap;
using foundation::text::CharacterCount;
using foundation::text::Refusal;
using foundation::text::Stripped;

namespace {

constexpr std::size_t kMaxNameLength = 80;
constexpr std::string_view kDefaultWaypointName = "지점";

struct SegmentOption {
  RouteSegment segment;
  std::string_view id;
  std::string_view label;
  std::string_view korean;
  std::string_view phase;
  std::string_view color;
  std::string_view covers;
  std::array<std::string_view, 3> parts;
  RouteSegment next;  // what usually follows when the next link is drawn from the same waypoint
};
constexpr std::array<SegmentOption, 3> kSegmentOptions{{
    {RouteSegment::kClimbOut, "C", "Climb-out", "상승", "departure", "#ffb457", "C–E",
     {"C 전환 상승", "D 출발 터미널 절차", "E 가속 상승"}, RouteSegment::kCruise},
    {RouteSegment::kCruise, "F", "Cruise", "순항", "cruise", "#7fe9f5", "F", {"F 순항", "", ""}, RouteSegment::kCruise},
    {RouteSegment::kDescent, "G", "Descent", "강하", "arrival", "#a5c8ff", "G–I",
     {"G 감속 강하", "H 도착 터미널 절차", "I 전환 강하"}, RouteSegment::kDescent},
}};

[[noreturn]] void Refuse(std::string reason) { throw Refusal(std::move(reason)); }

[[nodiscard]] double RequiredRealOf(const Json& raw, std::string_view key, int low, int high) {
  const std::optional<double> value = FormReal(raw, key, low, high);
  if (!value) Refuse(std::string(key) + ": required");
  return *value;
}

[[nodiscard]] std::string StrippedTextOf(const Json& raw, std::string_view key) {
  return std::string(Stripped(LooseTextOf(raw, key)));
}

[[nodiscard]] std::string CheckedName(std::string name) {
  if (CharacterCount(name) > kMaxNameLength) Refuse("name: at most " + std::to_string(kMaxNameLength) + " characters");
  return name;
}

// `base`, or `base 2`, `base 3`... when it is already taken. A place name serves many waypoints, so the number tells them
// apart.
[[nodiscard]] std::string UniqueName(const std::string& base, std::span<const std::string> existing) {
  std::unordered_set<std::string_view> taken;
  for (const std::string& name : existing) taken.insert(Stripped(name));
  std::string name = base;
  for (int number = 2; taken.contains(name); ++number) name = base + " " + std::to_string(number);
  return name;
}

[[nodiscard]] RecordStamps StampsOf(const Json& raw) {
  const auto stamp = [&](std::string_view key) {
    std::string text = LooseTextOf(raw, key);
    return text.empty() ? std::nullopt : std::optional(std::move(text));
  };
  return {stamp("id"), stamp("created_at"), stamp("updated_at")};
}

void AppendStamps(Json::Record& record, const RecordStamps& stamps) {
  if (stamps.id) record.Append("id", *stamps.id);
  if (stamps.created_at) record.Append("created_at", *stamps.created_at);
  if (stamps.updated_at) record.Append("updated_at", *stamps.updated_at);
}

// A segment typed by hand, in capital letters. Of all characters outside ASCII only the i without its dot becomes one of them.
[[nodiscard]] std::string SegmentLetter(const Json& raw) {
  std::string letter = StrippedTextOf(raw, "segment");
  if (letter == "ı") return "I";
  for (char& character : letter)
    if (character >= 'a' && character <= 'z') character = static_cast<char>(character - 'a' + 'A');
  return letter;
}

[[nodiscard]] std::string FatoSegmentRule(std::string_view from, RouteSegment fixed) {
  return std::string(IsFatoId(from) ? "a route leaves a FATO climbing" : "a route meets a FATO descending") + " (" +
         std::string(NameOf(fixed)) + ")";
}

constexpr const char* kDoesNotTakeOff = "from: this FATO does not take off";
constexpr const char* kDoesNotLand = "to: this FATO does not land";
[[nodiscard]] bool TakesOff(std::string_view role) { return role == "takeoff" || role == "both"; }
[[nodiscard]] bool Lands(std::string_view role) { return role == "landing" || role == "both"; }

[[nodiscard]] const Json* Given(const Json& record, std::string_view key) {
  const Json* const value = record.Find(key);
  return value && value->Truthy() ? value : nullptr;
}

[[nodiscard]] double RealOf(const Json& value) {
  const std::optional<double> real = LooseReal(value);
  if (!real) throw foundation::records::RecordError("could not convert " + value.Dump() + " to a number");
  return *real;
}

[[nodiscard]] Json Pair(double low, double high) { return Json::Array({low, high}); }

}  // namespace

std::string_view NameOf(RouteSegment segment) { return kSegmentOptions[static_cast<std::size_t>(segment)].id; }

std::optional<RouteSegment> RouteSegmentNamed(std::string_view letter) {
  for (const SegmentOption& option : kSegmentOptions)
    if (option.id == letter) return option.segment;
  for (const MergedSegment& merged : kMergedSegments)
    if (merged.letter == letter) return merged.segment;
  return std::nullopt;
}

std::string FatoId(std::string_view vertiport, std::string_view fato) {
  std::string id(kFatoPrefix);
  id += vertiport;
  id += ':';
  id += fato;
  return id;
}

Json FatoEnd::ToRecord() const {
  Json::Record record;
  record.Append("id", id);
  record.Append("kind", "fato");
  record.Append("name", name);
  record.Append("vertiport", vertiport);
  record.Append("vertiport_name", vertiport_name);
  record.Append("fato", fato);
  record.Append("role", role);
  record.Append("latitude", latitude_deg);
  record.Append("longitude", longitude_deg);
  record.Append("platform_height_m", platform_height_m);
  record.Append("takeoff_height_m", takeoff_height_m);
  record.Append("landing_height_m", landing_height_m);
  record.Append("hover_m", HoverM());
  return record;
}

std::vector<FatoEnd> FatoEnds(std::span<const Json> vertiports) {
  static const Json kNothing = Json::Object();
  std::vector<FatoEnd> ends;
  for (const Json& record : vertiports) {
    const Json* const given_layout = Given(record, "layout");
    const Json& layout = given_layout ? *given_layout : kNothing;
    const Json* const given_frame = Given(layout, "frame");
    const Json& frame = given_frame ? *given_frame : kNothing;
    // The frame of the deck says where it is; without one, the record does.
    const auto coordinate = [&](std::string_view key) {
      const Json* const value = frame.Contains(key) ? frame.Find(key) : record.Find(key);
      return value && !value->IsNull() ? std::optional(RealOf(*value)) : std::nullopt;
    };
    const std::optional<double> latitude_deg = coordinate("latitude");
    const std::optional<double> longitude_deg = coordinate("longitude");
    if (!latitude_deg || !longitude_deg) continue;
    LayoutFrame place;
    place.latitude_deg = *latitude_deg;
    place.longitude_deg = *longitude_deg;
    const auto height = [&](std::string_view key) {
      const Json* const value = record.Contains(key) ? record.Find(key) : layout.Find(key);
      return value ? RealOf(*value) : kFatoHoverM;
    };
    const double takeoff_height_m = height("takeoff_height_m");
    const double landing_height_m = height("landing_height_m");
    const Json* const fatos = Given(layout, "fatos");
    if (!fatos) continue;
    const Json* const platform = Given(layout, "platform");
    const Json* const platform_height = platform ? Given(*platform, "height_m") : nullptr;
    for (const Json& pad : fatos->AsList()) {
      EastNorth center;
      if (const Json* const given = Given(pad, "center_m"))
        center = {given->At(std::size_t{0}).AsReal(), given->At(std::size_t{1}).AsReal()};
      const auto position = LocalToGlobal(place, center.east_m, center.north_m);
      FatoEnd end;
      end.vertiport = LooseText(record.At("id"));
      end.fato = LooseText(pad.At("id"));
      end.id = FatoId(end.vertiport, end.fato);
      if (const Json* const name = record.Find("name")) end.vertiport_name = LooseText(*name);
      end.name = std::string(Stripped(end.vertiport_name + " " + end.fato));
      const Json* const role = pad.Find("role");
      end.role = role ? LooseText(*role) : "both";
      end.latitude_deg = position.latitude_deg;
      end.longitude_deg = position.longitude_deg;
      end.platform_height_m = platform_height ? platform_height->AsReal() : 0.0;
      end.takeoff_height_m = takeoff_height_m;
      end.landing_height_m = landing_height_m;
      ends.push_back(std::move(end));
    }
  }
  return ends;
}

DrawnWaypoint DrawnWaypoint::Validated(const Json& raw, std::span<const std::string> existing_names) {
  if (!raw.IsRecord()) Refuse("node: object expected");
  DrawnWaypoint waypoint;
  waypoint.name = StrippedTextOf(raw, "name");
  if (!waypoint.name.empty()) {
    waypoint.name = CheckedName(std::move(waypoint.name));
  } else {
    const std::string place = StrippedTextOf(raw, "place_name");
    waypoint.name = UniqueName(place.empty() ? std::string(kDefaultWaypointName) : place, existing_names);
  }
  waypoint.latitude_deg = RequiredRealOf(raw, "latitude", -90, 90);
  waypoint.longitude_deg = RequiredRealOf(raw, "longitude", -180, 180);
  const double altitude_m = FormReal(raw, "altitude_m", kRouteAltitudeRangeM.low, kRouteAltitudeRangeM.high)
                                .value_or(kDefaultRouteAltitudeM);
  const std::string reference = foundation::text::WordIn(LooseTextOf(raw, "altitude_reference"));
  if (reference != "agl" && reference != "msl" && !LooseTextOf(raw, "altitude_reference").empty())
    Refuse("altitude_reference: one of agl, msl");
  waypoint.above_sea_level = reference == "msl";
  waypoint.altitude_m = RoundToDigits(altitude_m, 3);
  waypoint.stamps = StampsOf(raw);
  return waypoint;
}

Json DrawnWaypoint::ToRecord() const {
  Json::Record record;
  record.Append("name", name);
  record.Append("latitude", latitude_deg);
  record.Append("longitude", longitude_deg);
  record.Append("altitude_m", altitude_m);
  record.Append("altitude_reference", above_sea_level ? "msl" : "agl");
  AppendStamps(record, stamps);
  return record;
}

DrawnLink DrawnLink::Validated(const Json& raw, const LinkableEnds& nodes, const LinkableEnds& fatos,
                               std::span<const LinkRecord> existing) {
  if (!raw.IsRecord()) Refuse("link: object expected");
  DrawnLink link;
  link.from = StrippedTextOf(raw, "from");
  link.to = StrippedTextOf(raw, "to");
  if (link.from.empty()) Refuse("from: required");
  if (link.to.empty()) Refuse("to: required");
  if (link.from == link.to) Refuse("to: must differ from from");
  const auto end = [&](const std::string& id, const char* key) -> const LinkableEnd& {
    const bool pad = IsFatoId(id);
    const LinkableEnd* const found = (pad ? fatos : nodes).Find(id);
    if (!found) Refuse(std::string(key) + (pad ? ": unknown FATO" : ": unknown node"));
    return *found;
  };
  const LinkableEnd& first = end(link.from, "from");
  const LinkableEnd& last = end(link.to, "to");
  if (IsFatoId(link.from) && IsFatoId(link.to)) Refuse("to: a route between two FATOs needs a waypoint between them");
  if (IsFatoId(link.from) && !TakesOff(first.role)) Refuse(kDoesNotTakeOff);
  if (IsFatoId(link.to) && !Lands(last.role)) Refuse(kDoesNotLand);
  const std::string own = LooseTextOf(raw, "id");
  const auto key = PairKey(link.from, link.to);
  for (const LinkRecord& other : existing)
    if (other.id != own && other.from && other.to && PairKey(*other.from, *other.to) == key)
      Refuse("to: these endpoints are already linked");
  const std::optional<RouteSegment> segment = RouteSegmentNamed(SegmentLetter(raw));
  if (!segment) Refuse("segment: one of C, F, G");
  link.segment = *segment;
  if (const auto fixed = FatoSegment(link.from, link.to); fixed && link.segment != *fixed)
    Refuse("segment: " + FatoSegmentRule(link.from, *fixed));
  if (link.segment == RouteSegment::kCruise)
    link.width_m = RoundToDigits(
        FormReal(raw, "width_m", kCorridorWidthRangeM.low, kCorridorWidthRangeM.high).value_or(kDefaultCorridorWidthM), 3);
  link.name = StrippedTextOf(raw, "name");
  if (link.name.empty()) link.name = first.name.value_or(link.from) + " → " + last.name.value_or(link.to);
  link.name = CheckedName(std::move(link.name));
  link.stamps = StampsOf(raw);
  return link;
}

Json DrawnLink::ToRecord() const {
  Json::Record record;
  record.Append("name", name);
  record.Append("from", from);
  record.Append("to", to);
  record.Append("width_m", OrNull(width_m));
  record.Append("segment", NameOf(segment));
  AppendStamps(record, stamps);
  return record;
}

std::optional<RouteSegment> FatoSegment(std::string_view from, std::string_view to) {
  if (IsFatoId(from)) return RouteSegment::kClimbOut;
  if (IsFatoId(to)) return RouteSegment::kDescent;
  return std::nullopt;
}

std::pair<std::string, std::string> PairKey(std::string_view from, std::string_view to) {
  if (!IsFatoId(from) && !IsFatoId(to) && to < from) std::swap(from, to);
  return {std::string(from), std::string(to)};
}

std::optional<std::string> LinkProblem(const Json& link, const OrderedMap<std::string, std::string>& roles) {
  const std::string from = link.TextIf("from").value_or(std::string());
  const std::string to = link.TextIf("to").value_or(std::string());
  const auto role_of = [&](const std::string& id) {
    const std::string* const role = roles.Find(id);
    return role ? std::string_view(*role) : std::string_view("both");
  };
  if (IsFatoId(from) && !TakesOff(role_of(from))) return kDoesNotTakeOff;
  if (IsFatoId(to) && !Lands(role_of(to))) return kDoesNotLand;
  const auto fixed = FatoSegment(from, to);
  const Json* const letter = link.Find("segment");
  if (fixed && (!letter || !letter->IsText() || RouteSegmentNamed(letter->AsText()) != fixed))
    return "segment: " + FatoSegmentRule(from, *fixed);
  return std::nullopt;
}

Json NetworkRecord(const Json::List& nodes, const Json::List& links, std::span<const Json> vertiports) {
  const std::vector<FatoEnd> fatos = FatoEnds(vertiports);
  std::unordered_set<std::string_view> places;
  OrderedMap<std::string, std::string> roles;
  Json::List pads;
  for (const Json& node : nodes) places.insert(node.At("id").AsText());
  for (const FatoEnd& fato : fatos) {
    places.insert(fato.id);
    roles.Set(fato.id, fato.role);
    pads.push_back(fato.ToRecord());
  }
  const auto there = [&](const Json& link, std::string_view key) {
    const Json* const end = link.Find(key);
    return end && end->IsText() && places.contains(end->AsText());
  };
  Json::List kept;
  std::int64_t problems = 0;
  for (const Json& link : links) {
    if (!there(link, "from") || !there(link, "to")) continue;
    Json item = link;
    if (auto problem = LinkProblem(link, roles)) item.Set("problem", std::move(*problem));
    problems += item.Contains("problem") ? 1 : 0;
    kept.push_back(std::move(item));
  }
  const std::size_t dropped = links.size() - kept.size();
  Json::Record network;
  network.Append("nodes", nodes);
  network.Append("fatos", std::move(pads));
  network.Append("links", std::move(kept));
  network.Append("dropped_links", dropped);
  network.Append("problem_links", problems);
  return network;
}

Json RouteNetworkOptions() {
  Json::List segments;
  Json::Record next, merged;
  for (const SegmentOption& option : kSegmentOptions) {
    Json::List parts;
    for (const std::string_view part : option.parts)
      if (!part.empty()) parts.emplace_back(part);
    segments.push_back(Json::Object({{"id", option.id},
                                     {"label", option.label},
                                     {"korean", option.korean},
                                     {"phase", option.phase},
                                     {"color", option.color},
                                     {"covers", option.covers},
                                     {"parts", std::move(parts)}}));
    next.Append(std::string(option.id), NameOf(option.next));
  }
  for (const MergedSegment& letter : kMergedSegments) merged.Append(std::string(letter.letter), NameOf(letter.segment));
  const std::string_view cruise = NameOf(RouteSegment::kCruise);
  return Json::Object({
      {"segments", std::move(segments)},
      {"next_segment", std::move(next)},
      {"altitude_references",
       Json::Array(
           {Json::Object({{"id", "agl"}, {"label", "지면 기준 (AGL)"}, {"description", "지점 아래 지면에서 잰 높이"}}),
            Json::Object({{"id", "msl"}, {"label", "절대 고도"}, {"description", "타원체 기준 절대 높이 (m)"}})})},
      {"defaults", Json::Object({{"altitude_m", kDefaultRouteAltitudeM},
                                 {"altitude_ft", kDefaultRouteAltitudeFt},
                                 {"altitude_reference", "agl"},
                                 {"width_m", kDefaultCorridorWidthM},
                                 {"fato_hover_m", kFatoHoverM},
                                 {"segment", cruise},
                                 {"corridor_segment", cruise}})},
      {"limits", Json::Object({{"width_m", Pair(kCorridorWidthRangeM.low, kCorridorWidthRangeM.high)},
                               {"altitude_m", Pair(kRouteAltitudeRangeM.low, kRouteAltitudeRangeM.high)},
                               {"name", kMaxNameLength}})},
      {"merged_segments", std::move(merged)},
      {"fato_segments",
       Json::Object({{"departure", NameOf(RouteSegment::kClimbOut)}, {"arrival", NameOf(RouteSegment::kDescent)}})},
      // What the vertiport owns at either end of a route, for the picture the editor draws: the deck taxi and the vertical
      // phase over the FATO.
      {"profile", Json::Object({{"A", "Ground Taxi"},
                                {"B", "Vertical Take-off (FATO)"},
                                {"J", "Vertical Landing (FATO)"},
                                {"K", "Ground Taxi"}})},
  });
}

}  // namespace aerodt::models
