#include "aerodt/models/generated_layout.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "generated_layout_design.hpp"

namespace aerodt::models {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::SumOf;
using foundation::records::Json;

namespace {

constexpr const char* kLayoutNote =
    "Generated ground layout with representative dimensions derived from the design aircraft D-value; not a surveyed or "
    "certified vertiport design.";

// A circle that has to lie on the platform.
struct Extent {
  DeckPoint at;
  double radius_m{};
};

[[nodiscard]] DeckRectangle BoxRound(std::span<const Extent> extents, double margin_m) {
  DeckRectangle box{extents[0].at.x_m - extents[0].radius_m, extents[0].at.x_m + extents[0].radius_m,
                    extents[0].at.y_m - extents[0].radius_m, extents[0].at.y_m + extents[0].radius_m};
  for (const Extent& extent : extents) {
    box.min_x = MinOf(box.min_x, extent.at.x_m - extent.radius_m);
    box.max_x = MaxOf(box.max_x, extent.at.x_m + extent.radius_m);
    box.min_y = MinOf(box.min_y, extent.at.y_m - extent.radius_m);
    box.max_y = MaxOf(box.max_y, extent.at.y_m + extent.radius_m);
  }
  return {box.min_x - margin_m, box.max_x + margin_m, box.min_y - margin_m, box.max_y + margin_m};
}

// ------------------------------------------------------------------------------------------- the storey below

[[nodiscard]] FloorPoint RoundedPoint(double east, double north) { return {RoundToDigits(east, 3), RoundToDigits(north, 3)}; }

// A convex outline set in by `inset_m`, edge by edge.
//
// Exact for a convex ring: every edge is moved along its own inward normal and consecutive edges are intersected again. Scaling
// towards the centroid would be shorter and wrong -- on a 188 x 134 m deck it sets the long sides in much further than the
// short ones, and the overhang is a constant.
[[nodiscard]] std::vector<FloorPoint> InsetConvex(const std::vector<FloorPoint>& corners, double inset_m) {
  const std::size_t count = corners.size();
  if (count < 3) return corners;
  foundation::numeric::CompensatedSum area;
  for (std::size_t i = 0; i < count; ++i) {
    const FloorPoint& next = corners[(i + 1) % count];
    area.Add(corners[i][0] * next[1] - next[0] * corners[i][1]);
  }
  const double turn = area.Value() > 0 ? 1.0 : -1.0;
  struct Edge {
    double nx{}, ny{}, offset{};
  };
  std::vector<Edge> edges;
  edges.reserve(count);
  for (std::size_t i = 0; i < count; ++i) {
    const auto [x0, y0] = corners[i];
    const auto [x1, y1] = corners[(i + 1) % count];
    const double dx = x1 - x0;
    const double dy = y1 - y0;
    const double length = Hypot(dx, dy);
    if (length < 1e-9) return corners;
    // Inward normal for this winding, and the offset line through it.
    const double nx = -dy / length * turn;
    const double ny = dx / length * turn;
    edges.push_back({nx, ny, nx * (x0 + nx * inset_m) + ny * (y0 + ny * inset_m)});
  }
  std::vector<FloorPoint> ring;
  ring.reserve(count);
  for (std::size_t i = 0; i < count; ++i) {
    const Edge& a = edges[i == 0 ? count - 1 : i - 1];
    const Edge& b = edges[i];
    const double determinant = a.nx * b.ny - b.nx * a.ny;
    if (std::abs(determinant) < 1e-9) return corners;
    ring.push_back(
        RoundedPoint((a.offset * b.ny - b.offset * a.ny) / determinant, (a.nx * b.offset - b.nx * a.offset) / determinant));
  }
  return ring;
}

}  // namespace

std::optional<TerminalStorey> StoreyUnder(std::span<const EastNorth> corners,
                                          std::span<const DeckBoardingPoint> boarding_points, double platform_height_m,
                                          double heading_deg) {
  if (platform_height_m < kTerminalStoreyM + 0.6) return std::nullopt;
  std::vector<FloorPoint> edge;
  edge.reserve(corners.size());
  for (const EastNorth& corner : corners) edge.push_back({corner.east_m, corner.north_m});
  TerminalStorey storey;
  storey.outline_m = InsetConvex(edge, kTerminalInsetM);
  const auto count = static_cast<double>(storey.outline_m.size());
  const FloorPoint middle{SumOf(storey.outline_m, [](const FloorPoint& point) { return point[0]; }) / count,
                          SumOf(storey.outline_m, [](const FloorPoint& point) { return point[1]; }) / count};
  std::vector<TerminalCore> stairs;
  for (const DeckBoardingPoint& point : boarding_points) {
    const FloorPoint center{point.center.east_m, point.center.north_m};
    if (!RingContains(storey.outline_m, center)) continue;
    // You step *out* of a stair, not into the shaft you just used. Both landings are put clear of the core's own footprint,
    // along the line from the middle of the floor through it: inward below, outward above. Landing inside it would put a person
    // back on the way they came and send them up and down for ever.
    const double span = Hypot(point.size.east_m, point.size.north_m) / 2 + 1.6;
    const FloorPoint away{center[0] - middle[0], center[1] - middle[1]};
    const double distance = Hypot(away[0], away[1]);
    const double length = distance != 0 ? distance : 1.0;
    const FloorPoint step{away[0] / length * span, away[1] / length * span};
    const FloorPoint landing{center[0] - step[0], center[1] - step[1]};
    const FloorPoint& stands_at = RingContains(storey.outline_m, landing) ? landing : center;
    StoreyCore core;
    core.id = "T" + point.id.substr(1);
    core.boarding = point.id;
    core.gate = point.gate;
    core.charger = point.charger;
    core.center_m = RoundedPoint(center[0], center[1]);
    core.size_m = {point.size.east_m, point.size.north_m};
    core.deck_height_m = point.height_m;
    core.landing_m = RoundedPoint(stands_at[0], stands_at[1]);
    core.deck_exit_m = RoundedPoint(center[0] + step[0], center[1] + step[1]);
    stairs.push_back({core.id, core.gate, core.center_m, core.size_m});
    storey.cores.push_back(std::move(core));
  }
  storey.ground_clearance_m = RoundToDigits(platform_height_m - kTerminalStoreyM, 3);
  storey.plan = PlanTerminal(storey.outline_m, stairs, heading_deg);
  return storey;
}

GeneratedLayout GenerateLayout(const VertiportDefinition& definition) {
  const DeckDimensions dims = DimensionsFor(definition.vehicle_d_m, definition.undercarriage_m);
  const double heading = definition.heading_deg;
  const DeckPatternOption& pattern = OptionOf(definition.pattern);
  const DeckDesign design = ArrangeDeck(definition, dims);
  const DeckGraph graph = design.Graph();

  // A charging point per stand, opposite the way the stand is taxied into, and where people come out beside it.
  std::vector<StandService> service;
  const std::vector<DeckPoint> cabinets = design.ChargerPoints(graph, dims);
  for (const std::size_t gate : design.gates) {
    const std::size_t index = service.size();
    service.push_back({design.pads[gate].id, design.pads[gate].at, "C" + std::to_string(index + 1), cabinets[index]});
  }
  const std::vector<BoardingDesign> boarding = BoardingPointsFor(service, dims);

  // Platform rectangle: everything paved plus the safety margin, then centred.
  std::vector<Extent> extents;
  for (const std::size_t gate : design.gates) extents.push_back({design.pads[gate].at, dims.gate_radius_m});
  for (const std::size_t fato : design.fatos)
    extents.push_back({design.pads[fato].at, dims.fato_radius_m + dims.safety_margin_m});
  for (const StandService& stand : service) extents.push_back({stand.cabinet, dims.charger_radius_m});
  for (const BoardingDesign& point : boarding) extents.push_back({point.at, kBoardingRadiusM});
  for (const DeckGraph::Edge& edge : graph.edges) {
    extents.push_back({graph.nodes[edge.from].at, dims.taxiway_width_m / 2});
    extents.push_back({graph.nodes[edge.to].at, dims.taxiway_width_m / 2});
  }
  const double margin = dims.platform_margin_m;
  DeckRectangle box = BoxRound(extents, margin);
  // The lounges reach along the row past its last stand on one side. The deck grows for them evenly about its middle, so what
  // is on the centreline (a single FATO, the name) stays there.
  std::vector<Extent> lounges;
  for (const BoardingDesign& point : boarding)
    for (const DeckPoint& corner : point.lounge->Corners()) lounges.push_back({corner, kLoungeEdgeM});
  if (!lounges.empty()) {
    const DeckRectangle round = BoxRound(lounges, margin);
    const double middle = (box.min_x + box.max_x) / 2;
    const double reach = MaxOf(MaxOf((box.max_x - box.min_x) / 2, round.max_x - middle), middle - round.min_x);
    box = {middle - reach, middle + reach, MinOf(box.min_y, round.min_y), MaxOf(box.max_y, round.max_y)};
    extents.insert(extents.end(), lounges.begin(), lounges.end());
  }
  // An empty strip along the far edge carries the painted name, as an apron does. Every arrangement puts its FATOs at the top
  // of the design frame, so the name reads from the approach rather than from the back of the deck.
  const double name_height = MaxOf(4.0, RoundToDigits(0.4 * dims.vehicle_d_m, 2));
  const double strip = name_height + 2 * 1.5;
  const DeckPoint name_middle{(box.min_x + box.max_x) / 2, box.max_y + strip / 2};
  const double name_length = RoundToDigits(box.max_x - box.min_x - 2 * margin, 3);
  box.max_y += strip;
  const DeckPlacement place({(box.min_x + box.max_x) / 2, (box.min_y + box.max_y) / 2}, heading);
  const auto each = [&](const auto& points) {
    std::vector<EastNorth> placed;
    placed.reserve(points.size());
    for (const DeckPoint& point : points) placed.push_back(place(point));
    return placed;
  };

  GeneratedLayout layout;
  layout.pattern = pattern.id;
  layout.pattern_label = pattern.label;
  layout.frame = DeckFrame{definition.latitude_deg, definition.longitude_deg, definition.altitude_m, heading};
  layout.dimensions = dims;
  layout.takeoff_height_m = definition.takeoff_height_m;
  layout.landing_height_m = definition.landing_height_m;
  layout.ground_reference = definition.ground_reference;

  DeckPlatform platform;
  platform.height_m = definition.platform_height_m;
  std::vector<std::vector<DeckPoint>> rail;
  if (definition.pattern == DeckPattern::kRadial) {
    // Retain the old shift: operating nodes do not move when the silhouette changes. The former name strip is *not* part of the
    // circular radius.
    double radius = 0.0;
    for (const Extent& extent : extents) radius = MaxOf(radius, Hypot(extent.at.x_m, extent.at.y_m) + extent.radius_m);
    radius = std::ceil((radius + margin) * 1000) / 1000;
    const EastNorth center = place({0.0, 0.0});
    platform.round = DeckPlatform::Round{center, radius};
    platform.outline = each(RoundOutline(radius));
    for (const auto& [dx, dy] : {std::pair{-1, -1}, {1, -1}, {1, 1}, {-1, 1}})
      platform.corners.push_back(
          {RoundToDigits(center.east_m + dx * radius, 3), RoundToDigits(center.north_m + dy * radius, 3)});
    platform.size = {RoundToDigits(radius * 2, 3), RoundToDigits(radius * 2, 3)};
    rail = RoundRail(radius);
  } else {
    platform.corners = each(box.Corners());
    platform.size = {RoundToDigits(box.max_x - box.min_x, 3), RoundToDigits(box.max_y - box.min_y, 3)};
    rail = StraightRail(box);
  }

  layout.name_area = DeckNameArea{place(name_middle), name_length, RoundToDigits(name_height, 3), RoundToDigits(strip, 3)};
  for (const std::size_t index : design.fatos) {
    const DeckDesign::Pad& pad = design.pads[index];
    layout.fatos.push_back({pad.id, *pad.role, place(pad.at), std::string(pattern.sided ? NameOf(pad.side) : "center"),
                            dims.fato_radius_m, dims.tlof_radius_m,
                            RoundToDigits(dims.fato_radius_m + dims.safety_margin_m, 2)});
  }
  for (const StandService& stand : service) {
    layout.gates.push_back({stand.gate, place(stand.stand), dims.gate_radius_m});
    layout.chargers.push_back({stand.charger, stand.gate, place(stand.cabinet), RoundToDigits(dims.charger_radius_m, 2)});
  }
  for (const DeckGraph::Node& node : graph.nodes) layout.nodes.push_back({node.id, node.kind, place(node.at), node.role});
  for (const DeckGraph::Edge& edge : graph.edges) {
    const DeckGraph::Node& from = graph.nodes[edge.from];
    const DeckGraph::Node& to = graph.nodes[edge.to];
    layout.edges.push_back({"E" + std::to_string(layout.edges.size() + 1),
                            from.id,
                            to.id,
                            edge.kind,
                            RoundToDigits(edge.length_m, 3),
                            dims.taxiway_width_m,
                            {place(from.at), place(to.at)},
                            std::nullopt});
  }
  layout.barrier.emplace();
  for (const std::vector<DeckPoint>& run : rail) layout.barrier->runs.push_back(each(run));
  layout.beacon = place(name_middle);
  for (const BoardingDesign& point : boarding) layout.boarding_points.push_back(PlacedBoarding(point, place));

  layout.terminal = StoreyUnder(platform.outline.empty() ? platform.corners : platform.outline, layout.boarding_points,
                                platform.height_m, heading);
  DeckBounds bounds{platform.corners[0], platform.corners[0]};
  for (const EastNorth& corner : platform.corners) {
    bounds.min = {MinOf(bounds.min.east_m, corner.east_m), MinOf(bounds.min.north_m, corner.north_m)};
    bounds.max = {MaxOf(bounds.max.east_m, corner.east_m), MaxOf(bounds.max.north_m, corner.north_m)};
  }
  layout.bounds = bounds;
  layout.platform = std::move(platform);
  layout.note = kLayoutNote;
  layout.carrier_count = definition.carrier_count;
  return layout;
}

DeckBoardingPoint PlacedBoarding(const BoardingDesign& design, const DeckPlacement& place) {
  const DeckSize size = design.Size();
  DeckBoardingPoint point{design.id,        design.gate,    design.charger, place(design.at), {size.x_m, size.y_m},
                          kBoardingHeightM, design.along_x, std::nullopt};
  if (design.lounge) point.lounge = LoungeRoom::Placed(*design.lounge, place);
  return point;
}

std::string LayoutsText(std::span<const Json> stored) {
  std::string text = "[";
  for (const Json& row : stored) {
    const VertiportDefinition definition = VertiportDefinition::Validated(row);
    Json record = definition.ToRecord();
    record.AsRecord().Append("layout", GenerateLayout(definition).ToRecord());
    if (text.size() > 1) text += ',';
    text += record.Dump({.ascii_only = false, .compact = true, .allow_nan = false});
  }
  return text + "]";
}

}  // namespace aerodt::models
