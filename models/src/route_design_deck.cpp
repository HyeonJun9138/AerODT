// The deck of a vertiport as a study keeps it: read from any layout, checked, and its lines joined into a graph.
#include <array>
#include <cstdint>
#include <map>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/route_design.hpp"
#include "route_design_fields.hpp"

namespace aerodt::models {

using namespace route_design_fields;
using foundation::numeric::CompensatedSum;
using foundation::numeric::Distance;
using foundation::numeric::RoundToDigits;

namespace {

constexpr double kReachM = 10000.0;
constexpr std::size_t kMaxCorners = 512;
constexpr std::size_t kMaxNodes = 1000;
constexpr std::size_t kMaxEdges = 500;
constexpr std::size_t kMaxLinePoints = 256;

[[nodiscard]] EastNorth PointOf(const Json& given) {
  if (!given.IsList() || given.Size() != 2) Refuse("deck: east and north expected");
  const auto coordinate = [&](std::size_t at) { return RealOf(&given.At(at), "deck.coordinate", -kReachM, kReachM); };
  const double east_m = coordinate(0);
  return {east_m, coordinate(1)};
}

[[nodiscard]] std::vector<EastNorth> PointsOf(const Json* given, std::size_t limit) {
  if (!given || !given->IsList() || given->Size() < 1 || given->Size() > limit) Refuse("deck: invalid point list");
  std::vector<EastNorth> points;
  points.reserve(given->Size());
  for (const Json& point : given->AsList()) points.push_back(PointOf(point));
  return points;
}

[[nodiscard]] EastNorth SinglePoint(const Json* given) { return PointOf(given ? *given : Json()); }

[[nodiscard]] std::string_view NameOf(DeckNodeKind kind) {
  return kind == DeckNodeKind::kGate ? "gate" : kind == DeckNodeKind::kFato ? "fato" : "junction";
}
[[nodiscard]] std::optional<DeckNodeKind> NodeKindNamed(const Json* given) {
  if (!given || !given->IsText()) return std::nullopt;
  for (const DeckNodeKind kind : {DeckNodeKind::kGate, DeckNodeKind::kFato, DeckNodeKind::kJunction})
    if (given->AsText() == NameOf(kind)) return kind;
  return std::nullopt;
}

[[nodiscard]] Json PointRecord(const EastNorth& point) { return Json::Array({point.east_m, point.north_m}); }
[[nodiscard]] Json PointRecords(const std::vector<EastNorth>& points) {
  Json::List records;
  records.reserve(points.size());
  for (const EastNorth& point : points) records.push_back(PointRecord(point));
  return records;
}
[[nodiscard]] EastNorth StoredPoint(const Json& record) {
  return {record.At(std::size_t{0}).AsReal(), record.At(std::size_t{1}).AsReal()};
}
[[nodiscard]] std::vector<EastNorth> StoredPoints(const Json& records) {
  std::vector<EastNorth> points;
  points.reserve(records.Size());
  for (const Json& record : records.AsList()) points.push_back(StoredPoint(record));
  return points;
}

[[nodiscard]] double LengthOf(const std::vector<EastNorth>& line) {
  CompensatedSum length;
  for (std::size_t i = 1; i < line.size(); ++i)
    length.Add(Distance(std::array{line[i - 1].east_m, line[i - 1].north_m}, std::array{line[i].east_m, line[i].north_m}));
  return length.Value();
}

// The nodes of a deck by their ids and by where they are.
class Junctions {
 public:
  Junctions(std::vector<OutlinedNode>& nodes, const Json::List& edges) : nodes_(nodes) {
    for (const Json& edge : edges)
      for (const char* const key : {"from", "to"})
        if (const Json* const end = edge.Find(key); end && end->IsText()) reserved_.insert(end->AsText());
  }

  // The first of several with one id stays.
  void Add(OutlinedNode node) {
    if (!known_.insert(node.id).second) return;
    reserved_.insert(node.id);
    at_[Spot(node.position)].push_back(node.id);
    nodes_.push_back(std::move(node));
  }

  // The node an edge ends at. Old previews kept only the polylines. Their endpoints are rejoined at the compiler's millimetre
  // precision; crossings midway along a line stay apart.
  [[nodiscard]] std::string EndAt(const Json* given, const EastNorth& point) {
    std::string id;
    if (IsGiven(given)) {
      id = TextOf(given, "deck.edge.endpoint", kIdLimit);
    } else {
      if (const auto here = at_.find(Spot(point)); here != at_.end()) {
        if (here->second.size() > 1) Refuse("deck.edge: ambiguous endpoint without a node ID");
        return here->second.front();
      }
      do {
        id = "J" + std::to_string(++sequence_);
      } while (reserved_.contains(id));
    }
    Add({id, DeckNodeKind::kJunction, point});
    return id;
  }

 private:
  using Place = std::pair<double, double>;
  [[nodiscard]] static Place Spot(const EastNorth& point) {
    return {RoundToDigits(point.east_m, 3), RoundToDigits(point.north_m, 3)};
  }

  std::vector<OutlinedNode>& nodes_;
  std::unordered_set<std::string> known_;
  std::unordered_set<std::string> reserved_;  // every id that is named anywhere in the deck
  std::map<Place, std::vector<std::string>> at_;
  int sequence_{0};
};

}  // namespace

DeckOutline DeckOutline::Validated(const Json& layout) {
  const Json* const platform = layout.Find("platform");
  if (!platform || !platform->IsRecord()) Refuse("deck: platform expected");
  DeckOutline deck;
  const Json* const outline = platform->Find("outline_m");
  deck.corners = PointsOf(outline && outline->Truthy() ? outline : platform->Find("corners_m"), kMaxCorners);
  if (deck.corners.size() < 3) Refuse("deck: invalid outline");
  const auto pads = [&](const char* key, std::size_t limit) {
    std::vector<OutlinedPad> found;
    for (const Json& pad : ItemsOf(layout, key, std::string("deck.") + key, limit)) {
      OutlinedPad item;
      item.id = TextOf(pad.Find("id"), "deck.pad.id", kIdLimit);
      item.center = SinglePoint(pad.Find("center_m"));
      item.radius_m = RealOf(pad.Find("radius_m"), "deck.pad.radius_m", .01, 1000);
      found.push_back(std::move(item));
    }
    return found;
  };
  deck.fatos = pads("fatos", static_cast<std::size_t>(kMaxFatos));
  deck.gates = pads("gates", static_cast<std::size_t>(kMaxStudyStands));

  const Json::List& given_nodes = ItemsOf(layout, "nodes", "deck.nodes", kMaxNodes);
  std::vector<OutlinedNode> nodes;
  Names node_ids;
  for (const Json& given : given_nodes) {
    OutlinedNode node;
    node.id = IdentifierOf(given.Find("id"), "deck.node.id", node_ids);
    const auto kind = NodeKindNamed(given.Find("kind"));
    if (!kind) Refuse("deck.node.kind: gate, fato or junction expected");
    node.kind = *kind;
    node.position = SinglePoint(given.Find("position_m"));
    nodes.push_back(std::move(node));
  }
  const Json::List& given_edges = ItemsOf(layout, "edges", "deck.edges", kMaxEdges);
  Junctions junctions(deck.nodes, given_edges);
  for (OutlinedNode& node : nodes) junctions.Add(std::move(node));
  for (const OutlinedPad& pad : deck.fatos) junctions.Add({pad.id, DeckNodeKind::kFato, pad.center});
  for (const OutlinedPad& pad : deck.gates) junctions.Add({pad.id, DeckNodeKind::kGate, pad.center});

  std::unordered_set<std::string> named;
  for (const Json& given : given_edges)
    if (const Json* const id = given.Find("id"); id && id->IsText()) named.insert(id->AsText());
  Names seen;
  for (std::size_t i = 0; i < given_edges.size(); ++i) {
    const Json& given = given_edges[i];
    OutlinedEdge edge;
    edge.points = PointsOf(given.Find("points_m"), kMaxLinePoints);
    const Json* const direction = given.Find("direction");
    edge.one_way = direction && direction->IsText() && direction->AsText() == "forward";
    if (edge.points.size() < 2 || (direction && !edge.one_way && !(direction->IsText() && direction->AsText() == "both")))
      Refuse("deck.edge: a polyline and a valid direction expected");
    if (const Json* const id = given.Find("id"); IsGiven(id)) {
      edge.id = IdentifierOf(id, "deck.edge.id", seen);
    } else {
      std::size_t number = i + 1;
      const auto name = [&] { return "E" + std::to_string(number); };
      while (named.contains(name()) || seen.contains(name())) ++number;
      edge.id = name();
      seen.insert(edge.id);
    }
    edge.from = junctions.EndAt(given.Find("from"), edge.points.front());
    edge.to = junctions.EndAt(given.Find("to"), edge.points.back());
    edge.length_m = RealOf(given.Find("length_m"), "deck.edge.length_m", 0, 100000, LengthOf(edge.points));
    edge.width_m = RealOf(given.Find("width_m"), "deck.edge.width_m", .01, 1000);
    deck.edges.push_back(std::move(edge));
  }
  return deck;
}

DeckOutline DeckOutline::FromRecord(const Json& record) {
  DeckOutline deck;
  // Where pads are is asked of a deck that has nothing but pads, too.
  if (const Json* const platform = record.Find("platform")) deck.corners = StoredPoints(platform->At("corners_m"));
  const auto pads = [&](const char* key) {
    std::vector<OutlinedPad> found;
    if (const Json* const stored = record.Find(key))
      for (const Json& pad : stored->AsList())
        found.push_back({pad.At("id").AsText(), StoredPoint(pad.At("center_m")), pad.RealOr("radius_m", 0.0)});
    return found;
  };
  deck.fatos = pads("fatos");
  deck.gates = pads("gates");
  if (const Json* const stored = record.Find("edges"))
    for (const Json& edge : stored->AsList())
      deck.edges.push_back({edge.At("id").AsText(), edge.At("from").AsText(), edge.At("to").AsText(),
                            edge.TextOr("direction", "both") == "forward", StoredPoints(edge.At("points_m")),
                            edge.At("length_m").AsReal(), edge.At("width_m").AsReal()});
  if (const Json* const stored = record.Find("nodes"))
    for (const Json& node : stored->AsList())
      deck.nodes.push_back({node.At("id").AsText(), NodeKindNamed(node.Find("kind")).value_or(DeckNodeKind::kJunction),
                            StoredPoint(node.At("position_m"))});
  return deck;
}

Json DeckOutline::ToRecord() const {
  const auto pads = [](const std::vector<OutlinedPad>& items) {
    Json::List records;
    for (const OutlinedPad& pad : items)
      records.push_back(Json::Object({{"id", pad.id}, {"center_m", PointRecord(pad.center)}, {"radius_m", pad.radius_m}}));
    return records;
  };
  Json::List edge_records, node_records;
  for (const OutlinedEdge& edge : edges)
    edge_records.push_back(Json::Object({{"id", edge.id},
                                         {"from", edge.from},
                                         {"to", edge.to},
                                         {"direction", edge.one_way ? "forward" : "both"},
                                         {"points_m", PointRecords(edge.points)},
                                         {"length_m", edge.length_m},
                                         {"width_m", edge.width_m}}));
  for (const OutlinedNode& node : nodes)
    node_records.push_back(
        Json::Object({{"id", node.id}, {"kind", NameOf(node.kind)}, {"position_m", PointRecord(node.position)}}));
  Json::Record record;
  record.Append("platform", Json::Object({{"corners_m", PointRecords(corners)}}));
  record.Append("fatos", pads(fatos));
  record.Append("gates", pads(gates));
  record.Append("edges", std::move(edge_records));
  record.Append("nodes", std::move(node_records));
  return record;
}

}  // namespace aerodt::models
