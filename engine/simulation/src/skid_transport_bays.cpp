// Where the robots of a deck wait.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <iterator>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/skid_transport.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "deck_line.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;

namespace deck_line {

GroundPoint Unit(double heading_deg) { return {std::cos(Radians(heading_deg)), std::sin(Radians(heading_deg))}; }

GroundPoint Moved(const GroundPoint& point, const GroundPoint& along, double metres) {
  return {point.north_m + along.north_m * metres, point.east_m + along.east_m * metres};
}

GroundPoint Between(const GroundPoint& a, const GroundPoint& b, double share) {
  return {a.north_m + (b.north_m - a.north_m) * share, a.east_m + (b.east_m - a.east_m) * share};
}

double Metres(const GroundPoint& a, const GroundPoint& b) { return Hypot(a.north_m - b.north_m, a.east_m - b.east_m); }

double Bearing(const GroundPoint& from, const GroundPoint& to) {
  return FloorModulo(Degrees(std::atan2(to.east_m - from.east_m, to.north_m - from.north_m)), 360.0);
}

std::vector<double> MarksOf(const std::vector<GroundPoint>& line) {
  std::vector<double> marks{0.0};
  marks.reserve(line.size());
  for (std::size_t i = 1; i < line.size(); ++i) marks.push_back(marks.back() + Metres(line[i - 1], line[i]));
  return marks;
}

GroundPoint PointAt(const std::vector<GroundPoint>& line, const std::vector<double>& marks_m, double metres) {
  if (line.size() < 2) throw foundation::numeric::ZeroDivision("float division by zero");
  const auto after = std::upper_bound(marks_m.begin(), marks_m.end(), metres) - marks_m.begin();
  const std::size_t i = std::min(line.size() - 2, static_cast<std::size_t>(std::max<std::ptrdiff_t>(0, after - 1)));
  return Between(line[i], line[i + 1], Quotient(metres - marks_m[i], marks_m[i + 1] - marks_m[i]));
}

}  // namespace deck_line

namespace {

using deck_line::Bearing;
using deck_line::MarksOf;
using deck_line::Metres;
using deck_line::Moved;
using deck_line::NodeAt;
using deck_line::Pocket;
using deck_line::Unit;
using models::EastNorth;

struct Leg {
  GroundPoint from;
  GroundPoint to;
};

[[nodiscard]] GroundPoint OnDeck(const CarrierDeck& deck, const EastNorth& place) {
  return {deck.origin.north_m + place.north_m, deck.origin.east_m + place.east_m};
}

// A ring's legs, the last one back to the first point.
[[nodiscard]] std::vector<Leg> LegsRound(const CarrierDeck& deck, const std::vector<EastNorth>& ring) {
  std::vector<Leg> legs;
  legs.reserve(ring.size());
  for (std::size_t i = 0; i < ring.size(); ++i) legs.push_back({OnDeck(deck, ring[i]), OnDeck(deck, ring[(i + 1) % ring.size()])});
  return legs;
}

[[nodiscard]] bool Inside(const GroundPoint& p, const std::vector<Leg>& ring) {
  bool inside = false;
  for (const auto& [a, b] : ring) {
    inside ^= (a.north_m > p.north_m) != (b.north_m > p.north_m) &&
              p.east_m < a.east_m + (b.east_m - a.east_m) * (p.north_m - a.north_m) / (b.north_m - a.north_m);
  }
  return inside;
}

[[nodiscard]] double Gap(const GroundPoint& p, const GroundPoint& a, const GroundPoint& b) {
  const double n = b.north_m - a.north_m;
  const double e = b.east_m - a.east_m;
  const double along = ((p.north_m - a.north_m) * n + (p.east_m - a.east_m) * e) / MaxOf(1e-10, n * n + e * e);
  const double t = MaxOf(0.0, MinOf(1.0, along));
  return Metres(p, {a.north_m + t * n, a.east_m + t * e});
}

[[nodiscard]] std::vector<GroundPoint> CentresOf(const CarrierDeck& deck, const std::vector<models::DeckPlace>& places) {
  std::vector<GroundPoint> centres;
  centres.reserve(places.size());
  for (const models::DeckPlace& place : places) centres.push_back(OnDeck(deck, *place.center));
  return centres;
}

struct Neighbour {
  GroundPoint bay;
  GroundPoint join;
};

// What the search for a pocket keeps clear of, in the port's own frame.
struct Surroundings {
  std::vector<Leg> border;
  std::vector<Leg> centrelines;
  std::vector<GroundPoint> stands;  // and pads
  std::vector<GroundPoint> furniture;

  explicit Surroundings(const CarrierDeck& deck)
      : border(LegsRound(deck, deck.ground.outline.empty() ? deck.ground.corners : deck.ground.outline)) {
    if (border.empty()) return;  // nothing is looked for on a deck without an edge
    for (const models::DeckTaxiway& taxiway : deck.ground.taxiways) {
      for (std::size_t i = 1; i < taxiway.points.size(); ++i) {
        centrelines.push_back({OnDeck(deck, taxiway.points[i - 1]), OnDeck(deck, taxiway.points[i])});
      }
    }
    stands = CentresOf(deck, deck.ground.gates);
    const std::vector<GroundPoint> pads = CentresOf(deck, *deck.ground.fatos);
    stands.insert(stands.end(), pads.begin(), pads.end());
    furniture = CentresOf(deck, deck.ground.chargers);
    const std::vector<GroundPoint> points = CentresOf(deck, deck.ground.boarding_points);
    furniture.insert(furniture.end(), points.begin(), points.end());
  }

  [[nodiscard]] bool Refuses(const GroundPoint& p, const GroundPoint& join, const std::vector<Neighbour>& neighbours) const {
    if (!Inside(p, border)) return true;
    const auto close = [&p](const Leg& leg) { return Gap(p, leg.from, leg.to) < 3.6; };
    if (std::any_of(border.begin(), border.end(), close)) return true;
    if (std::any_of(furniture.begin(), furniture.end(), [&p](const GroundPoint& f) { return Metres(p, f) < 5.5; })) return true;
    // Do not park across another robot's exit or behind a parked aircraft.
    for (const GroundPoint& stand : stands) {
      if (Gap(stand, p, join) < MinOf(12.51, Metres(stand, join) - .01)) return true;
    }
    return std::any_of(neighbours.begin(), neighbours.end(), [&](const Neighbour& other) {
      return Gap(other.bay, p, join) < 11.0 || Gap(p, other.bay, other.join) < 11.0;
    });
  }

  // The distance to the nearest stand, pad or taxiway.
  [[nodiscard]] double Margin(const GroundPoint& p) const {
    std::optional<double> least;
    const auto consider = [&least](double metres) { least = least ? MinOf(*least, metres) : metres; };
    for (const GroundPoint& stand : stands) consider(Metres(p, stand));
    for (const Leg& leg : centrelines) consider(Gap(p, leg.from, leg.to));
    return *least;  // there is a stand, or there would be no robot
  }
};

// Prefer a recessed space clear of every taxi centreline, including the return spur.
[[nodiscard]] std::optional<GroundPoint> RecessedPocket(const GroundPoint& join, const Surroundings& deck,
                                                        const std::vector<Neighbour>& neighbours) {
  if (deck.border.empty()) return std::nullopt;
  std::optional<GroundPoint> best;
  double score = -1.0;
  for (const double radius : {13.0, 15.0, 18.0, 22.0, 10.0, 8.0}) {
    for (int angle = 0; angle < 360; angle += 15) {
      const GroundPoint p = Moved(join, Unit(angle), radius);
      if (deck.Refuses(p, join, neighbours)) continue;
      const double margin = deck.Margin(p);
      if (margin > score) {
        best = p;
        score = margin;
      }
      if (score >= 12.6) return best;
    }
  }
  return best;
}

}  // namespace

namespace deck_line {

GroundPoint NodeAt(const CarrierDeck& deck, std::string_view id) {
  const auto& nodes = deck.taxiways.Nodes();
  const auto found = std::lower_bound(nodes.begin(), nodes.end(), id,
                                      [](const models::TaxiwayGraph::Node& node, std::string_view name) { return node.id < name; });
  if (found == nodes.end() || found->id != id) throw foundation::records::MissingField(std::string(id));
  return OnDeck(deck, *found->position);
}

Pocket PocketBeside(const std::vector<GroundPoint>& line, const std::vector<double>& marks_m, const CarrierDeck& deck) {
  const GroundPoint& gate = line.front();
  const GroundPoint axis = Unit(Bearing(gate, PointAt(line, marks_m, MinOf(marks_m.back(), 9.0))));
  const GroundPoint normal{-axis.east_m, axis.north_m};
  const std::vector<Leg> outline = LegsRound(deck, deck.ground.outline);
  struct Obstacle {
    GroundPoint point;
    double radius_m;
  };
  std::vector<Obstacle> obstacles;
  const auto add = [&](const std::vector<models::DeckPlace>& places) {
    for (const models::DeckPlace& place : places) obstacles.push_back({OnDeck(deck, *place.center), place.radius_m.value_or(3.0)});
  };
  add(deck.ground.chargers);
  add(deck.ground.boarding_points);
  add(deck.ground.gates);
  if (deck.ground.fatos) add(*deck.ground.fatos);

  std::optional<Pocket> best;
  double widest = 0.0;
  for (const double along : {10.0, 11.5, 9.0}) {
    for (const double side : {1.0, -1.0}) {
      for (const double gap : {8.0, 9.5, 7.0}) {
        const GroundPoint pocket = Moved(Moved(gate, axis, along), normal, gap * side);
        const auto on_platform = [&](const GroundPoint& direction) {
          return Inside(Moved(pocket, direction, -3.0), outline) && Inside(Moved(pocket, direction, 3.0), outline);
        };
        if (!outline.empty() && !(on_platform(axis) && on_platform(normal))) continue;
        std::optional<double> edge;
        for (const Obstacle& other : obstacles) {
          const double room = Metres(pocket, other.point) - other.radius_m;
          edge = edge ? MinOf(*edge, room) : room;
        }
        const double room = MinOf(3.0, edge.value_or(5.0));
        if (!best || room > widest) {
          best = Pocket{pocket, MinOf(along, marks_m.back() * .45)};
          widest = room;
        }
      }
    }
  }
  if (!best) throw std::invalid_argument("스키드 이송 장비 대기 위치를 확인하세요.");
  return *best;
}

}  // namespace deck_line

CarrierHomes CarrierBays(std::string_view vertiport_id, const CarrierDeck& deck) {
  CarrierHomes bays;
  const std::vector<models::DeckPlace>& gates = deck.ground.gates;
  if (gates.empty()) return bays;
  const std::int64_t count = models::CarrierCount(gates.size(), deck.ground.carrier_count);
  const auto last = static_cast<std::int64_t>(gates.size()) - 1;
  std::optional<Surroundings> surroundings;  // a deck whose stands have no taxiway needs none, nor the lists it is made of
  std::vector<Neighbour> neighbours;
  for (std::int64_t index = 0; index < count; ++index) {
    const std::int64_t place = count > 1 ? foundation::numeric::RoundToInteger(static_cast<double>(index * last) / static_cast<double>(count - 1))
                                         : last / 2;
    const std::string& gate = *gates[static_cast<std::size_t>(place)].id;
    const auto link = std::find_if(deck.ground.taxiways.begin(), deck.ground.taxiways.end(), [&gate](const models::DeckTaxiway& way) {
      return *way.from == gate || *way.to == gate;
    });
    if (link == deck.ground.taxiways.end()) continue;
    const std::string& join = *link->from == gate ? *link->to : *link->from;
    const std::vector<GroundPoint> line{NodeAt(deck, gate), NodeAt(deck, join)};
    if (!surroundings) surroundings.emplace(deck);
    std::optional<GroundPoint> pocket = RecessedPocket(line[1], *surroundings, neighbours);
    if (!pocket) pocket = deck_line::PocketBeside(line, MarksOf(line), deck).point_m;
    neighbours.push_back({*pocket, line[1]});
    char number[24];
    std::snprintf(number, sizeof number, "-K%02lld", static_cast<long long>(index + 1));
    bays.Set(std::string(vertiport_id) + number, CarrierHome{*pocket, join, Bearing(line[0], line[1])});
  }
  return bays;
}

}  // namespace aerodt::engine::simulation
