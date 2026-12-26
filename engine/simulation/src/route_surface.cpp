#include "aerodt/engine/simulation/route_surface.hpp"

#include <algorithm>
#include <array>
#include <unordered_set>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MinOf;

namespace {

// Older network records give stand counts without a surface drawing.
constexpr double kRepresentativeTaxiM = 30;
constexpr double kRepresentativeClearM = 12;

[[nodiscard]] double Between(const models::EastNorth& a, const models::EastNorth& b) {
  return foundation::numeric::Distance(std::array{a.east_m, a.north_m}, std::array{b.east_m, b.north_m});
}

}  // namespace

std::string_view NameOf(SurfaceModel model) {
  static constexpr std::array<std::string_view, 3> kNames{"representative", "generated", "saved"};
  return kNames[static_cast<std::size_t>(model)];
}

std::vector<std::string> StandNames(const models::StudyVertiport& port) {
  std::vector<std::string> names;
  const auto count = static_cast<std::size_t>(std::max(port.stands, 0));
  if (port.deck) {
    for (std::size_t i = 0; i < std::min(count, port.deck->gates.size()); ++i) names.push_back(port.deck->gates[i].id);
  } else {
    for (std::size_t i = 0; i < count; ++i) names.push_back("G" + std::to_string(i + 1));
  }
  return names;
}

TaxiSurface::TaxiSurface(const models::StudyVertiport& port, double speed_mps)
    : speed_mps_(speed_mps), single_pad_(port.fatos.size() == 1) {
  if (!port.deck) {
    // Represent the transfer as 30 m on one shared lane at this facility.
    TimedTaxi& taxi = representative_.emplace();
    taxi.duration_s = kRepresentativeTaxiM / speed_mps;
    taxi.clear_s = kRepresentativeClearM / speed_mps;
    taxi.claims.push_back(
        {&calendars_.emplace_back(), 0.0, taxi.duration_s + taxi.clear_s, 0, 0.0, WaitReason::kGroundTaxi});
    return;
  }
  model_ = port.deck_saved ? SurfaceModel::kSaved : SurfaceModel::kGenerated;
  const models::DeckOutline& deck = *port.deck;
  double narrowest_m = kRepresentativeClearM;
  if (!deck.gates.empty()) {
    narrowest_m = 2 * deck.gates.front().radius_m;
    for (const models::OutlinedPad& gate : deck.gates) narrowest_m = MinOf(narrowest_m, 2 * gate.radius_m);
  }
  clearance_s_ = narrowest_m / speed_mps;

  std::unordered_set<std::string> pads;
  for (const auto* const kind : {&deck.fatos, &deck.gates})
    for (const models::OutlinedPad& pad : *kind) pads.insert(pad.id);
  for (const models::OutlinedNode& node : deck.nodes) network_.AddPoint(node.id, pads.contains(node.id));
  struct Segment {
    std::size_t edge;
    Part part;
  };
  std::vector<Segment> segments;
  const auto name_of = [&](const Segment& segment) -> const std::string& { return deck.edges[segment.edge].id; };
  edges_.resize(deck.edges.size());
  for (std::size_t number = 0; number < deck.edges.size(); ++number) {
    const models::OutlinedEdge& edge = deck.edges[number];
    const auto from = network_.Find(edge.from), to = network_.Find(edge.to);
    if (!from || !to) continue;
    foundation::numeric::CompensatedSum length_m;
    for (std::size_t i = 1; i < edge.points.size(); ++i) {
      const double part_m = Between(edge.points[i - 1], edge.points[i]);
      length_m.Add(part_m);
      segments.push_back({number, {edge.points[i - 1], edge.points[i], part_m / speed_mps, {}}});
    }
    network_.AddWay(*from, {*to, edge.id, length_m.Value()});
    if (!edge.one_way) network_.AddWay(*to, {*from, edge.id, length_m.Value()});
    edges_[number] = {edge.from, {}, &calendars_.emplace_back()};
    edge_index_[edge.id] = number;
  }
  const auto corner = [](const models::EastNorth& at) { return models::DeckPoint{at.east_m, at.north_m}; };
  for (std::size_t i = 0; i < segments.size(); ++i) {
    for (std::size_t j = i + 1; j < segments.size(); ++j) {
      Part &one = segments[i].part, &other = segments[j].part;
      if (name_of(segments[i]) == name_of(segments[j]) ||
          !models::LinksMeet(corner(one.from), corner(one.to), corner(other.from), corner(other.to)))
        continue;
      ReservationCalendar* const conflict = &calendars_.emplace_back();
      one.conflicts.push_back(conflict);
      other.conflicts.push_back(conflict);
    }
  }
  for (Segment& segment : segments) edges_[segment.edge].parts.push_back(std::move(segment.part));
}

const TimedTaxi* TaxiSurface::Path(const std::string& start, const std::string& end) {
  if (representative_) return &*representative_;
  const auto [known, is_new] = paths_.try_emplace({start, end});
  if (is_new) known->second = WorkOut(start, end);
  return known->second ? &*known->second : nullptr;
}

std::optional<TimedTaxi> TaxiSurface::WorkOut(const std::string& start, const std::string& end) const {
  if (!network_.Find(start) || !network_.Find(end)) return std::nullopt;
  const auto route = network_.Path(start, end);
  if (!route || route->empty()) return std::nullopt;
  TimedTaxi taxi;
  double at_s = 0.0;
  const auto take = [&](const Part& part, const models::EastNorth& from, const models::EastNorth& to) {
    if (taxi.points.empty()) taxi.points.push_back(from);
    taxi.points.push_back(to);
    for (ReservationCalendar* const conflict : part.conflicts)
      taxi.claims.push_back({conflict, at_s, part.duration_s + clearance_s_, 0, 0.0, WaitReason::kGroundTaxi});
    at_s += part.duration_s;
  };
  for (const models::TaxiLeg& leg : *route) {
    const Edge& edge = edges_[edge_index_.at(leg.link)];
    taxi.claims.push_back({edge.lane, at_s, leg.length_m / speed_mps_ + clearance_s_, 0, 0.0, WaitReason::kGroundTaxi});
    if (leg.from == edge.start) {
      for (const Part& part : edge.parts) take(part, part.from, part.to);
    } else {
      for (auto part = edge.parts.rbegin(); part != edge.parts.rend(); ++part) take(*part, part->to, part->from);
    }
  }
  taxi.duration_s = at_s;
  taxi.clear_s = MinOf(at_s, clearance_s_);
  return taxi;
}

}  // namespace aerodt::engine::simulation
