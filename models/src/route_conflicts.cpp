#include "aerodt/models/route_conflicts.hpp"

#include <algorithm>
#include <cmath>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/models/route_criteria.hpp"

namespace aerodt::models {
namespace {

using foundation::geodesy::BoxOf;
using foundation::geodesy::kMetresPerDegree;
using foundation::geodesy::LonLat;
using foundation::geodesy::LonLatBox;
using foundation::geodesy::LonLatRing;
using foundation::numeric::FloorToInteger;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;

using Outline = std::span<const LonLat>;

// Whether a point in degrees falls inside a ring (even-odd crossing).
[[nodiscard]] bool Inside(Outline ring, const LonLat& point) {
  bool inside = false;
  std::size_t previous = ring.size() - 1;
  for (std::size_t index = 0; index < ring.size(); previous = index++) {
    const LonLat& a = ring[index];
    const LonLat& b = ring[previous];
    if ((a.latitude_deg > point.latitude_deg) == (b.latitude_deg > point.latitude_deg)) continue;
    const double crossing = (b.longitude_deg - a.longitude_deg) * (point.latitude_deg - a.latitude_deg) /
                                (b.latitude_deg - a.latitude_deg) + a.longitude_deg;
    if (point.longitude_deg < crossing) inside = !inside;
  }
  return inside;
}

// Whether segment a-b crosses segment c-d, in degrees.
[[nodiscard]] bool Cross(const LonLat& a, const LonLat& b, const LonLat& c, const LonLat& d) {
  const auto left_of = [](const LonLat& p, const LonLat& q, const LonLat& r) {
    return (q.longitude_deg - p.longitude_deg) * (r.latitude_deg - p.latitude_deg) -
               (q.latitude_deg - p.latitude_deg) * (r.longitude_deg - p.longitude_deg) > 0;
  };
  return left_of(c, d, a) != left_of(c, d, b) && left_of(a, b, c) != left_of(a, b, d);
}

[[nodiscard]] bool WallsCross(Outline building, Outline deck) {
  for (std::size_t wall = 0; wall < building.size(); ++wall) {
    const LonLat& a = building[wall];
    const LonLat& b = building[(wall + 1) % building.size()];
    for (std::size_t side = 0; side < deck.size(); ++side) {
      if (Cross(a, b, deck[side], deck[(side + 1) % deck.size()])) return true;
    }
  }
  return false;
}

[[nodiscard]] ConflictLink::End EndOf(const Json& record) {
  return {.place = {.longitude_deg = record.At("longitude").AsReal(), .latitude_deg = record.At("latitude").AsReal()},
          .height_m = record.At("height").AsReal(),
          .ground_m = record.RealOr("ground", 0.0)};
}

[[nodiscard]] TerrainReport CheckTerrain(const ConflictLink& link, double length_m) {
  const std::vector<double>& samples = link.grounds_m;
  const auto known = [](double height) { return std::isfinite(height); };
  if (!link.terrain_available || samples.size() < 2 || !known(link.from.height_m) || !known(link.to.height_m) ||
      !std::all_of(samples.begin(), samples.end(), known)) {
    return {};
  }
  TerrainReport report;
  report.checked = samples.size();
  double lowest = 0.0;
  for (std::size_t index = 0; index < samples.size(); ++index) {
    const double u = static_cast<double>(index) / static_cast<double>(samples.size() - 1);
    const double clearance = HeightAlong(link, length_m, u) - samples[index];
    if (clearance < 0) ++report.collisions;
    lowest = index == 0 ? clearance : MinOf(lowest, clearance);
  }
  report.min_clearance_m = RoundToDigits(lowest, 1);
  return report;
}

struct CellRange {
  std::int64_t first_column{};
  std::int64_t last_column{};
  std::int64_t first_row{};
  std::int64_t last_row{};
};

[[nodiscard]] CellRange CellsRoundStrip(const ConflictLink& link, double cell_degrees) {
  const LonLatBox strip = LinkFrame(link.from.place, link.to.place).StripBox(link.half_width_m);
  return {.first_column = FloorToInteger(strip.west_deg / cell_degrees),
          .last_column = FloorToInteger(strip.east_deg / cell_degrees),
          .first_row = FloorToInteger(strip.south_deg / cell_degrees),
          .last_row = FloorToInteger(strip.north_deg / cell_degrees)};
}

// Where a building reaches into the strip, nearest the centre line over all its outlines.
[[nodiscard]] std::optional<LinkFrame::Point> BuildingHit(const LinkFrame& frame, const LonLatBox& strip, const MapBuilding& building,
                                                          double half_width_m) {
  std::optional<LinkFrame::Point> hit;
  for (const LonLatRing& outline : building.outlines) {
    if (outline.size() < 4 || !strip.Meets(building.box ? *building.box : BoxOf(outline))) continue;
    const auto candidate = StripHit(frame, outline, half_width_m);
    if (candidate && (!hit || candidate->across_m < hit->across_m)) hit = candidate;
  }
  return hit;
}

}  // namespace

ClearedGround::ClearedGround(std::vector<LonLatRing> decks) {
  for (LonLatRing& deck : decks) {
    if (deck.size() < 3) continue;  // encloses nothing
    const LonLatBox box = BoxOf(deck);
    decks_.push_back({.outline = std::move(deck), .box = box});
  }
}

bool ClearedGround::Takes(Outline outline) const {
  if (decks_.empty() || outline.size() < 3) return false;
  const LonLatBox box = BoxOf(outline);
  return std::any_of(decks_.begin(), decks_.end(), [&](const Deck& deck) {
    return box.Meets(deck.box) &&
           (std::any_of(outline.begin(), outline.end(), [&](const LonLat& corner) { return Inside(deck.outline, corner); }) ||
            std::any_of(deck.outline.begin(), deck.outline.end(), [&](const LonLat& corner) { return Inside(outline, corner); }) ||
            WallsCross(outline, deck.outline));
  });
}

ConflictLink ConflictLink::FromRecord(const Json& record) {
  ConflictLink link;
  link.from = EndOf(record.At("from"));
  link.to = EndOf(record.At("to"));
  link.half_width_m = HalfWidthOf(record.Get("width_m"));
  if (const Json* grounds = record.Find("grounds"); grounds && !grounds->IsNull()) {
    for (const Json& ground : grounds->AsList()) link.grounds_m.push_back(ground.AsReal());
  }
  if (const Json* available = record.Find("terrain_available"); available && available->IsBool()) {
    link.terrain_available = available->AsBool();
  }
  if (const auto pad = record.TextIf("pad")) link.pad = *pad == "from" ? Pad::kFrom : *pad == "to" ? Pad::kTo : Pad::kNone;
  return link;
}

double HalfWidthOf(const Json& width_m) {
  const double width = foundation::records::LooseReal(width_m).value_or(0.0);
  return width > 0 ? width / 2 : kLineHalfWidthM;
}

double HeightProfile(double u) {
  const double t = MaxOf(0.0, MinOf(1.0, u));
  return t * t * (3 - 2 * t);
}

double PathHeight(double start_height_m, double end_height_m, double u) {
  return start_height_m + (end_height_m - start_height_m) * HeightProfile(u);
}

double HeightAlong(const ConflictLink& link, double length_m, double u) {
  const double end_m = link.pad == ConflictLink::Pad::kFrom ? kClimbEndM : kCruiseEndM;
  const auto sloping = link.pad == ConflictLink::Pad::kNone ? std::nullopt : ShareOffPad(length_m, end_m);
  if (sloping) u = link.pad == ConflictLink::Pad::kFrom ? u / *sloping : 1 - (1 - u) / *sloping;
  return PathHeight(link.from.height_m, link.to.height_m, u);
}

double GroundAlong(std::span<const double> grounds_m, double u) {
  if (grounds_m.empty()) return 0.0;
  if (grounds_m.size() == 1) return grounds_m.front();
  const double position = MaxOf(0.0, MinOf(1.0, u)) * static_cast<double>(grounds_m.size() - 1);
  const std::size_t index = std::min(static_cast<std::size_t>(position), grounds_m.size() - 2);
  const double fraction = position - static_cast<double>(index);
  return grounds_m[index] * (1 - fraction) + grounds_m[index + 1] * fraction;
}

LinkFrame::LinkFrame(LonLat start, LonLat end) : start_(start), cos_latitude_(std::cos(Radians(start.latitude_deg))) {
  const double east = (end.longitude_deg - start.longitude_deg) * kMetresPerDegree * cos_latitude_;
  const double north = (end.latitude_deg - start.latitude_deg) * kMetresPerDegree;
  length_m_ = Hypot(east, north);
  if (length_m_ > 0) {
    east_ = east / length_m_;
    north_ = north / length_m_;
  }
}

LinkFrame::Point LinkFrame::Local(LonLat place) const {
  const double east = (place.longitude_deg - start_.longitude_deg) * kMetresPerDegree * cos_latitude_;
  const double north = (place.latitude_deg - start_.latitude_deg) * kMetresPerDegree;
  return {.along_m = east * east_ + north * north_, .across_m = north * east_ - east * north_};
}

LonLat LinkFrame::PlaceAt(double along_m) const {
  return {.longitude_deg = start_.longitude_deg + (east_ * along_m) / (kMetresPerDegree * cos_latitude_),
          .latitude_deg = start_.latitude_deg + (north_ * along_m) / kMetresPerDegree};
}

LonLatBox LinkFrame::StripBox(double half_width_m) const {
  const double margin_east = (half_width_m + 5) / (kMetresPerDegree * cos_latitude_);
  const double margin_north = (half_width_m + 5) / kMetresPerDegree;
  const LonLat end = PlaceAt(length_m_);
  return {.west_deg = MinOf(start_.longitude_deg, end.longitude_deg) - margin_east,
          .south_deg = MinOf(start_.latitude_deg, end.latitude_deg) - margin_north,
          .east_deg = MaxOf(start_.longitude_deg, end.longitude_deg) + margin_east,
          .north_deg = MaxOf(start_.latitude_deg, end.latitude_deg) + margin_north};
}

std::optional<LinkFrame::Point> StripHit(const LinkFrame& frame, Outline outline, double half_width_m) {
  const auto between_the_ends = [&](double along) { return 0 <= along && along <= frame.LengthM(); };
  std::vector<LinkFrame::Point> points;
  points.reserve(outline.size());
  for (const LonLat& corner : outline) points.push_back(frame.Local(corner));
  std::optional<LinkFrame::Point> best;
  for (const auto& [along, across] : points) {
    const double beside = std::fabs(across);
    if (between_the_ends(along) && beside <= half_width_m && (!best || beside < best->across_m)) best = {along, beside};
  }
  for (std::size_t next = 1; next < points.size(); ++next) {
    const auto& [along, across] = points[next - 1];
    const auto& [next_along, next_across] = points[next];
    if ((across < 0) == (next_across < 0) || across == next_across) continue;
    const double crossing = along + (next_along - along) * (-across / (next_across - across));
    if (between_the_ends(crossing) && (!best || best->across_m > 0)) best = {crossing, 0.0};
  }
  return best;
}

std::vector<std::pair<std::int64_t, std::int64_t>> CellsForLink(const ConflictLink& link, double cell_degrees) {
  const CellRange range = CellsRoundStrip(link, cell_degrees);
  std::vector<std::pair<std::int64_t, std::int64_t>> cells;
  for (std::int64_t column = range.first_column; column <= range.last_column; ++column) {
    for (std::int64_t row = range.first_row; row <= range.last_row; ++row) cells.emplace_back(column, row);
  }
  return cells;
}

double CountCellsForLink(const ConflictLink& link, double cell_degrees) {
  const CellRange range = CellsRoundStrip(link, cell_degrees);
  // As real numbers: the two counts together can leave the range of a whole number.
  return static_cast<double>(range.last_column - range.first_column + 1) * static_cast<double>(range.last_row - range.first_row + 1);
}

ConflictReport CheckLink(const ConflictLink& link, std::span<const MapBuilding> buildings, const ClearedGround& cleared) {
  ConflictReport report;
  const LinkFrame frame(link.from.place, link.to.place);
  report.terrain = CheckTerrain(link, frame.LengthM());
  if (frame.LengthM() <= 0) return report;
  const LonLatBox strip = frame.StripBox(link.half_width_m);
  const std::vector<double> grounds =
      link.grounds_m.empty() ? std::vector<double>{link.from.ground_m, link.to.ground_m} : link.grounds_m;
  for (std::size_t index = 0; index < buildings.size(); ++index) {
    const MapBuilding& building = buildings[index];
    if (building.outlines.empty()) continue;
    // A building the display has taken out because a vertiport deck stands on its ground is not under the route any more.
    // Measuring it would warn about a building nobody can see and nobody could hit.
    if (cleared.Takes(building.outlines.front())) continue;
    ++report.checked;
    const auto hit = BuildingHit(frame, strip, building, link.half_width_m);
    if (!hit) continue;
    const double u = hit->along_m / frame.LengthM();
    const double top = GroundAlong(grounds, u) + building.height_m;
    const double path = HeightAlong(link, frame.LengthM(), u);
    const double clearance = path - top;
    if (clearance >= kTightClearanceM) continue;
    const LonLat place = frame.PlaceAt(hit->along_m);
    report.buildings.push_back({.building = index,
                                .height_m = RoundToDigits(building.height_m, 1),
                                .top_m = RoundToDigits(top, 1),
                                .path_m = RoundToDigits(path, 1),
                                .clearance_m = RoundToDigits(clearance, 1),
                                .along_m = RoundToDigits(hit->along_m, 1),
                                .position = {RoundToDigits(place.longitude_deg, 7), RoundToDigits(place.latitude_deg, 7)},
                                .collision = clearance < 0});
    ++(clearance < 0 ? report.collisions : report.tight);
  }
  std::stable_sort(report.buildings.begin(), report.buildings.end(),
                   [](const BuildingConflict& a, const BuildingConflict& b) { return a.clearance_m < b.clearance_m; });
  if (!report.buildings.empty()) report.min_clearance_m = report.buildings.front().clearance_m;
  if (report.buildings.size() > kMaxReportedBuildings) report.buildings.resize(kMaxReportedBuildings);
  return report;
}

}  // namespace aerodt::models
