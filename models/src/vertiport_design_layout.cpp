// The deck of a design as the map draws a vertiport.

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <unordered_map>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/vertiport_design.hpp"

namespace aerodt::models {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;

namespace {

constexpr const char* kStudioNote =
    "Drawn in the vertiport studio; service, edge and lighting placed by the generator's rules. Display only.";
constexpr double kLoungeGapM = 0.3;  // between two lounges

[[nodiscard]] double SegmentDistance(const DeckPoint& p, const DeckPoint& a, const DeckPoint& b) {
  const double dx = b.x_m - a.x_m;
  const double dy = b.y_m - a.y_m;
  const double length = dx * dx + dy * dy;
  const double t = length <= 1e-12 ? 0.0 : MaxOf(0.0, MinOf(1.0, ((p.x_m - a.x_m) * dx + (p.y_m - a.y_m) * dy) / length));
  return Hypot(p.x_m - a.x_m - t * dx, p.y_m - a.y_m - t * dy);
}

[[nodiscard]] bool Inside(const DeckPoint& p, std::span<const DeckPoint> ring) {
  bool inside = false;
  for (std::size_t i = 0; i < ring.size(); ++i) {
    const DeckPoint& a = ring[i];
    const DeckPoint& b = ring[i == 0 ? ring.size() - 1 : i - 1];
    if ((a.y_m > p.y_m) != (b.y_m > p.y_m) && p.x_m < (b.x_m - a.x_m) * (p.y_m - a.y_m) / (b.y_m - a.y_m) + a.x_m)
      inside = !inside;
  }
  return inside;
}

[[nodiscard]] double Turn(const DeckPoint& p, const DeckPoint& q, const DeckPoint& r) {
  return (q.x_m - p.x_m) * (r.y_m - p.y_m) - (q.y_m - p.y_m) * (r.x_m - p.x_m);
}

[[nodiscard]] bool SegmentsCross(const DeckPoint& a, const DeckPoint& b, const DeckPoint& c, const DeckPoint& d) {
  return Turn(a, b, c) * Turn(a, b, d) < 0 && Turn(c, d, a) * Turn(c, d, b) < 0;
}

struct Circle {
  DeckPoint at;
  double radius_m;
};
struct Segment {
  DeckPoint from;
  DeckPoint to;
};
using LoungeRing = std::array<DeckPoint, 4>;

// What a lounge may not stand on.
struct Occupied {
  std::vector<Circle> pads;
  std::vector<Segment> taxiways;
  double taxiway_half_m{};
  std::vector<LoungeRing> lounges;  // the ones that are kept

  [[nodiscard]] bool Blocks(const LoungeRing& ring, std::span<const StandService> service, std::size_t own,
                            double cabinet_radius_m) const {
    const auto near = [&](const DeckPoint& a, const DeckPoint& b, double clearance) {
      return RingReaches(ring, a, b, clearance);
    };
    if (std::any_of(pads.begin(), pads.end(), [&](const Circle& pad) { return near(pad.at, pad.at, pad.radius_m); }))
      return true;
    if (std::any_of(taxiways.begin(), taxiways.end(),
                    [&](const Segment& way) { return near(way.from, way.to, taxiway_half_m); }))
      return true;
    for (std::size_t i = 0; i < service.size(); ++i)
      if (i != own && near(service[i].cabinet, service[i].cabinet, cabinet_radius_m)) return true;
    return std::any_of(lounges.begin(), lounges.end(), [&](const LoungeRing& other) {
      return std::any_of(ring.begin(), ring.end(), [&](const DeckPoint& p) { return RingReaches(other, p, p, kLoungeGapM); }) ||
             std::any_of(other.begin(), other.end(), [&](const DeckPoint& p) { return Inside(p, ring); });
    });
  }
};

}  // namespace

bool RingReaches(std::span<const DeckPoint> ring, const DeckPoint& a, const DeckPoint& b, double clearance_m) {
  if (ring.empty()) throw std::invalid_argument("a ring without corners reaches nothing");
  if (Inside(a, ring) || Inside(b, ring)) return true;
  double nearest = SegmentDistance(ring[0], a, b);
  for (std::size_t i = 0; i < ring.size(); ++i) {
    const DeckPoint& p = ring[i];
    const DeckPoint& q = ring[i + 1 < ring.size() ? i + 1 : 0];
    if (SegmentsCross(a, b, p, q)) return true;
    nearest = MinOf(MinOf(MinOf(nearest, SegmentDistance(p, a, b)), SegmentDistance(a, p, q)), SegmentDistance(b, p, q));
  }
  return nearest < clearance_m;
}

bool LinksMeet(const DeckPoint& a, const DeckPoint& b, const DeckPoint& c, const DeckPoint& d) {
  const auto apart = [](double a0, double b0, double c0, double d0) {
    return MaxOf(a0, b0) < MinOf(c0, d0) || MaxOf(c0, d0) < MinOf(a0, b0);
  };
  if (apart(a.x_m, b.x_m, c.x_m, d.x_m) || apart(a.y_m, b.y_m, c.y_m, d.y_m)) return false;
  const auto side = [](const DeckPoint& p, const DeckPoint& q, const DeckPoint& r) {
    const double cross = Turn(p, q, r);
    return cross > 1e-8 ? 1 : cross < -1e-8 ? -1 : 0;
  };
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

GeneratedLayout LayoutOf(const VertiportDesign& design) {
  const DeckDimensions dims = design.Dimensions();
  const std::vector<DesignPoint> points = design.Points();
  std::unordered_map<std::string_view, std::size_t> located;
  for (std::size_t i = 0; i < points.size(); ++i) located.emplace(points[i].id, i);
  struct Joined {
    const DesignPoint* from;
    const DesignPoint* to;
  };
  std::vector<Joined> joined;
  for (const DesignLink& link : design.links) joined.push_back({&points[located.at(link.from)], &points[located.at(link.to)]});

  // The service side of each stand: away from the points it is linked to.
  std::vector<StandService> service;
  for (const DesignStand& stand : design.stands) {
    DeckPoint away;
    for (const auto& [from, to] : joined) {
      if (from->id != stand.id && to->id != stand.id) continue;
      const DeckPoint& other = from->id == stand.id ? to->at : from->at;
      const double dx = stand.at.x_m - other.x_m;
      const double dy = stand.at.y_m - other.y_m;
      const double length = Hypot(dx, dy);
      if (length > 1e-9) {
        away.x_m += dx / length;
        away.y_m += dy / length;
      }
    }
    const double length = Hypot(away.x_m, away.y_m);
    away = length > 1e-6 ? DeckPoint{away.x_m / length, away.y_m / length} : DeckPoint{0.0, -1.0};
    service.push_back({stand.id,
                       stand.at,
                       "C" + std::to_string(service.size() + 1),
                       {stand.at.x_m + away.x_m * dims.charger_offset_m, stand.at.y_m + away.y_m * dims.charger_offset_m}});
  }
  std::vector<BoardingDesign> boarding = BoardingPointsFor(service, dims);

  Occupied occupied;
  occupied.taxiway_half_m = dims.taxiway_width_m / 2;
  for (const DesignFato& fato : design.fatos) occupied.pads.push_back({fato.at, dims.fato_radius_m + dims.safety_margin_m});
  for (const DesignStand& stand : design.stands) occupied.pads.push_back({stand.at, dims.gate_radius_m});
  for (const auto& [from, to] : joined) occupied.taxiways.push_back({from->at, to->at});
  for (std::size_t i = 0; i < boarding.size(); ++i) {
    if (!design.stands[i].charger) boarding[i].charger.reset();
    const LoungeRing ring = boarding[i].lounge->Corners();
    if (occupied.Blocks(ring, service, i, dims.charger_radius_m))
      boarding[i].lounge.reset();
    else
      occupied.lounges.push_back(ring);
  }

  // The deck: as drawn, grown for the cabinets, shelters and lounges, with the name strip along the far side.
  DeckRectangle box = BoundsOf(design);
  const double margin = dims.platform_margin_m;
  const double middle = (box.min_x + box.max_x) / 2;
  const auto hold = [&](const DeckPoint& at, double radius) {
    box = {MinOf(box.min_x, at.x_m - radius - margin), MaxOf(box.max_x, at.x_m + radius + margin),
           MinOf(box.min_y, at.y_m - radius - margin), MaxOf(box.max_y, at.y_m + radius + margin)};
  };
  for (std::size_t i = 0; i < service.size(); ++i)
    if (design.stands[i].charger) hold(service[i].cabinet, dims.charger_radius_m);
  for (const BoardingDesign& point : boarding) hold(point.at, kBoardingRadiusM);
  for (const BoardingDesign& point : boarding)
    if (point.lounge)
      for (const DeckPoint& corner : point.lounge->Corners()) hold(corner, kLoungeEdgeM);
  // Grown evenly about the drawn deck's middle, as the generator grows its decks, so the name stays centred.
  const double reach = MaxOf(box.max_x - middle, middle - box.min_x);
  box.min_x = middle - reach;
  box.max_x = middle + reach;
  const double name_height = MaxOf(4.0, RoundToDigits(0.4 * dims.vehicle_d_m, 2));
  const double strip = name_height + 2 * 1.5;
  const DeckPoint name_middle{(box.min_x + box.max_x) / 2, box.max_y + strip / 2};
  box.max_y += strip;

  const DeckPlacement place;
  GeneratedLayout layout;
  layout.pattern = "studio";
  layout.pattern_label = "직접 그린 배치";
  layout.carrier_count = design.carrier_count;
  layout.frame = DeckFrame{0.0, 0.0, std::nullopt, 0.0};
  layout.dimensions = dims;
  DeckPlatform platform;
  for (const DeckPoint& corner : box.Corners()) platform.corners.push_back(place(corner));
  platform.height_m = design.deck_height_m;
  platform.size = {RoundToDigits(box.max_x - box.min_x, 3), RoundToDigits(box.max_y - box.min_y, 3)};
  layout.name_area = DeckNameArea{place(name_middle), RoundToDigits(box.max_x - box.min_x - 2 * margin, 3),
                                  RoundToDigits(name_height, 3), RoundToDigits(strip, 3)};
  for (const DesignFato& fato : design.fatos)
    layout.fatos.push_back({fato.id, fato.role, place(fato.at), "center", dims.fato_radius_m, dims.tlof_radius_m,
                            RoundToDigits(dims.fato_radius_m + dims.safety_margin_m, 2)});
  for (std::size_t i = 0; i < service.size(); ++i) {
    layout.gates.push_back({service[i].gate, place(service[i].stand), dims.gate_radius_m});
    if (design.stands[i].charger)
      layout.chargers.push_back(
          {service[i].charger, service[i].gate, place(service[i].cabinet), RoundToDigits(dims.charger_radius_m, 2)});
  }
  for (const DesignPoint& point : points) {
    const DeckNodeKind kind = point.kind == DesignPoint::Kind::kFato    ? DeckNodeKind::kFato
                              : point.kind == DesignPoint::Kind::kStand ? DeckNodeKind::kGate
                                                                        : DeckNodeKind::kJunction;
    layout.nodes.push_back({point.id, kind, place(point.at), std::nullopt});
  }
  for (std::size_t i = 0; i < joined.size(); ++i) {
    const DesignPoint& from = *joined[i].from;
    const DesignPoint& to = *joined[i].to;
    const auto ends_at = [&](DesignPoint::Kind kind) { return from.kind == kind || to.kind == kind; };
    const char* const kind = ends_at(DesignPoint::Kind::kStand)  ? "stand"
                             : ends_at(DesignPoint::Kind::kFato) ? "fato"
                                                                 : "spine";
    layout.edges.push_back({design.links[i].id,
                            from.id,
                            to.id,
                            kind,
                            RoundToDigits(Hypot(to.at.x_m - from.at.x_m, to.at.y_m - from.at.y_m), 3),
                            dims.taxiway_width_m,
                            {place(from.at), place(to.at)},
                            std::nullopt});
  }
  layout.barrier.emplace();
  for (const std::vector<DeckPoint>& run : StraightRail(box)) {
    std::vector<EastNorth>& placed = layout.barrier->runs.emplace_back();
    for (const DeckPoint& point : run) placed.push_back(place(point));
  }
  layout.beacon = place(name_middle);
  for (const BoardingDesign& point : boarding) layout.boarding_points.push_back(PlacedBoarding(point, place));
  layout.bounds = DeckBounds{place({box.min_x, box.min_y}), place({box.max_x, box.max_y})};
  layout.note = kStudioNote;
  layout.terminal = StoreyUnder(platform.corners, layout.boarding_points, platform.height_m, 0.0);
  layout.platform = std::move(platform);
  return layout;
}

std::optional<TerminalStorey> PassengerStoreyOf(const GeneratedLayout& drawn) {
  if (drawn.terminal) return drawn.terminal;
  if (!drawn.platform) throw foundation::records::MissingField("platform");
  return StoreyUnder(drawn.platform->corners, drawn.boarding_points, kTerminalStoreyM + 1.0, 0.0);
}

}  // namespace aerodt::models
