#include "aerodt/engine/simulation/route_clearance.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <exception>
#include <limits>
#include <memory>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"

namespace aerodt::engine::simulation {

namespace numeric = foundation::numeric;
namespace records = foundation::records;
using contracts::PostWindow;
using contracts::TerrainPeak;
using foundation::geodesy::Between;
using foundation::geodesy::GreatCircleDistance;
using foundation::geodesy::kMetresPerDegree;
using numeric::CeilToInteger;
using numeric::FixedText;
using numeric::FloorToInteger;
using numeric::MaxOf;
using numeric::MinOf;
using numeric::RoundToDigits;

namespace {

constexpr double kInfinity = std::numeric_limits<double>::infinity();

// Both zeros are one place.
[[nodiscard]] std::uint64_t Bits(double value) { return std::bit_cast<std::uint64_t>(value + 0.0); }
[[nodiscard]] std::uint64_t Bits(std::int64_t value) { return static_cast<std::uint64_t>(value); }

// Keeps an answer. When there are too many, all are forgotten: asking again gives the same ones.
template <typename Answers, typename Question, typename Answer>
void Remember(Answers& answers, const Question& question, const Answer& answer) {
  constexpr std::size_t kMost = 16384;
  if (answers.size() >= kMost) answers.clear();
  answers.emplace(question, answer);
}

[[nodiscard]] bool IsVertical(FlightStage stage) { return stage == FlightStage::kTakeoff || stage == FlightStage::kLanding; }
[[nodiscard]] bool IsForward(FlightStage stage) {
  return stage == FlightStage::kClimb || stage == FlightStage::kCruise || stage == FlightStage::kDescent;
}

// What the operator reads: "<what> (37.50000, 127.00000)".
[[nodiscard]] std::invalid_argument Unknown(const std::string& what, const Geodetic& where) {
  return std::invalid_argument(what + " (" + FixedText(where.latitude_deg, 5) + ", " + FixedText(where.longitude_deg, 5) + ")");
}

// Climb, cruise and descent of a flight as one line, so that a roof behind a joint of two phases lifts both of them.
struct ProfilePoint {
  Geodetic place;
  double mark_m;   // flown from the first point
  double floor_m;  // the lowest that is clear of the roofs along the stretches that meet here
  bool planned;    // a point of the plan, else one put between two of them
};
struct ProfileSection {  // of one phase, both ends included
  std::size_t phase;
  std::size_t first;
  std::size_t last;
};

// Lets every floor reach forwards and backwards as far as the aircraft needs to climb to it and to come down from it.
void SpreadFloors(std::vector<ProfilePoint>& line) {
  // Propagate a roof ahead backwards at climb grade and a roof behind forwards at descent grade. Duplicated phase joints
  // have zero distance, so the ending and starting waypoint receive the same floor.
  for (std::size_t k = line.size() - 1; k-- > 0;) {
    line[k].floor_m = MaxOf(line[k].floor_m, line[k + 1].floor_m - kClimbSlope * (line[k + 1].mark_m - line[k].mark_m));
  }
  for (std::size_t k = 1; k < line.size(); ++k) {
    line[k].floor_m = MaxOf(line[k].floor_m, line[k - 1].floor_m - kDescentSlope * (line[k].mark_m - line[k - 1].mark_m));
  }
}

// Whether the heights bend at a point between two others.
[[nodiscard]] bool Bends(const std::vector<ProfilePoint>& line, const std::vector<double>& heights, std::size_t k) {
  const double left = line[k].mark_m - line[k - 1].mark_m;
  const double right = line[k + 1].mark_m - line[k].mark_m;
  return left + right > 0 && std::fabs(heights[k] - (heights[k - 1] * right + heights[k + 1] * left) / (left + right)) > 1e-6;
}

}  // namespace

// ---------------------------------------------------------------------------------------------------------- heights

std::optional<double> SampleHeight(const contracts::TerrainSource* terrain, double latitude_deg, double longitude_deg) {
  if (!terrain) return std::nullopt;
  try {
    const contracts::TerrainSample sample = terrain->Sample(longitude_deg, latitude_deg);
    if (sample.coverage == 0 || !std::isfinite(sample.height_m)) return std::nullopt;
    return sample.height_m;
  } catch (const std::runtime_error&) {  // a file that cannot be read
    return std::nullopt;
  } catch (const std::logic_error&) {  // or that is not what its package says
    return std::nullopt;
  } catch (const records::Problem&) {  // or what a source written in Python complains of
    return std::nullopt;
  }
}

double DeckHeight(const models::VertiportLayout& layout, const GroundHeight& ground) {
  using models::EastNorth;
  using models::GroundReference;
  if (layout.ground_reference == GroundReference::kManual) return layout.frame_altitude_m + layout.platform_height_m;

  // The middle of the deck, 5 by 5 places over its platform, every pad and every stand.
  const models::BoardingDeck& deck = layout.boarding;
  std::vector<EastNorth> places{{0.0, 0.0}};
  if (deck.platform && deck.platform->corners && deck.platform->corners->size() == 4) {
    const std::vector<EastNorth>& corners = *deck.platform->corners;
    const EastNorth a = corners[0];
    const EastNorth b = corners[1];
    const EastNorth d = corners[3];
    for (int i = 0; i < 5; ++i) {
      for (int j = 0; j < 5; ++j) {
        places.push_back({a.east_m + i / 4.0 * (b.east_m - a.east_m) + j / 4.0 * (d.east_m - a.east_m),
                          a.north_m + i / 4.0 * (b.north_m - a.north_m) + j / 4.0 * (d.north_m - a.north_m)});
      }
    }
  }
  for (const models::LayoutFato& pad : layout.fatos) places.push_back(*pad.center);
  if (deck.stands) {
    for (const models::BoardingDeck::Stand& stand : *deck.stands) places.push_back(*stand.center);
  }

  std::vector<double> heights;
  heights.reserve(places.size());
  for (const EastNorth& place : places) {
    const Geodetic there = models::LocalToGlobal(*deck.frame, place.east_m, place.north_m);
    heights.push_back(ground(there.latitude_deg, there.longitude_deg).value_or(0.0));
  }
  double level = heights.front();
  if (layout.ground_reference == GroundReference::kMean) {
    level = numeric::Sum(heights) / static_cast<double>(heights.size());
  } else if (layout.ground_reference == GroundReference::kLowest) {
    for (const double height : heights) level = MinOf(level, height);
  } else {
    for (const double height : heights) level = MaxOf(level, height);
  }
  return level + layout.platform_height_m;
}

double ResolveHeight(double altitude_m, const models::HeightDatum& datum, double latitude_deg, double longitude_deg,
                     double unknown_ground_m, const DeckAltitude& deck_at, const GroundHeight& ground) {
  switch (datum.kind) {
    case models::HeightDatum::Kind::kSeaLevel: return altitude_m;
    case models::HeightDatum::Kind::kDeck: return deck_at(datum.vertiport) + altitude_m;
    case models::HeightDatum::Kind::kGround: break;
  }
  return ground(latitude_deg, longitude_deg).value_or(unknown_ground_m) + altitude_m;
}

double VerticalLandingSeconds(double height_m, double rate_mps) {
  const double cap_m = rate_mps / 0.25;  // from here on the pilot slows down with the height
  const double slowest_m = MinOf(rate_mps, 0.18) / 0.25;
  const double flare_m = MinOf(height_m, cap_m);
  double seconds = (height_m - flare_m) / rate_mps + MinOf(flare_m, slowest_m) / (0.25 * slowest_m) + 2.0;
  if (flare_m > slowest_m) seconds += std::log(flare_m / slowest_m) / 0.25;
  return seconds;
}

double HoverOverRoofs(const contracts::ObstacleSource& obstacles, const GroundHeight& ground, const Geodetic& deck,
                      const Geodetic& far, double hover_m) {
  const double far_m = far.altitude_m - deck.altitude_m;
  const std::int64_t samples = std::max<std::int64_t>(1, CeilToInteger(GreatCircleDistance(deck, far) / kHoverSampleM));
  double wanted_m = hover_m;
  for (std::int64_t k = 1; k < samples; ++k) {
    const double share = static_cast<double>(k) / static_cast<double>(samples);
    if (share > kHoverWayShare) break;
    const Geodetic place = Between(deck, far, share);
    const std::optional<double> roof_m = obstacles.TopAgl(place.latitude_deg, place.longitude_deg, kHoverSideM);
    if (!roof_m || *roof_m <= 0.0) continue;
    const std::optional<double> ground_m = ground(place.latitude_deg, place.longitude_deg);
    if (!ground_m) continue;
    // The straight line from the hover to the far end has to be this high over the deck here.
    const double needed_m = *ground_m + *roof_m + kRoofMarginM - deck.altitude_m;
    wanted_m = MaxOf(wanted_m, (needed_m - far_m * share) / (1.0 - share));
  }
  if (wanted_m <= hover_m) return hover_m;
  return MaxOf(hover_m, MinOf(std::ceil(wanted_m / 5.0) * 5.0, far_m));
}

// --------------------------------------------------------------------------------------------------------- clearance

TerrainWindow WindowOf(std::shared_ptr<const contracts::TerrainSource> terrain) {
  if (!terrain) return {};
  return [terrain = std::move(terrain)](const PostWindow& window) -> std::optional<TerrainPeak> {
    try {
      return terrain->PeakIn(window);
    } catch (const std::exception& problem) {
      if (!records::IsOneOf(problem, {records::ProblemKind::kSystem, records::ProblemKind::kValue})) throw;
      return std::nullopt;
    }
  };
}

std::size_t RouteClearance::QuestionHash::operator()(const Question& question) const {
  std::uint64_t mixed = 0;
  for (const std::uint64_t part : question) {
    mixed = (mixed ^ part) * 0x9E3779B97F4A7C15u;
    mixed ^= mixed >> 32;
  }
  return static_cast<std::size_t>(mixed);
}

RouteClearance::RouteClearance(std::shared_ptr<const contracts::ObstacleSource> obstacles, GroundHeight ground,
                               double capture_m, TerrainWindow terrain_window)
    : obstacles_(std::move(obstacles)),
      ground_(std::move(ground)),
      terrain_window_(std::move(terrain_window)),
      reads_windows_(terrain_window_ != nullptr),
      require_coverage_(obstacles_ && obstacles_->RequireCoverage()),
      side_m_(MaxOf(60.0, capture_m + 20.0)) {}

std::optional<double> RouteClearance::RoofWithin(double latitude_deg, double longitude_deg, double radius_m) const {
  if (!obstacles_) throw std::logic_error("RouteClearance: there are no buildings to ask about");
  return obstacles_->TopAgl(latitude_deg, longitude_deg, radius_m);
}

TerrainPeak RouteClearance::GroundPeak(double latitude_deg, double longitude_deg, double radius_m,
                                       double unknown_ground_m) const {
  // FABDEM's 1 arcsecond grid interpolates between posts. Include the four boundary posts too, so a roof on a hillside
  // beside a corridor is referenced to the highest terrain in the entire building query.
  constexpr double kPosts = static_cast<double>(kDemPostsPerDegree);
  const double dy = radius_m / kMetresPerDegree;
  const double dx = dy / MaxOf(0.001, std::cos(numeric::Radians(latitude_deg)));
  const PostWindow window{FloorToInteger((latitude_deg - dy) * kPosts), CeilToInteger((latitude_deg + dy) * kPosts),
                          FloorToInteger((longitude_deg - dx) * kPosts), CeilToInteger((longitude_deg + dx) * kPosts), kPosts};
  TerrainPeak peak = PeakIn(window);
  if (peak.missing) peak.height_m = MaxOf(peak.height_m, unknown_ground_m);
  return peak;
}

TerrainPeak RouteClearance::PeakIn(const PostWindow& window) const {
  const Question question{Bits(window.south), Bits(window.north), Bits(window.west), Bits(window.east),
                          Bits(window.posts_per_degree)};
  if (const auto known = peaks_.find(question); known != peaks_.end()) return known->second;
  const TerrainPeak peak = ReadPeak(window);
  Remember(peaks_, question, peak);
  return peak;
}

TerrainPeak RouteClearance::ReadPeak(const PostWindow& window) const {
  if (reads_windows_) {
    if (const std::optional<TerrainPeak> peak = terrain_window_(window)) return *peak;
    // Optional batch readers can be unavailable. Keep every post and the same coverage rules on the ordinary point path,
    // from here on.
    reads_windows_ = false;
  }
  TerrainPeak peak{-kInfinity, false};
  for (std::int64_t row = window.south; row <= window.north; ++row) {
    for (std::int64_t column = window.west; column <= window.east; ++column) {
      const std::optional<double> height =
          ground_(static_cast<double>(row) / window.posts_per_degree, static_cast<double>(column) / window.posts_per_degree);
      if (height) {
        peak.height_m = MaxOf(peak.height_m, *height);
      } else {
        peak.missing = true;
      }
    }
  }
  return peak;
}

StretchFloor RouteClearance::FloorAlong(const Geodetic& a, const Geodetic& b, double unknown_ground_m) const {
  const Question question{Bits(a.latitude_deg), Bits(a.longitude_deg), Bits(b.latitude_deg), Bits(b.longitude_deg),
                          Bits(unknown_ground_m)};
  if (const auto known = stretches_.find(question); known != stretches_.end()) return known->second;
  const StretchFloor floor = Survey(a, b, unknown_ground_m);
  Remember(stretches_, question, floor);
  return floor;
}

StretchFloor RouteClearance::Survey(const Geodetic& a, const Geodetic& b, double unknown_ground_m) const {
  const double length_m = GreatCircleDistance(a, b);
  StretchFloor floor;
  floor.height_m = -kInfinity;
  floor.samples = std::max<std::int64_t>(1, CeilToInteger(length_m / kSampleM));
  const auto count = static_cast<double>(floor.samples);
  // Every point in the strip falls within a midpoint's query radius, including a narrow building between successive samples.
  const double radius_m = side_m_ + length_m / (2.0 * count);
  for (std::int64_t k = 0; k < floor.samples; ++k) {
    const Geodetic middle = Between(a, b, (static_cast<double>(k) + 0.5) / count);
    const std::optional<double> roof_m = RoofWithin(middle.latitude_deg, middle.longitude_deg, radius_m);
    if (!roof_m) {
      if (require_coverage_) throw Unknown("비행 항로 주변 건물 자료 미확인", middle);
      continue;
    }
    ++floor.covered_samples;
    if (*roof_m > 0 || require_coverage_) {
      const TerrainPeak ground = GroundPeak(middle.latitude_deg, middle.longitude_deg, radius_m, unknown_ground_m);
      if (ground.missing && require_coverage_) throw Unknown("비행 항로 주변 지형 자료 미확인", middle);
      if (ground.missing) ++floor.terrain_fallback_samples;
      floor.height_m = MaxOf(floor.height_m, ground.height_m + *roof_m + kRoofMarginM + kTrackingMarginM);
    }
  }
  return floor;
}

BuildingClearance RouteClearance::CheckPad(double latitude_deg, double longitude_deg, double deck_m, double unknown_ground_m,
                                           std::string_view label) const {
  const std::string pad(label);
  const std::optional<double> roof_m = RoofWithin(latitude_deg, longitude_deg, kPadRadiusM);
  if (!roof_m && require_coverage_) throw Unknown(pad + ": FATO 건물 자료 미확인", {latitude_deg, longitude_deg});
  const bool built = roof_m && *roof_m != 0;
  TerrainPeak ground;
  if (built || require_coverage_) ground = GroundPeak(latitude_deg, longitude_deg, kPadRadiusM, unknown_ground_m);
  if (ground.missing && require_coverage_) throw Unknown(pad + ": FATO 지형 자료 미확인", {latitude_deg, longitude_deg});
  if (built && ground.height_m + *roof_m >= deck_m) {
    throw std::invalid_argument(pad + ": FATO 수직 경로 " + FixedText(kPadRadiusM, 0) +
                                " m 안에 데크 높이 이상의 건물이 있습니다");
  }
  BuildingClearance found;
  found.samples = 1;
  found.covered_samples = roof_m ? 1 : 0;
  found.terrain_fallback_samples = ground.missing ? 1 : 0;
  return found;
}

void RouteClearance::CheckPads(const std::vector<std::shared_ptr<Phase>>& phases, const PadGround& pad_ground) const {
  for (const std::shared_ptr<Phase>& phase : phases) {
    if (!IsVertical(phase->stage)) continue;
    if (phase->points.empty()) throw std::out_of_range("list index out of range");
    const bool takeoff = phase->stage == FlightStage::kTakeoff;
    const Geodetic& pad = takeoff ? phase->points.front() : phase->points.back();
    phase->detail.building_clearance =
        std::make_shared<BuildingClearance>(CheckPad(pad.latitude_deg, pad.longitude_deg, pad.altitude_m,
                                                     takeoff ? pad_ground.takeoff_m : pad_ground.landing_m, phase->label));
  }
}

void RouteClearance::Protect(std::vector<std::shared_ptr<Phase>>& phases, double unknown_ground_m,
                             const PadGround& pad_ground) const {
  CheckPads(phases, pad_ground);
  // A complete survey rejects unknown elevations, so the endpoint ground estimate is irrelevant. All flights can reuse the
  // same corridor scan.
  if (require_coverage_) unknown_ground_m = 0.0;

  std::vector<ProfilePoint> line;
  std::vector<ProfileSection> sections;
  for (std::size_t index = 0; index < phases.size(); ++index) {
    Phase& phase = *phases[index];
    if (!IsForward(phase.stage) || phase.points.size() < 2) continue;
    const std::size_t first = line.size();
    line.push_back({phase.points.front(), line.empty() ? 0.0 : line.back().mark_m, -kInfinity, true});
    BuildingClearance found;
    found.clearance_m = kRoofMarginM;
    for (std::size_t leg = 1; leg < phase.points.size(); ++leg) {
      const Geodetic& a = phase.points[leg - 1];
      const Geodetic& b = phase.points[leg];
      const double length_m = GreatCircleDistance(a, b);
      const std::int64_t spans = std::max<std::int64_t>(1, CeilToInteger(length_m / kProfileSpanM));
      const auto count = static_cast<double>(spans);
      for (std::int64_t k = 1; k <= spans; ++k) {
        const Geodetic end = k == spans ? b : Between(a, b, static_cast<double>(k) / count);
        const StretchFloor floor = FloorAlong(line.back().place, end, unknown_ground_m);
        line.back().floor_m = MaxOf(line.back().floor_m, floor.height_m);
        line.push_back({end, line.back().mark_m + length_m / count, floor.height_m, k == spans});
        found.samples += floor.samples;
        found.covered_samples += floor.covered_samples;
        found.terrain_fallback_samples += floor.terrain_fallback_samples;
      }
    }
    sections.push_back({index, first, line.size() - 1});
    phase.detail.building_clearance = std::make_shared<BuildingClearance>(found);
  }
  if (sections.empty()) return;

  SpreadFloors(line);
  std::vector<double> heights;
  heights.reserve(line.size());
  for (const ProfilePoint& point : line) heights.push_back(MaxOf(point.place.altitude_m, point.floor_m));

  for (const ProfileSection& section : sections) {
    std::shared_ptr<Phase>& phase = phases[section.phase];
    double rise_m = heights[section.first] - line[section.first].place.altitude_m;
    for (std::size_t k = section.first + 1; k <= section.last; ++k)
      rise_m = MaxOf(rise_m, heights[k] - line[k].place.altitude_m);
    if (rise_m <= 0.001) continue;
    phase->detail.building_clearance->maximum_raise_m = RoundToDigits(rise_m, 2);
    std::vector<Geodetic> path;
    for (std::size_t k = section.first; k <= section.last; ++k) {  // both ends are points of the plan
      if (line[k].planned || Bends(line, heights, k)) {
        path.push_back({line[k].place.latitude_deg, line[k].place.longitude_deg, heights[k]});
      }
    }
    phase = std::make_shared<Phase>(phase->stage_name, phase->label, std::move(path), phase->duration_s, phase->speed_mps,
                                    phase->detail);
  }

  // Rise over the departure pad before moving, and keep the arrival roof clearance until directly over the pad. The wheel
  // contact points stay fixed.
  for (std::shared_ptr<Phase>& phase : phases) {
    if (!IsVertical(phase->stage)) continue;
    const bool takeoff = phase->stage == FlightStage::kTakeoff;
    std::vector<Geodetic> path{phase->points.front(), phase->points.back()};
    Geodetic& over_pad = takeoff ? path.back() : path.front();
    const double height_m = takeoff ? heights.front() : heights.back();
    if (phase->points.size() == 2 && over_pad.altitude_m == height_m) continue;
    over_pad.altitude_m = height_m;
    double raise_m = path[0].altitude_m - phase->points[0].altitude_m;
    if (phase->points.size() > 1) raise_m = MaxOf(raise_m, path[1].altitude_m - phase->points[1].altitude_m);
    phase->detail.building_clearance->maximum_raise_m = RoundToDigits(raise_m, 2);
    const double seconds = std::fabs(path[1].altitude_m - path[0].altitude_m) / MaxOf(0.1, phase->speed_mps);
    phase = std::make_shared<Phase>(phase->stage_name, phase->label, std::move(path), seconds, phase->speed_mps, phase->detail);
  }
}

}  // namespace aerodt::engine::simulation
