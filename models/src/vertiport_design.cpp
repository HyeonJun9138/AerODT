#include "aerodt/models/vertiport_design.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <queue>
#include <set>
#include <stdexcept>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::models {

using foundation::numeric::Degrees;
using foundation::numeric::FixedText;
using foundation::numeric::FloorModulo;
using foundation::numeric::GeneralText;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::SumOf;
using foundation::records::Json;
using foundation::records::MissingField;
using foundation::records::OrNull;

namespace {

constexpr double kExtentM = 2000.0;
constexpr double kDefaultDesignSizeM = 12.0;
constexpr std::size_t kIdMaxLength = 12;
constexpr std::size_t kNameMaxLength = 80;
constexpr const char* kDirections[] = {"both", "forward"};

[[noreturn]] void Refuse(std::string reason) { throw std::invalid_argument(std::move(reason)); }

[[nodiscard]] double NumberOf(const Json* given, const std::string& field, double low, double high,
                              std::optional<double> otherwise = std::nullopt) {
  if (!given || given->IsNull()) {
    if (!otherwise) Refuse(field + ": required");
    return *otherwise;
  }
  if (!given->IsNumber() || !std::isfinite(given->AsReal())) Refuse(field + ": number expected");
  const double value = given->AsReal();
  if (!(low <= value && value <= high)) Refuse(field + ": must be between " + GeneralText(low) + " and " + GeneralText(high));
  return value;
}

[[nodiscard]] DeckPoint PlaceOf(const Json& item, const std::string& field) {
  const double x = RoundToDigits(NumberOf(item.Find("x"), field + ".x", -kExtentM, kExtentM), 2);
  const double y = RoundToDigits(NumberOf(item.Find("y"), field + ".y", -kExtentM, kExtentM), 2);
  return {x, y};
}

[[nodiscard]] double BearingIn(const Json& item, const char* key, const std::string& field) {
  return RoundToDigits(FloorModulo(NumberOf(item.Find(key), field + "." + key, -360, 360, 0.0), 360.0), 1);
}

[[nodiscard]] bool IsIdentifier(const std::string& text) {
  if (text.empty() || foundation::text::CharacterCount(text) > kIdMaxLength) return false;
  bool has_letter = false;
  for (std::size_t at = 0; at < text.size();) {
    const char32_t character = foundation::text::NextCharacter(text, at);
    if (character == U'_') continue;
    if (!foundation::text::IsLetterOrNumber(character)) return false;
    has_letter = true;
  }
  return has_letter;
}

using Names = std::unordered_set<std::string>;

[[nodiscard]] std::string IdentifierOf(const Json& item, const std::string& field, Names& seen) {
  const Json* const given = item.Find("id");
  if (!given || !given->IsText() || !IsIdentifier(given->AsText())) Refuse(field + ".id: 1-12 letters or digits expected");
  if (!seen.insert(given->AsText()).second) Refuse(field + ".id: '" + given->AsText() + "' is used twice");
  return given->AsText();
}

[[nodiscard]] const Json::List& ItemsOf(const Json& raw, const char* field, std::size_t limit) {
  static const Json::List kNone;
  const Json* const given = raw.Find(field);
  if (!given || given->IsNull()) return kNone;
  if (!given->IsList() ||
      !std::all_of(given->AsList().begin(), given->AsList().end(), [](const Json& item) { return item.IsRecord(); }))
    Refuse(std::string(field) + ": list of objects expected");
  if (given->Size() > limit) Refuse(std::string(field) + ": 0 to " + std::to_string(limit) + " items expected");
  return given->AsList();
}

// The option whose name was given, or the first one when nothing was.
template <typename Options, typename NameIn>
[[nodiscard]] std::size_t ChoiceOf(const Json* given, const std::string& field, const Options& options, NameIn&& name_of,
                                   std::size_t otherwise) {
  if (!given) return otherwise;
  std::string names;
  for (std::size_t i = 0; i < std::size(options); ++i) {
    const std::string_view name = name_of(options[i]);
    if (given->IsText() && given->AsText() == name) return i;
    if (i > 0) names += ", ";
    names += name;
  }
  Refuse(field + ": one of " + names);
}

[[nodiscard]] double Between(const DeckPoint& a, const DeckPoint& b) { return Hypot(b.x_m - a.x_m, b.y_m - a.y_m); }

[[nodiscard]] double BearingTo(const DeckPoint& from, const DeckPoint& to) {
  return FloorModulo(Degrees(std::atan2(to.x_m - from.x_m, to.y_m - from.y_m)), 360.0);
}

[[nodiscard]] double AngleBetween(double a, double b) { return std::abs(FloorModulo(a - b + 180, 360.0) - 180); }

[[nodiscard]] bool Lands(const DesignFato& fato) { return fato.role == PadRole::kLanding || fato.role == PadRole::kBoth; }
[[nodiscard]] bool TakesOff(const DesignFato& fato) { return fato.role == PadRole::kTakeoff || fato.role == PadRole::kBoth; }

struct Pad {
  const std::string* id;
  DeckPoint at;
  double radius_m;
};
// The FATOs, then the stands.
[[nodiscard]] std::vector<Pad> PadsOf(const VertiportDesign& design, const DeckDimensions& size) {
  std::vector<Pad> pads;
  for (const DesignFato& fato : design.fatos) pads.push_back({&fato.id, fato.at, size.fato_radius_m});
  for (const DesignStand& stand : design.stands) pads.push_back({&stand.id, stand.at, size.gate_radius_m});
  return pads;
}

// Whether a flight from (or to) the pad on this bearing passes low over the other one.
[[nodiscard]] bool PassesOver(const DeckPoint& pad, double bearing_deg, const DeckPoint& other, double reach_m) {
  return Hypot(other.x_m - pad.x_m, other.y_m - pad.y_m) <= reach_m &&
         AngleBetween(BearingTo(pad, other), bearing_deg) <= kFlightSectorDeg;
}

}  // namespace

const std::array<DeckStyleOption, 3>& DeckStyleOptions() {
  static constexpr std::array<DeckStyleOption, 3> kStyles{{
      {DeckStyle::kGround, "ground", "지상형", 1.0},
      {DeckStyle::kElevated, "elevated", "고가형", 12.0},
      {DeckStyle::kRooftop, "rooftop", "옥상형", 40.0},
  }};
  return kStyles;
}

const char* NameOf(DesignPoint::Kind kind) {
  constexpr const char* kNames[] = {"fato", "stand", "node"};
  return kNames[static_cast<std::size_t>(kind)];
}

// ------------------------------------------------------------------------------------------------ the design

VertiportDesign VertiportDesign::Validated(const Json& raw) {
  if (!raw.IsRecord()) Refuse("design: object expected");
  VertiportDesign design;
  const Json* const name = raw.Find("name");
  if (name && !name->IsText()) Refuse("name: 1-80 characters expected");
  design.name = foundation::text::Stripped(name ? std::string_view(name->AsText()) : kDefaultDesignName);
  if (design.name.empty() || foundation::text::CharacterCount(design.name) > kNameMaxLength)
    Refuse("name: 1-80 characters expected");
  const DeckStyleOption& style = DeckStyleOptions()[ChoiceOf(
      raw.Find("style"), "style", DeckStyleOptions(), [](const auto& option) { return option.id; }, 0)];
  design.style = style.style;

  Names seen;
  const auto each = [&](const char* list, std::size_t limit, auto&& read) {
    std::size_t index = 0;
    for (const Json& item : ItemsOf(raw, list, limit)) read(item, std::string(list) + "[" + std::to_string(index++) + "]");
  };
  each("fatos", kMaxDesignFatos, [&](const Json& item, const std::string& field) {
    constexpr std::size_t kBoth = 2;
    DesignFato fato;
    fato.role =
        kPadRoles[ChoiceOf(item.Find("role"), field + ".role", kPadRoles, [](PadRole role) { return NameOf(role); }, kBoth)];
    fato.id = IdentifierOf(item, field, seen);
    fato.at = PlaceOf(item, field);
    fato.approach_deg = BearingIn(item, "approach_deg", field);
    fato.departure_deg = BearingIn(item, "departure_deg", field);
    design.fatos.push_back(std::move(fato));
  });
  each("stands", kMaxDesignStands, [&](const Json& item, const std::string& field) {
    const Json* const charger = item.Find("charger");
    if (charger && !charger->IsBool()) Refuse(field + ".charger: true or false expected");
    DesignStand stand;
    stand.charger = !charger || charger->AsBool();
    stand.id = IdentifierOf(item, field, seen);
    stand.at = PlaceOf(item, field);
    design.stands.push_back(std::move(stand));
  });
  each("nodes", kMaxDesignNodes, [&](const Json& item, const std::string& field) {
    DesignNode node;
    node.id = IdentifierOf(item, field, seen);
    node.at = PlaceOf(item, field);
    design.nodes.push_back(std::move(node));
  });
  Names link_ids;
  std::set<std::pair<std::string, std::string>> pairs;
  each("links", kMaxDesignLinks, [&](const Json& item, const std::string& field) {
    DesignLink link;
    for (const auto& [key, end] : {std::pair{"from", &link.from}, std::pair{"to", &link.to}}) {
      const Json* const given = item.Find(key);
      if (!given || !given->IsText() || !seen.contains(given->AsText()))
        Refuse(field + ": from and to must name a FATO, stand or node");
      *end = given->AsText();
    }
    if (link.from == link.to) Refuse(field + ": a link joins two different points");
    if (!pairs.insert(std::minmax(link.from, link.to)).second)
      Refuse(field + ": " + link.from + " and " + link.to + " are already linked");
    link.both_ways = ChoiceOf(
                         item.Find("direction"), field + ".direction", kDirections,
                         [](const char* id) { return std::string_view(id); }, 0) == 0;
    link.id = IdentifierOf(item, field, link_ids);
    design.links.push_back(std::move(link));
  });
  design.vehicle_d_m =
      NumberOf(raw.Find("vehicle_d_m"), "vehicle_d_m", kVehicleDRangeM.low, kVehicleDRangeM.high, kDefaultDesignSizeM);
  design.deck_height_m = NumberOf(raw.Find("deck_height_m"), "deck_height_m", kPlatformHeightRangeM.low,
                                  kPlatformHeightRangeM.high, style.deck_height_m);
  if (const Json* const carriers = raw.Find("carrier_count"); carriers && !carriers->IsNull())
    design.carrier_count = CarrierCount(static_cast<int>(design.stands.size()), *carriers);
  for (const auto& [key, field] :
       {std::pair{"id", &design.id}, {"created_at", &design.created_at}, {"updated_at", &design.updated_at}})
    if (const Json* const text = raw.Find(key); text && text->IsText()) *field = text->AsText();
  return design;
}

VertiportDesign VertiportDesign::FromRecord(const Json& record) {
  VertiportDesign design;
  const auto text = [&](const char* key, std::string otherwise) { return record.TextIf(key).value_or(std::move(otherwise)); };
  const auto at = [](const Json& item) { return DeckPoint{item.RealIf("x").value_or(0.0), item.RealIf("y").value_or(0.0)}; };
  const auto each = [&](const char* list, auto&& read) {
    if (const Json* const items = record.Find(list); items && items->Truthy())
      for (const Json& item : items->AsList()) read(item);
  };
  design.name = text("name", design.name);
  for (const DeckStyleOption& option : DeckStyleOptions())
    if (text("style", "") == option.id) design.style = option.style;
  design.vehicle_d_m = record.RealIf("vehicle_d_m").value_or(design.vehicle_d_m);
  design.deck_height_m = record.RealIf("deck_height_m").value_or(design.deck_height_m);
  each("fatos", [&](const Json& item) {
    design.fatos.push_back({item.At("id").AsText(), at(item),
                            PadRoleNamed(item.TextIf("role").value_or("")).value_or(PadRole::kNone),
                            item.RealIf("approach_deg").value_or(0.0), item.RealIf("departure_deg").value_or(0.0)});
  });
  each("stands",
       [&](const Json& item) { design.stands.push_back({item.At("id").AsText(), at(item), item.BoolOr("charger", true)}); });
  each("nodes", [&](const Json& item) { design.nodes.push_back({item.At("id").AsText(), at(item)}); });
  each("links", [&](const Json& item) {
    design.links.push_back({item.TextIf("id").value_or(""), item.At("from").AsText(), item.At("to").AsText(),
                            item.TextIf("direction").value_or("both") == "both"});
  });
  if (const auto carriers = record.IntegerIf("carrier_count")) design.carrier_count = static_cast<int>(*carriers);
  design.id = record.TextIf("id");
  design.created_at = record.TextIf("created_at");
  design.updated_at = record.TextIf("updated_at");
  return design;
}

Json VertiportDesign::ToRecord() const {
  const auto each = [](const auto& items, auto&& write) {
    Json::List records;
    records.reserve(items.size());
    for (const auto& item : items) records.push_back(write(item));
    return records;
  };
  Json::Record record;
  record.Append("schema_version", kDesignSchemaVersion);
  record.Append("name", name);
  record.Append("style", DeckStyleOptions()[static_cast<std::size_t>(style)].id);
  record.Append("vehicle_d_m", vehicle_d_m);
  record.Append("deck_height_m", deck_height_m);
  record.Append("fatos", each(fatos, [](const DesignFato& fato) {
                  return Json::Object({{"id", fato.id},
                                       {"x", fato.at.x_m},
                                       {"y", fato.at.y_m},
                                       {"role", NameOf(fato.role)},
                                       {"approach_deg", fato.approach_deg},
                                       {"departure_deg", fato.departure_deg}});
                }));
  record.Append("stands", each(stands, [](const DesignStand& stand) {
                  return Json::Object({{"id", stand.id}, {"x", stand.at.x_m}, {"y", stand.at.y_m}, {"charger", stand.charger}});
                }));
  record.Append("nodes", each(nodes, [](const DesignNode& node) {
                  return Json::Object({{"id", node.id}, {"x", node.at.x_m}, {"y", node.at.y_m}});
                }));
  record.Append(
      "links", each(links, [](const DesignLink& link) {
        return Json::Object(
            {{"id", link.id}, {"from", link.from}, {"to", link.to}, {"direction", kDirections[link.both_ways ? 0 : 1]}});
      }));
  if (carrier_count) record.Append("carrier_count", *carrier_count);
  if (id) record.Append("id", *id);
  if (created_at) record.Append("created_at", *created_at);
  if (updated_at) record.Append("updated_at", *updated_at);
  return record;
}

std::vector<DesignPoint> VertiportDesign::Points() const {
  std::vector<DesignPoint> points;
  points.reserve(fatos.size() + stands.size() + nodes.size());
  for (const DesignFato& fato : fatos) points.push_back({fato.id, DesignPoint::Kind::kFato, fato.at});
  for (const DesignStand& stand : stands) points.push_back({stand.id, DesignPoint::Kind::kStand, stand.at});
  for (const DesignNode& node : nodes) points.push_back({node.id, DesignPoint::Kind::kNode, node.at});
  return points;
}

// ------------------------------------------------------------------------------------------- the taxi network

TaxiNetwork::TaxiNetwork(const VertiportDesign& design) {
  const std::vector<DesignPoint> points = design.Points();
  for (const DesignPoint& point : points) AddPoint(point.id, point.kind != DesignPoint::Kind::kNode);
  const auto end = [&](const std::string& id) {
    const auto found = Find(id);
    if (!found) throw MissingField(id);
    return *found;
  };
  for (const DesignLink& link : design.links) {
    const std::size_t from = end(link.from);
    const std::size_t to = end(link.to);
    const double length = Between(points[from].at, points[to].at);
    AddWay(from, {to, link.id, length});
    if (link.both_ways) AddWay(to, {from, link.id, length});
  }
}

std::size_t TaxiNetwork::AddPoint(std::string id, bool is_pad) {
  const auto [known, added] = index_.try_emplace(id, points_.size());
  if (added) points_.push_back({std::move(id), is_pad, {}});
  return known->second;
}

std::optional<std::size_t> TaxiNetwork::Find(const std::string& id) const {
  const auto found = index_.find(id);
  return found == index_.end() ? std::nullopt : std::optional(found->second);
}

std::optional<std::vector<TaxiLeg>> TaxiNetwork::Path(const std::string& start_id, const std::string& goal_id) const {
  constexpr double kInfinite = std::numeric_limits<double>::infinity();
  if (start_id == goal_id) return std::nullopt;
  const std::optional<std::size_t> start = Find(start_id);
  if (!start) throw MissingField(start_id);
  const std::optional<std::size_t> goal = Find(goal_id);
  struct Reached {
    double distance_m;
    std::size_t point;
  };
  struct Step {
    std::size_t from;
    const Way* way;
  };
  // The nearest first; of two as near, the one whose name comes first.
  const auto later = [this](const Reached& a, const Reached& b) {
    return a.distance_m != b.distance_m ? a.distance_m > b.distance_m : points_[a.point].id > points_[b.point].id;
  };
  std::priority_queue<Reached, std::vector<Reached>, decltype(later)> queue(later);
  std::vector<double> best(points_.size(), kInfinite);
  std::vector<std::optional<Step>> previous(points_.size());
  best[*start] = 0.0;
  queue.push({0.0, *start});
  while (!queue.empty()) {
    const auto [distance, here] = queue.top();
    queue.pop();
    if (here == goal) break;
    if (distance > best[here] || (here != *start && points_[here].is_pad)) continue;
    for (const Way& way : points_[here].ways) {
      const double candidate = distance + way.length_m;
      if (!(candidate < best[way.to] - 1e-9)) continue;
      best[way.to] = candidate;
      previous[way.to] = Step{here, &way};
      queue.push({candidate, way.to});
    }
  }
  if (!goal || !previous[*goal]) return std::nullopt;
  std::vector<TaxiLeg> path;
  for (std::size_t here = *goal; here != *start;) {
    const Step& step = *previous[here];
    path.push_back({step.way->link, points_[step.from].id, points_[here].id, step.way->length_m});
    here = step.from;
  }
  std::reverse(path.begin(), path.end());
  return path;
}

std::vector<bool> TaxiNetwork::ReachedFrom(std::size_t start) const {
  std::vector<bool> reached(points_.size());
  std::vector<std::size_t> open{start};
  while (!open.empty()) {
    const std::size_t here = open.back();
    open.pop_back();
    if (here != start && points_[here].is_pad) continue;
    for (const Way& way : points_[here].ways) {
      if (way.to == start || reached[way.to]) continue;
      reached[way.to] = true;
      open.push_back(way.to);
    }
  }
  return reached;
}

// ----------------------------------------------------------------------------------------------- the checks

DeckRectangle BoundsOf(const VertiportDesign& design, std::optional<double> margin_m) {
  const DeckDimensions size = design.Dimensions();
  const double margin = margin_m.value_or(size.platform_margin_m);
  std::optional<DeckRectangle> box;
  const auto hold = [&](const DeckPoint& at, double radius) {
    const DeckRectangle own{at.x_m - radius, at.x_m + radius, at.y_m - radius, at.y_m + radius};
    if (!box) box = own;
    *box = {MinOf(box->min_x, own.min_x), MaxOf(box->max_x, own.max_x), MinOf(box->min_y, own.min_y),
            MaxOf(box->max_y, own.max_y)};
  };
  for (const DesignFato& fato : design.fatos) hold(fato.at, size.safety_margin_m + size.fato_radius_m);
  for (const DesignStand& stand : design.stands) hold(stand.at, size.gate_radius_m);
  for (const DesignNode& node : design.nodes) hold(node.at, size.taxiway_width_m / 2);
  if (!box) return {-30.0, 30.0, -30.0, 30.0};
  return {RoundToDigits(box->min_x - margin, 2), RoundToDigits(box->max_x + margin, 2), RoundToDigits(box->min_y - margin, 2),
          RoundToDigits(box->max_y + margin, 2)};
}

std::vector<DesignFinding> CheckDesign(const VertiportDesign& design) {
  const DeckDimensions size = design.Dimensions();
  const auto& fatos = design.fatos;
  const auto& stands = design.stands;
  std::vector<DesignFinding> found;
  const auto error = [&](const char* code, std::string message) { found.push_back({true, code, std::move(message), {}}); };
  const auto warning = [&](const char* code, std::string message, const std::string& first, const std::string& second) {
    found.push_back({false, code, std::move(message), {first, second}});
  };
  if (std::none_of(fatos.begin(), fatos.end(), &Lands)) error("no_landing_fato", "착륙할 수 있는 FATO가 없습니다");
  if (std::none_of(fatos.begin(), fatos.end(), &TakesOff)) error("no_takeoff_fato", "이륙할 수 있는 FATO가 없습니다");
  if (stands.empty()) error("no_stand", "주기장이 없습니다");
  const std::vector<Pad> pads = PadsOf(design, size);
  for (std::size_t i = 0; i < pads.size(); ++i) {
    for (std::size_t k = i + 1; k < pads.size(); ++k) {
      const Pad& first = pads[i];
      const Pad& second = pads[k];
      const double gap = Hypot(first.at.x_m - second.at.x_m, first.at.y_m - second.at.y_m) - first.radius_m - second.radius_m;
      if (gap < -0.01)
        warning("pads_overlap", *first.id + "와 " + *second.id + "가 " + FixedText(-gap, 1) + " m 겹칩니다", *first.id,
                *second.id);
    }
  }

  const TaxiNetwork network(design);  // its points are the FATOs, then the stands, then the nodes
  std::vector<std::vector<bool>> from_stand;
  for (std::size_t s = 0; s < stands.size(); ++s) from_stand.push_back(network.ReachedFrom(fatos.size() + s));
  bool usable_in = false;
  bool usable_out = false;
  for (std::size_t f = 0; f < fatos.size(); ++f) {
    if (Lands(fatos[f])) {
      const std::vector<bool> reached = network.ReachedFrom(f);
      for (std::size_t s = 0; s < stands.size(); ++s) {
        if (reached[fatos.size() + s])
          usable_in = true;
        else
          warning("no_taxi_in", fatos[f].id + "에서 " + stands[s].id + "로 가는 길이 없습니다", fatos[f].id, stands[s].id);
      }
    }
    if (TakesOff(fatos[f])) {
      for (std::size_t s = 0; s < stands.size(); ++s) {
        if (from_stand[s][f])
          usable_out = true;
        else
          warning("no_taxi_out", stands[s].id + "에서 " + fatos[f].id + "로 가는 길이 없습니다", stands[s].id, fatos[f].id);
      }
    }
  }
  const double reach = kFlightSectorReachD * design.vehicle_d_m;
  for (std::size_t f = 0; f < fatos.size(); ++f) {
    const DesignFato& fato = fatos[f];
    const auto leg = [&](const char* label, double bearing) {
      for (std::size_t k = 0; k < pads.size(); ++k)
        if (k != f && PassesOver(fato.at, bearing, pads[k].at, reach))
          warning("flight_path_over_pad", fato.id + " " + label + " 경로가 " + *pads[k].id + " 위를 지납니다", fato.id,
                  *pads[k].id);
    };
    if (Lands(fato)) leg("진입", fato.approach_deg);
    if (TakesOff(fato)) leg("출발", fato.departure_deg);
  }
  if (!stands.empty() && !fatos.empty() && !(usable_in && usable_out))
    error("deck_not_connected", "FATO와 주기장을 오가는 길이 없습니다. 링크로 이어 주세요");
  return found;
}

// ----------------------------------------------------------------------------------- from a generated layout

namespace {

[[nodiscard]] VertiportDesign FromParts(const GeneratedLayout& layout, const Json& name, const Json& carriers) {
  const double heading = layout.frame ? layout.frame->heading_deg : 0.0;
  const auto local = [&](const EastNorth& point) {
    const EastNorth level = heading != 0 ? Rotated({point.east_m, point.north_m}, -heading) : point;
    return DeckPoint{RoundToDigits(level.east_m, 2), RoundToDigits(level.north_m, 2)};
  };
  const auto count = static_cast<double>(std::max<std::size_t>(1, layout.gates.size()));
  const DeckPoint centre{SumOf(layout.gates, [&](const DeckGate& gate) { return local(gate.center).x_m; }) / count,
                         SumOf(layout.gates, [&](const DeckGate& gate) { return local(gate.center).y_m; }) / count};
  VertiportDesign design;
  for (const DeckFato& fato : layout.fatos) {
    const DeckPoint at = local(fato.center);
    // Arrivals and departures default to the side facing away from the stands.
    const double outward = RoundToDigits(BearingTo(centre, at), 1);
    design.fatos.push_back({fato.id, at, fato.role, outward, outward});
  }
  for (const DeckGate& gate : layout.gates) {
    const bool charged = std::any_of(layout.chargers.begin(), layout.chargers.end(),
                                     [&](const DeckCharger& charger) { return charger.gate == gate.id; });
    design.stands.push_back({gate.id, local(gate.center), charged});
  }
  for (const DeckNode& node : layout.nodes)
    if (node.kind == DeckNodeKind::kJunction) design.nodes.push_back({node.id, local(node.position)});
  for (const DeckEdge& edge : layout.edges) design.links.push_back({edge.id, edge.from, edge.to, true});
  design.deck_height_m = layout.platform ? layout.platform->height_m : DeckStyleOptions()[0].deck_height_m;
  design.style = design.deck_height_m >= 25  ? DeckStyle::kRooftop
                 : design.deck_height_m >= 5 ? DeckStyle::kElevated
                                             : DeckStyle::kGround;
  if (!layout.dimensions) throw MissingField("dimensions");
  design.vehicle_d_m = layout.dimensions->vehicle_d_m;
  Json record = design.ToRecord();
  record.Set("name", name);
  record.Set("carrier_count", carriers);
  return VertiportDesign::Validated(record);
}

}  // namespace

VertiportDesign DesignFromLayout(const GeneratedLayout& layout, std::string_view name) {
  return FromParts(layout, name, OrNull(layout.carrier_count));
}

VertiportDesign DesignFromLayoutRecord(const Json& record, const Json& name) {
  const auto place = [](const Json& item, const char* key) {
    const Json& point = item.At(key);
    return EastNorth{point.At(0).AsReal(), point.At(1).AsReal()};
  };
  const auto id = [](const Json& item, const char* key = "id") { return item.At(key).AsText(); };
  GeneratedLayout layout;
  if (const Json* const frame = record.Find("frame")) layout.frame.emplace().heading_deg = frame->RealOr("heading_deg", 0.0);
  for (const Json& gate : record.At("gates").AsList()) layout.gates.push_back({id(gate), place(gate, "center_m"), 0.0});
  for (const Json& fato : record.At("fatos").AsList()) {
    DeckFato& read = layout.fatos.emplace_back();
    read.id = id(fato);
    read.center = place(fato, "center_m");
    read.role = PadRoleNamed(id(fato, "role")).value_or(PadRole::kNone);
  }
  if (const Json* const chargers = record.Find("chargers"))
    for (const Json& charger : chargers->AsList()) layout.chargers.push_back({"", id(charger, "gate"), {}, 0.0});
  for (const Json& node : record.At("nodes").AsList())
    if (id(node, "kind") == "junction")
      layout.nodes.push_back({id(node), DeckNodeKind::kJunction, place(node, "position_m"), std::nullopt});
  for (const Json& edge : record.At("edges").AsList()) {
    DeckEdge& read = layout.edges.emplace_back();
    read.id = id(edge);
    read.from = id(edge, "from");
    read.to = id(edge, "to");
  }
  if (const Json* const platform = record.Find("platform"))
    layout.platform.emplace().height_m = platform->RealOr("height_m", DeckStyleOptions()[0].deck_height_m);
  layout.dimensions.emplace().vehicle_d_m = record.At("dimensions").At("vehicle_d_m").AsReal();
  return FromParts(layout, name, record.Get("carrier_count"));
}

VertiportDesign WithClearBearings(VertiportDesign design) {
  const double reach = kFlightSectorReachD * design.vehicle_d_m;
  const std::vector<Pad> pads = PadsOf(design, design.Dimensions());
  for (std::size_t f = 0; f < design.fatos.size(); ++f) {
    DesignFato& fato = design.fatos[f];
    const auto clear = [&](double bearing) {
      for (std::size_t k = 0; k < pads.size(); ++k)
        if (k != f && PassesOver(fato.at, bearing, pads[k].at, reach)) return false;
      return true;
    };
    const auto turned = [&](double bearing) {
      if (clear(bearing)) return bearing;
      for (int step = 5; step <= 180; step += 5)
        for (const double other : {bearing + step, bearing - step})
          if (const double candidate = FloorModulo(other, 360.0); clear(candidate)) return RoundToDigits(candidate, 1);
      return bearing;
    };
    fato.approach_deg = turned(fato.approach_deg);
    fato.departure_deg = turned(fato.departure_deg);
  }
  return VertiportDesign::Validated(design.ToRecord());
}

VertiportDesign DesignFromTemplate(const Json& request) {
  const Json fatos = request.Get("fatos", 1);
  if (!fatos.IsInteger()) Refuse("fatos: whole number expected");
  const Json name = request.Get("name", kDefaultDesignName);
  // One more than there may be is refused as any larger number is.
  const std::int64_t count = std::clamp<std::int64_t>(fatos.AsInteger(), 0, kMaxFatos + 1);
  const Json::List pads(static_cast<std::size_t>(count), Json::Object({{"role", "both"}}));
  const VertiportDefinition definition = VertiportDefinition::Validated(Json::Object({
      {"name", name},
      {"latitude", 0.0},
      {"longitude", 0.0},
      {"heading_deg", 0.0},
      {"pattern", request.Get("pattern", "row")},
      {"gates", request.Get("stands", 4)},
      {"vehicle_d_m", request.Get("vehicle_d_m", kDefaultDesignSizeM)},
      {"fatos", pads},
  }));
  return FromParts(GenerateLayout(definition), name, Json());
}

Json DesignOptions() {
  Json::List styles, roles;
  for (const DeckStyleOption& style : DeckStyleOptions())
    styles.push_back(Json::Object({{"id", style.id}, {"label", style.label}, {"deck_height_m", style.deck_height_m}}));
  for (const PadRole role : kPadRoles) roles.emplace_back(NameOf(role));
  const auto range = [](const AllowedRange& allowed) { return Json::Array({allowed.low, allowed.high}); };
  const Json options = DefinitionOptions();
  return Json::Object({
      {"schema_version", kDesignSchemaVersion},
      {"styles", std::move(styles)},
      {"fato_roles", std::move(roles)},
      {"link_directions", Json::Array({kDirections[0], kDirections[1]})},
      {"patterns", options.At("patterns")},
      {"vehicle_classes", options.At("vehicle_classes")},
      {"limits", Json::Object({{"fatos", kMaxDesignFatos},
                               {"stands", kMaxDesignStands},
                               {"nodes", kMaxDesignNodes},
                               {"links", kMaxDesignLinks},
                               {"template_stands", kMaxGates},
                               {"vehicle_d_m", range(kVehicleDRangeM)},
                               {"deck_height_m", range(kPlatformHeightRangeM)}})},
      {"flight_sector_deg", kFlightSectorDeg},
  });
}

}  // namespace aerodt::models
