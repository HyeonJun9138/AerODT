#include "generated_layout_design.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <set>
#include <span>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;

namespace {

using Axis = DeckDesign::Axis;

constexpr double kOnLineM = 1e-6;  // closer than this is on a taxiway line
constexpr int kRingCorners = 36;
constexpr double kPadGapM = 1.05;  // what two circles of a round or divided deck are kept apart, and a little

// `count` places `pitch` apart, about zero.
[[nodiscard]] std::vector<double> RowOf(std::size_t count, double pitch) {
  std::vector<double> places(count);
  for (std::size_t i = 0; i < count; ++i) places[i] = (static_cast<double>(i) - (static_cast<double>(count) - 1) / 2) * pitch;
  return places;
}

[[nodiscard]] double Least(std::span<const double> values) { return *std::min_element(values.begin(), values.end()); }
[[nodiscard]] double Greatest(std::span<const double> values) { return *std::max_element(values.begin(), values.end()); }

[[nodiscard]] std::vector<FatoDefinition> OnSide(const std::vector<FatoDefinition>& fatos, DeckSide side) {
  std::vector<FatoDefinition> chosen;
  std::copy_if(fatos.begin(), fatos.end(), std::back_inserter(chosen),
               [&](const FatoDefinition& fato) { return fato.side == side; });
  return chosen;
}

// The room between two paved things, and half a taxiway.
[[nodiscard]] double PadOf(const DeckDimensions& dims) {
  return MaxOf(0.25 * dims.vehicle_d_m, 3.0) + dims.taxiway_width_m / 2;
}

}  // namespace

std::size_t DeckDesign::Gate(int number, const DeckPoint& at, std::optional<Axis> along) {
  const std::size_t pad = pads.size();
  pads.push_back({"G" + std::to_string(number), DeckNodeKind::kGate, at, std::nullopt, DeckSide::kFront});
  gates.push_back(pad);
  if (along) stubs_.push_back({pad, *along, "stand"});
  return pad;
}

std::size_t DeckDesign::Fato(const FatoDefinition& fato, const DeckPoint& at, std::optional<Axis> along) {
  const std::size_t pad = pads.size();
  pads.push_back({fato.id, DeckNodeKind::kFato, at, fato.role, fato.side});
  fatos.push_back(pad);
  if (along) stubs_.push_back({pad, *along, "approach"});
  return pad;
}

void DeckDesign::Line(Axis axis, double at, double from, double to) {
  const double start = MinOf(from, to);
  const double end = MaxOf(from, to);
  for (Taxiway& line : lines_) {
    if (line.axis != axis || !(std::abs(line.at - at) < kOnLineM)) continue;
    line.start = MinOf(line.start, start);
    line.end = MaxOf(line.end, end);
    return;
  }
  lines_.push_back({axis, at, start, end});
}

DeckGraph DeckDesign::Graph() const {
  DeckGraph graph;
  std::vector<std::size_t> node_of(pads.size());
  for (const std::vector<std::size_t>* const group : {&gates, &fatos}) {
    for (const std::size_t pad : *group) {
      node_of[pad] = graph.nodes.size();
      graph.nodes.push_back({pads[pad].id, pads[pad].kind, pads[pad].at, pads[pad].role});
    }
  }
  std::map<std::pair<double, double>, std::size_t> junctions;  // by the place to a micrometre
  const auto junction = [&](const DeckPoint& point) {
    const auto [found, added] =
        junctions.try_emplace({RoundToDigits(point.x_m, 6), RoundToDigits(point.y_m, 6)}, graph.nodes.size());
    if (added) graph.nodes.push_back({"J" + std::to_string(junctions.size()), DeckNodeKind::kJunction, point, std::nullopt});
    return found->second;
  };
  const auto edge = [&](std::size_t from, std::size_t to, const char* kind) {
    const DeckPoint& a = graph.nodes[from].at;
    const DeckPoint& b = graph.nodes[to].at;
    const double length = Hypot(a.x_m - b.x_m, a.y_m - b.y_m);
    if (length > 1e-9) graph.edges.push_back({from, to, kind, length});
  };

  std::vector<std::vector<std::size_t>> on_line(lines_.size());
  for (const Stub& stub : stubs_) {
    const DeckPoint& at = pads[stub.pad].at;
    // The stub runs along one axis until it meets a line of the other axis.
    const bool upright = stub.along == Axis::kY;
    const double across = upright ? at.x_m : at.y_m;
    const double level = upright ? at.y_m : at.x_m;
    std::optional<std::size_t> nearest;
    for (std::size_t i = 0; i < lines_.size(); ++i) {
      const Taxiway& line = lines_[i];
      if (line.axis == stub.along || !(line.start - kOnLineM <= across && across <= line.end + kOnLineM)) continue;
      if (!nearest || std::abs(line.at - level) < std::abs(lines_[*nearest].at - level)) nearest = i;
    }
    if (!nearest) throw std::logic_error("a stub of a deck meets no taxiway");
    const double line_at = lines_[*nearest].at;
    const std::size_t target = junction(upright ? DeckPoint{at.x_m, line_at} : DeckPoint{line_at, at.y_m});
    on_line[*nearest].push_back(target);
    edge(node_of[stub.pad], target, stub.kind);
  }
  // Lines meet each other where one ends on the other.
  for (std::size_t i = 0; i < lines_.size(); ++i) {
    const Taxiway& line = lines_[i];
    for (std::size_t k = 0; k < lines_.size(); ++k) {
      const Taxiway& other = lines_[k];
      if (other.axis == line.axis) continue;
      for (const double end : {line.start, line.end}) {
        if (!(std::abs(end - other.at) < kOnLineM) || !(other.start - kOnLineM <= line.at && line.at <= other.end + kOnLineM))
          continue;
        const std::size_t target = junction(line.axis == Axis::kX ? DeckPoint{end, line.at} : DeckPoint{line.at, end});
        on_line[i].push_back(target);
        on_line[k].push_back(target);
      }
    }
  }
  for (const std::vector<DeckPoint>& ring : rings_) {
    std::vector<std::size_t> corners;
    corners.reserve(ring.size());
    for (const DeckPoint& point : ring) corners.push_back(junction(point));
    for (std::size_t i = 0; i < corners.size(); ++i) edge(corners[i], corners[i + 1 < corners.size() ? i + 1 : 0], "spine");
  }
  for (const RingLink& link : links_) edge(node_of[link.pad], junction(link.point), link.kind);
  for (std::size_t i = 0; i < lines_.size(); ++i) {
    std::vector<std::size_t> ordered;
    for (const std::size_t node : on_line[i])
      if (std::find(ordered.begin(), ordered.end(), node) == ordered.end()) ordered.push_back(node);
    const auto place = [&](std::size_t node) {
      return lines_[i].axis == Axis::kX ? graph.nodes[node].at.x_m : graph.nodes[node].at.y_m;
    };
    std::stable_sort(ordered.begin(), ordered.end(), [&](std::size_t a, std::size_t b) { return place(a) < place(b); });
    for (std::size_t k = 1; k < ordered.size(); ++k) edge(ordered[k - 1], ordered[k], "spine");
  }
  return graph;
}

std::vector<DeckPoint> DeckDesign::ChargerPoints(const DeckGraph& graph, const DeckDimensions& dims) const {
  std::vector<DeckPoint> points;
  points.reserve(gates.size());
  for (std::size_t node = 0; node < gates.size(); ++node) {  // the stands are the first nodes
    const DeckPoint& stand = graph.nodes[node].at;
    DeckPoint away{0.0, -1.0};
    for (const DeckGraph::Edge& edge : graph.edges) {
      if (edge.from != node) continue;
      const DeckPoint& towards = graph.nodes[edge.to].at;
      const double dx = stand.x_m - towards.x_m;
      const double dy = stand.y_m - towards.y_m;
      const double length = Hypot(dx, dy);
      away = {dx / length, dy / length};
    }
    points.push_back({stand.x_m + away.x_m * dims.charger_offset_m, stand.y_m + away.y_m * dims.charger_offset_m});
  }
  return points;
}

// The line the front FATOs already stand off becomes the loop's top edge; the other three edges go round everything the block
// has -- stands, their cabinets, its taxiways -- at the same clearance every paved element keeps, and each FATO stands off its
// edge by the usual approach offset with a stub straight to it. Rows on adjacent sides cannot meet: each row's ends are kept
// inside the loop's span, so two FATOs at a corner are a diagonal apart, further than two on one edge.
void DeckDesign::Surround(const DeckDimensions& dims, double front_at, const std::vector<FatoDefinition>& all) {
  const std::vector<FatoDefinition> back = OnSide(all, DeckSide::kBack);
  const std::vector<FatoDefinition> left = OnSide(all, DeckSide::kLeft);
  const std::vector<FatoDefinition> right = OnSide(all, DeckSide::kRight);
  if (back.empty() && left.empty() && right.empty()) return;
  const double half = dims.taxiway_width_m / 2;
  const double pad = PadOf(dims);
  const double reach = dims.fato_radius_m + dims.safety_margin_m + pad;
  const double pitch = dims.fato_pitch_m;
  const double offset = dims.fato_offset_m;

  struct Paved {
    DeckPoint at;
    double radius_m;
  };
  std::vector<Paved> block;
  for (const std::size_t gate : gates) block.push_back({pads[gate].at, dims.gate_radius_m});
  for (const DeckPoint& cabinet : ChargerPoints(Graph(), dims)) block.push_back({cabinet, dims.charger_radius_m});
  for (const Taxiway& line : lines_)
    for (const double at : {line.start, line.end})
      block.push_back({line.axis == Axis::kX ? DeckPoint{at, line.at} : DeckPoint{line.at, at}, half});
  double west = block[0].at.x_m - block[0].radius_m;
  double east = block[0].at.x_m + block[0].radius_m;
  double south = block[0].at.y_m - block[0].radius_m;
  for (const Paved& item : block) {
    west = MinOf(west, item.at.x_m - item.radius_m);
    east = MaxOf(east, item.at.x_m + item.radius_m);
    south = MinOf(south, item.at.y_m - item.radius_m);
  }
  west -= pad;
  east += pad;
  south -= pad;
  const double north = front_at;
  // The front row stands outside the top edge already, but the edge must reach past it so a FATO on a side is clear of the
  // corner.
  for (const std::size_t fato : fatos) {
    west = MinOf(west, pads[fato].at.x_m - reach);
    east = MaxOf(east, pads[fato].at.x_m + reach);
  }
  const auto span = [&](const std::vector<FatoDefinition>& row) {
    return (static_cast<double>(row.size()) - 1) * pitch / 2 + reach;
  };
  if (!back.empty()) {
    const double middle = (west + east) / 2;
    west = MinOf(west, middle - span(back));
    east = MaxOf(east, middle + span(back));
  }
  double across = 0.0;
  if (!left.empty()) across = MaxOf(across, span(left));
  if (!right.empty()) across = MaxOf(across, span(right));
  // A side row is centred on the block, and pushed down when it would otherwise reach past the top edge.
  const double middle_y = MinOf((south + north) / 2, north - across);
  south = MinOf(south, middle_y - across);
  // The block's own taxiways reach the loop; the loop closes the rectangle.
  for (Taxiway& line : lines_) {
    line.start = MinOf(line.start, line.axis == Axis::kX ? west : south);
    line.end = MaxOf(line.end, line.axis == Axis::kX ? east : north);
  }
  Line(Axis::kX, north, west, east);
  Line(Axis::kX, south, west, east);
  Line(Axis::kY, west, south, north);
  Line(Axis::kY, east, south, north);
  const double middle_x = (west + east) / 2;
  const auto row = [&](const std::vector<FatoDefinition>& side, Axis along, auto&& place) {
    const std::vector<double> places = RowOf(side.size(), pitch);
    for (std::size_t i = 0; i < side.size(); ++i) Fato(side[i], place(places[i]), along);
  };
  row(back, Axis::kY, [&](double x) { return DeckPoint{middle_x + x, south - offset}; });
  row(left, Axis::kX, [&](double y) { return DeckPoint{west - offset, middle_y + y}; });
  row(right, Axis::kX, [&](double y) { return DeckPoint{east + offset, middle_y + y}; });
}

// ----------------------------------------------------------------------------------------- the arrangements

namespace {

using Fatos = std::vector<FatoDefinition>;

// The FATOs of the front, in a row that is that far up.
[[nodiscard]] std::vector<double> FrontRow(DeckDesign& design, const Fatos& fatos, const DeckDimensions& dims, double y) {
  const Fatos front = OnSide(fatos, DeckSide::kFront);
  std::vector<double> xs = RowOf(front.size(), dims.fato_pitch_m);
  for (std::size_t i = 0; i < front.size(); ++i) design.Fato(front[i], {xs[i], y}, Axis::kY);
  return xs;
}

[[nodiscard]] DeckDesign Row(int count, const Fatos& fatos, const DeckDimensions& dims) {
  DeckDesign design;
  std::vector<double> xs = RowOf(static_cast<std::size_t>(count), dims.gate_pitch_m);
  for (int i = 0; i < count; ++i) design.Gate(i + 1, {xs[static_cast<std::size_t>(i)], -dims.apron_offset_m}, Axis::kY);
  const std::vector<double> front = FrontRow(design, fatos, dims, dims.fato_offset_m);
  xs.insert(xs.end(), front.begin(), front.end());
  if (xs.empty()) throw std::invalid_argument("min() iterable argument is empty");
  design.Line(Axis::kX, 0.0, Least(xs), Greatest(xs));
  design.Surround(dims, 0.0, fatos);
  return design;
}

[[nodiscard]] DeckDesign Flank(int count, const Fatos& fatos, const DeckDimensions& dims) {
  DeckDesign design;
  std::vector<double> xs = RowOf(fatos.size(), dims.fato_pitch_m);
  for (std::size_t i = 0; i < fatos.size(); ++i) design.Fato(fatos[i], {xs[i], dims.fato_offset_m}, Axis::kY);
  const double half = MaxOf(std::abs(xs.front()), std::abs(xs.back()));
  const double gap = dims.fato_radius_m + dims.safety_margin_m + MaxOf(0.25 * dims.vehicle_d_m, 3.0) + dims.gate_radius_m;
  const int left_count = (count + 1) / 2;
  for (int i = 0; i < count; ++i) {
    const double side = i < left_count ? -1 : 1;
    const double slot = i < left_count ? i : i - left_count;
    const double x = side * (half + gap + slot * dims.gate_pitch_m);
    design.Gate(i + 1, {x, dims.apron_offset_m}, Axis::kY);
    xs.push_back(x);
  }
  design.Line(Axis::kX, 0.0, Least(xs), Greatest(xs));
  return design;
}

[[nodiscard]] DeckDesign Column(int count, const Fatos& fatos, const DeckDimensions& dims, bool both_sides) {
  if (count < 1) throw std::invalid_argument("max() iterable argument is empty");
  DeckDesign design;
  std::vector<double> levels;
  for (int i = 0; i < count; ++i) {
    const double side = both_sides && i % 2 ? -1 : 1;
    const double y = (both_sides ? i / 2 : i) * dims.gate_pitch_m;
    design.Gate(i + 1, {side * dims.apron_offset_m, y}, Axis::kX);
    levels.push_back(y);
  }
  const double bar_y = Greatest(levels) + dims.apron_offset_m;
  std::vector<double> xs = FrontRow(design, fatos, dims, bar_y + dims.fato_offset_m);
  design.Line(Axis::kY, 0.0, Least(levels), bar_y);
  // The cross bar carries the FATO approaches; with one FATO it is a single junction.
  xs.push_back(0.0);
  design.Line(Axis::kX, bar_y, Least(xs), Greatest(xs));
  design.Surround(dims, bar_y, fatos);
  return design;
}

// Two spines side by side, each serving its own block of stands, joined at both ends so every stand has a way round as well as
// a way out.
[[nodiscard]] DeckDesign Split(int count, const Fatos& fatos, const DeckDimensions& dims) {
  DeckDesign design;
  const double apron = dims.apron_offset_m;
  // Far enough apart that the two blocks' inner charging points clear each other.
  const double spine = apron + dims.charger_offset_m + dims.charger_radius_m + kPadGapM;
  const int left_count = (count + 1) / 2;
  std::vector<double> levels{0.0};
  for (int i = 0; i < count; ++i) {
    const double middle = i < left_count ? -spine : spine;
    const int slot = i < left_count ? i : i - left_count;
    const double y = (slot / 2) * dims.gate_pitch_m;
    design.Gate(i + 1, {middle + (slot % 2 ? -apron : apron), y}, Axis::kX);
    levels.push_back(y);
  }
  const double top = Greatest(levels) + apron;
  const double bottom = -apron;
  std::vector<double> xs = FrontRow(design, fatos, dims, top + dims.fato_offset_m);
  design.Line(Axis::kY, -spine, bottom, top);
  design.Line(Axis::kY, spine, bottom, top);
  xs.push_back(-spine);
  xs.push_back(spine);
  design.Line(Axis::kX, top, Least(xs), Greatest(xs));
  design.Line(Axis::kX, bottom, -spine, spine);
  design.Surround(dims, top, fatos);
  return design;
}

// FATOs in the middle of the deck, a rectangular taxiway loop around them, and the stands on the outside of the loop on all
// four sides: the square site's answer to the ring. Stands go to the front and back first, so the long edges fill before the
// short ones; every row is centred on its edge and the loop is stretched to hold the longest.
[[nodiscard]] DeckDesign Court(int count, const Fatos& fatos, const DeckDimensions& dims) {
  DeckDesign design;
  const double pad = PadOf(dims);
  const double apron = dims.apron_offset_m;
  const std::vector<double> fato_xs = RowOf(fatos.size(), dims.fato_pitch_m);
  for (std::size_t i = 0; i < fatos.size(); ++i) design.Fato(fatos[i], {fato_xs[i], 0.0}, Axis::kY);
  const double reach = dims.fato_radius_m + dims.safety_margin_m + pad;
  double west = Least(fato_xs) - reach;
  double east = Greatest(fato_xs) + reach;
  double south = -dims.fato_offset_m;
  double north = dims.fato_offset_m;
  std::array<std::vector<int>, 4> rows;  // front, back, left, right
  for (int i = 0; i < count; ++i) rows[static_cast<std::size_t>(i % 4)].push_back(i + 1);
  const auto& [front, back, left, right] = rows;
  const auto span = [&](const std::vector<int>& stands) {
    return (static_cast<double>(stands.size()) - 1) * dims.gate_pitch_m / 2 + dims.gate_radius_m + pad;
  };
  for (const std::vector<int>* const row : {&front, &back}) {
    if (row->empty()) continue;
    west = MinOf(west, -span(*row));
    east = MaxOf(east, span(*row));
  }
  for (const std::vector<int>* const row : {&left, &right}) {
    if (row->empty()) continue;
    south = MinOf(south, -span(*row));
    north = MaxOf(north, span(*row));
  }
  // The front edge first, so a FATO midway between the two attaches to it.
  design.Line(Axis::kX, north, west, east);
  design.Line(Axis::kX, south, west, east);
  design.Line(Axis::kY, west, south, north);
  design.Line(Axis::kY, east, south, north);
  const auto stand_along = [&](const std::vector<int>& row, Axis along, auto&& place) {
    const std::vector<double> places = RowOf(row.size(), dims.gate_pitch_m);
    for (std::size_t i = 0; i < row.size(); ++i) design.Gate(row[i], place(places[i]), along);
  };
  stand_along(front, Axis::kY, [&](double x) { return DeckPoint{x, north + apron}; });
  stand_along(back, Axis::kY, [&](double x) { return DeckPoint{x, south - apron}; });
  stand_along(left, Axis::kX, [&](double y) { return DeckPoint{west - apron, y}; });
  stand_along(right, Axis::kX, [&](double y) { return DeckPoint{east + apron, y}; });
  const auto number = [&](std::size_t gate) { return std::stoi(design.pads[gate].id.substr(1)); };
  std::stable_sort(design.gates.begin(), design.gates.end(),
                   [&](std::size_t a, std::size_t b) { return number(a) < number(b); });
  return design;
}

// FATOs on a circle at the centre, a taxiway ring around them and the stands facing in from a wider circle.
[[nodiscard]] DeckDesign Radial(int count, const Fatos& fatos, const DeckDimensions& dims) {
  DeckDesign design;
  const double half = dims.taxiway_width_m / 2;
  const double clearance = MaxOf(0.25 * dims.vehicle_d_m, 3.0);
  const double safety = dims.fato_radius_m + dims.safety_margin_m;
  const auto fato_count = static_cast<double>(fatos.size());
  // A single FATO stands on the centre; more share a circle wide enough to keep their safety areas apart.
  const double fato_radius = fatos.size() == 1 ? 0.0 : (safety + kPadGapM) / std::sin(kPi / fato_count);
  const double ring_radius = fato_radius + safety + clearance + half;
  const double gate_radius = dims.gate_radius_m;
  // The stand circle clears the ring, the neighbouring stands, and -- because a stub is radial -- the line every neighbouring
  // stub runs along.
  double stand_radius = ring_radius + gate_radius + half + clearance;
  if (count > 1) stand_radius = MaxOf(stand_radius, (gate_radius + kPadGapM) / std::sin(kPi / count));
  if (count > 2) stand_radius = MaxOf(stand_radius, (gate_radius + half + 0.5) / std::sin(2 * kPi / count));

  const auto on = [](double radius, double angle) { return DeckPoint{radius * std::cos(angle), radius * std::sin(angle)}; };
  std::set<double> unwrapped;
  for (int i = 0; i < count; ++i) {
    const double angle = -kPi / 2 + 2 * kPi * i / count;
    unwrapped.insert(angle);
    design.Link(design.Gate(i + 1, on(stand_radius, angle)), on(ring_radius, angle), "stand");
  }
  for (std::size_t i = 0; i < fatos.size(); ++i) {
    const double angle = fatos.size() == 1 ? 0.0 : kPi / 2 + 2 * kPi * static_cast<double>(i) / fato_count;
    unwrapped.insert(angle);
    design.Link(design.Fato(fatos[i], on(fato_radius, angle)), on(ring_radius, angle), "approach");
  }
  // The ring passes through every stub point; the rest of its corners are spaced evenly so it reads as a circle rather than a
  // polygon. A corner keeps its distance from the corners before it as well.
  std::vector<double> angles;
  for (const double angle : unwrapped) angles.push_back(FloorModulo(angle, 2 * kPi));
  const double step = 2 * kPi / kRingCorners;
  for (int corner = 0; corner < kRingCorners; ++corner) {
    const double angle = corner * step;
    const bool apart = std::all_of(angles.begin(), angles.end(), [&](double kept) {
      return MinOf(std::abs(angle - kept), 2 * kPi - std::abs(angle - kept)) > step / 3;
    });
    if (apart) angles.push_back(angle);
  }
  std::sort(angles.begin(), angles.end());
  std::vector<DeckPoint> ring;
  ring.reserve(angles.size());
  for (const double angle : angles) ring.push_back(on(ring_radius, angle));
  design.Ring(std::move(ring));
  return design;
}

[[nodiscard]] DeckDesign Arranged(const VertiportDefinition& definition, const DeckDimensions& dims) {
  const int count = std::max(definition.gates, 0);
  const Fatos& fatos = definition.fatos;
  if (fatos.empty() && !OptionOf(definition.pattern).sided) throw std::invalid_argument("fatos: at least one expected");
  switch (definition.pattern) {
    case DeckPattern::kRow:
      return Row(count, fatos, dims);
    case DeckPattern::kColumn:
      return Column(count, fatos, dims, false);
    case DeckPattern::kDouble:
      return Column(count, fatos, dims, true);
    case DeckPattern::kFlank:
      return Flank(count, fatos, dims);
    case DeckPattern::kSplit:
      return Split(count, fatos, dims);
    case DeckPattern::kRadial:
      return Radial(count, fatos, dims);
    case DeckPattern::kCourt:
      return Court(count, fatos, dims);
  }
  throw std::invalid_argument("pattern: not an arrangement");
}

}  // namespace

DeckDesign ArrangeDeck(const VertiportDefinition& definition, const DeckDimensions& dimensions) {
  DeckDesign design = Arranged(definition, dimensions);
  const auto place = [&](std::size_t pad) {
    const auto& fatos = definition.fatos;
    // Of two with one id the last counts.
    const auto found =
        std::find_if(fatos.rbegin(), fatos.rend(), [&](const FatoDefinition& fato) { return fato.id == design.pads[pad].id; });
    return fatos.rend() - found;
  };
  std::stable_sort(design.fatos.begin(), design.fatos.end(), [&](std::size_t a, std::size_t b) { return place(a) < place(b); });
  return design;
}

}  // namespace aerodt::models
