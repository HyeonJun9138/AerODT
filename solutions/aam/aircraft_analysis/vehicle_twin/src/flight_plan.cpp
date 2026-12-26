#include "aerodt/solutions/aam/aircraft_analysis/flight_plan.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <stdexcept>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::contracts::WindVelocity;
using engine::control::TransitionMethodNamed;
using flight_simulation::RouteWaypoint;
using foundation::numeric::ClampOf;
using foundation::numeric::GeneralText;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::RoundToInteger;
using foundation::numeric::Sum;
using foundation::records::Json;

namespace {

constexpr std::array<std::string_view, 5> kHeightShapes{"hold", "climb", "descend", "bump", "dip"};
constexpr std::array<std::string_view, 3> kPaces{"slow", "normal", "fast"};
constexpr PaceFactors kPaceFactors[]{{0.6, 0.5}, {1.0, 1.0}, {1.6, 2.0}};
constexpr std::array<std::string_view, 5> kDepartureMethods{"auto", "nacelle", "pitch", "attitude", "staged"};
constexpr double kCruiseFactors[]{0.9, 1.0, 1.1, 1.2};

template <typename Kind, std::size_t Count>
[[nodiscard]] std::optional<Kind> Named(const std::array<std::string_view, Count>& names, std::string_view name) {
  const auto found = std::ranges::find(names, name);
  if (found == names.end()) return std::nullopt;
  return static_cast<Kind>(found - names.begin());
}

[[noreturn]] void Refuse(const std::string& reason) { throw std::invalid_argument(reason); }

// The choices of the form that are no numbers.
void CheckChoices(const Json& plan, std::span<const std::string> return_methods) {
  const auto among = [](const auto& names) {
    return [&names](std::string_view name) { return std::ranges::find(names, name) != std::ranges::end(names); };
  };
  const auto procedure = [](std::string_view name) {
    return name == "custom" || std::ranges::any_of(Procedures(), [&](const auto& known) { return known.id == name; });
  };
  const auto check = [&](std::string_view field, std::string_view word, const auto& offered) {
    const Json& chosen = plan.At(field);
    if (!chosen.IsText() || !offered(chosen.AsText())) Refuse(std::string(word) + " 선택을 확인하세요.");
  };
  check("height_shape", "천이 중 고도", among(kHeightShapes));
  check("pace", "천이 속도", among(kPaces));
  check("method", "천이 방식", among(kDepartureMethods));
  check("return_method", "복귀 방식", among(return_methods));
  check("departure_procedure", "출발 천이 절차", procedure);
  check("arrival_procedure", "도착 역천이 절차", [&](std::string_view name) { return name == "mirror" || procedure(name); });
}

void CheckHeights(const Json& record) {
  const FlightPlan plan = FlightPlan::FromRecord(record);
  const auto check = [&](const std::string& procedure, const std::optional<ProcedureLevels>& levels, double low_m,
                         std::string_view end) {
    if ((procedure == "T4" || procedure == "T5") && low_m >= plan.cruise_altitude_m) {
      Refuse(procedure + " 절차의 " + std::string(end) + " 고도는 순항 고도보다 낮아야 합니다.");
    }
    if (levels && !(kLowestConversionM <= levels->wing_entry_m && levels->wing_entry_m <= kCeilingM)) {
      Refuse(procedure + " 천이 고도를 " + GeneralText(kLowestConversionM) + "~" + GeneralText(kCeilingM) + " m 안으로 설정하세요.");
    }
  };
  check(plan.departure, plan.departure_levels, plan.transition_altitude_m, "이륙");
  check(plan.arrival, plan.arrival_levels, plan.arrival_altitude_m, "도착");
  if (plan.departure != "custom") return;
  const bool goes_down = plan.height_shape == HeightShape::kDescend || plan.height_shape == HeightShape::kDip;
  const bool goes_up = plan.height_shape == HeightShape::kClimb || plan.height_shape == HeightShape::kBump;
  if (goes_down && plan.transition_altitude_m - plan.height_change_m < kLowestConversionM) {
    Refuse("하강 천이는 천이 고도에서 고도 변화량을 뺀 값이 15 m 이상이어야 합니다.");
  }
  if (goes_up && plan.transition_altitude_m + plan.height_change_m > kCeilingM) {
    Refuse("상승 천이의 최고 고도는 " + GeneralText(kCeilingM) + " m 이하여야 합니다.");
  }
}

}  // namespace

std::optional<HeightShape> HeightShapeNamed(std::string_view name) { return Named<HeightShape>(kHeightShapes, name); }
std::optional<ConversionPace> ConversionPaceNamed(std::string_view name) { return Named<ConversionPace>(kPaces, name); }
PaceFactors FactorsOf(ConversionPace pace) { return kPaceFactors[static_cast<std::size_t>(pace)]; }
std::span<const std::string_view> DepartureMethods() { return kDepartureMethods; }

const Json& DefaultPlan() {
  static const Json plan = Json::Object({{"transition_altitude_m", 50}, {"hover_s", 6}, {"height_shape", "hold"},
                                         {"height_change_m", 10}, {"method", "auto"}, {"pace", "normal"},
                                         {"cruise_altitude_m", 300}, {"cruise_speed_mps", Json()}, {"return_method", "auto"},
                                         {"arrival_altitude_m", 30}, {"departure_procedure", "custom"},
                                         {"arrival_procedure", "mirror"}});
  return plan;
}

std::vector<std::int64_t> OfferedCruiseSpeeds(double cruise_mps) {
  std::vector<std::int64_t> speeds;
  for (const double factor : kCruiseFactors) speeds.push_back(RoundToInteger(cruise_mps * factor));
  return speeds;
}

std::vector<PlanRange> PlanRanges(const Json& profile) {
  const auto speeds = OfferedCruiseSpeeds(profile.At("cruise_mps").AsReal());
  return {{"transition_altitude_m", "천이 고도", kLowestConversionM, kCeilingM},
          {"cruise_altitude_m", "순항 고도", kLowestConversionM, kCeilingM},
          {"arrival_altitude_m", "도착 고도", kLowestConversionM, kCeilingM},
          {"height_change_m", "고도 변화량", 0.0, kCeilingM - kLowestConversionM},
          {"hover_s", "호버 시간", 0.0, kMaxFlightS},
          {"cruise_speed_mps", "순항 속도", profile.At("full_tilt_mps").AsReal(),
           static_cast<double>(*std::ranges::max_element(speeds))}};
}

Json CheckPlan(const Json& profile, std::span<const std::string> return_methods, const Json& raw) {
  if (!raw.IsNull() && !raw.IsRecord()) Refuse("임무 프로파일 형식을 확인하세요.");
  Json plan = DefaultPlan();
  if (const Json* const height = profile.Find("test_cruise_altitude_m")) plan.Set("cruise_altitude_m", *height);
  if (raw.IsRecord()) {
    for (const auto& [name, value] : raw.AsRecord().Members()) {
      if (!plan.Contains(name)) Refuse("임무 프로파일 항목을 확인하세요.");
      plan.Set(name, value);
    }
  }
  if (plan.At("cruise_speed_mps").IsNull()) plan.Set("cruise_speed_mps", RoundToInteger(profile.At("cruise_mps").AsReal()));
  for (const PlanRange& field : PlanRanges(profile)) {
    const Json& value = plan.At(field.field);
    if (!value.IsNumber() || !(field.low <= value.AsReal() && value.AsReal() <= field.high)) {
      Refuse(std::string(field.word) + " 입력 범위는 " + GeneralText(field.low) + "~" + GeneralText(field.high) + "입니다.");
    }
  }
  CheckChoices(plan, return_methods);
  CheckHeights(plan);
  return plan;
}

FlightPlan FlightPlan::FromRecord(const Json& record) {
  const auto known = [&](std::string_view field, const auto& named) {
    const auto kind = named(record.At(field).AsText());
    if (!kind) throw std::invalid_argument("Unknown " + std::string(field) + " of a plan: " + record.At(field).AsText());
    return *kind;
  };
  FlightPlan plan;
  plan.transition_altitude_m = record.At("transition_altitude_m").AsReal();
  plan.hover_s = record.At("hover_s").AsReal();
  plan.height_shape = known("height_shape", HeightShapeNamed);
  plan.height_change_m = record.At("height_change_m").AsReal();
  plan.method = known("method", TransitionMethodNamed);
  plan.pace = known("pace", ConversionPaceNamed);
  plan.cruise_altitude_m = record.At("cruise_altitude_m").AsReal();
  plan.cruise_speed_mps = record.At("cruise_speed_mps").AsReal();
  plan.return_method = known("return_method", TransitionMethodNamed);
  plan.arrival_altitude_m = record.At("arrival_altitude_m").AsReal();
  std::tie(plan.departure, plan.arrival) =
      ProcedureIds(record.TextOr("departure_procedure", "custom"), record.TextOr("arrival_procedure", "mirror"));
  plan.departure_levels = LevelsOf(plan.departure, plan.transition_altitude_m, plan.cruise_altitude_m, plan.height_change_m);
  plan.arrival_levels = LevelsOf(plan.arrival, plan.arrival_altitude_m, plan.cruise_altitude_m, plan.height_change_m);
  return plan;
}

Json PlanTuning(std::string_view model, const Json& profile, const FlightPlan& plan, const Json& controller) {
  Json preset = Json::Object();
  if (controller.IsRecord()) {
    for (const auto& [name, part] : controller.AsRecord().Members()) {
      const bool tunes = name == "limits" || name == "profile" || name == "handling" || name == "gains";
      if (tunes && part.Truthy()) preset.Set(name, part);
    }
  }
  for (const char* const part : {"profile", "gains"}) {
    if (!preset.Contains(part)) preset.Set(part, Json::Object());
  }
  Json& values = preset.At("profile");
  Json& gains = preset.At("gains");
  const PaceFactors pace = FactorsOf(plan.pace);
  if (plan.cruise_speed_mps != values.Get("cruise_mps", profile.At("cruise_mps")).AsReal()) {
    values.Set("cruise_mps", plan.cruise_speed_mps);
  }
  // The small aircraft's conversion stalls short of its cruise speed when its acceleration limit is lowered (at 0.9 of it
  // already); its slow pace is its nacelles' alone.
  const double acceleration = MaxOf(pace.acceleration, model == "kp2c_v21" ? 1.0 : 0.0);
  if (acceleration != 1) {
    // Both limits default to the acceleration limit in the controller. Preserve them before adjusting the pace of the forward
    // conversion.
    const Json nominal = values.Get("acceleration_limit_mps2", profile.At("acceleration_limit_mps2"));
    for (const char* const limit : {"deceleration_limit_mps2", "hover_acceleration_limit_mps2"}) {
      if (!values.Contains(limit)) values.Set(limit, profile.Get(limit, nominal));
    }
    values.Set("acceleration_limit_mps2", nominal.AsReal() * acceleration);
  }
  if (pace.tilt != 1) {
    const double own = profile.At("tilt_rate_deg_s").AsReal();
    const double rate = gains.RealOr("tilt_rate_deg_s", own) * pace.tilt;
    gains.Set("tilt_rate_deg_s", ClampOf(rate, 0.4 * own, 2 * own));
    if (pace.tilt > 1) values.Set("conversion_tilt_rate_deg_s", gains.At("tilt_rate_deg_s"));
  }
  Json kept = Json::Object();
  for (const auto& [name, part] : preset.AsRecord().Members()) {
    if (part.Truthy()) kept.Set(name, part);
  }
  return kept;
}

double ApproachSpeedMps(double full_tilt_mps, const FlightPlan& plan) {
  return MinOf(plan.cruise_speed_mps, kApproachShare * full_tilt_mps);
}

double ConversionHeightM(HeightShape shape, double base_m, double change_m, double progress) {
  progress = ClampOf(progress, 0.0, 1.0);
  const double eased = progress * progress * (3 - 2 * progress);
  switch (shape) {
    case HeightShape::kClimb: return base_m + change_m * eased;
    case HeightShape::kDescend: return base_m - change_m * eased;
    case HeightShape::kBump: return base_m + change_m * std::sin(kPi * progress);
    case HeightShape::kDip: return base_m - change_m * std::sin(kPi * progress);
    case HeightShape::kHold: break;
  }
  return base_m;
}

// ---- the course ---------------------------------------------------------------------------------------------------------

std::vector<RouteWaypoint> FlownWaypoints(std::span<const CourseWaypoint> waypoints) {
  std::vector<RouteWaypoint> flown;
  for (const CourseWaypoint& point : waypoints) {
    flown.push_back({point.id, point.label, point.label_en, point.place.north_m, point.place.east_m, point.altitude_m, {}});
    if (point.arc) flown.back().arc = {point.arc->centre.north_m, point.arc->centre.east_m, point.arc->radius_m, point.arc->sweep_deg};
  }
  return flown;
}

ProfileCourse CourseOf(std::span<const RouteCorner> corners, const FlightPlan& plan, std::optional<double> approach_mps) {
  ProfileCourse course;
  course.waypoints =
      RouteWaypoints(corners, plan.cruise_altitude_m, plan.cruise_speed_mps, kRouteTurnAccelMps2, approach_mps);
  course.track = flight_simulation::GroundTrack(FlownWaypoints(course.waypoints));
  course.track[1].altitude_m = plan.transition_altitude_m;
  course.track[course.track.size() - 2].altitude_m = plan.arrival_altitude_m;
  return course;
}

std::vector<double> LegLengths(std::span<const RouteWaypoint> waypoints) {
  std::vector<double> lengths;
  double north = 0.0, east = 0.0;
  for (const RouteWaypoint& point : waypoints) {
    lengths.push_back(point.arc ? std::fabs(Radians(point.arc->sweep_deg)) * point.arc->radius_m
                                : Hypot(point.north_m - north, point.east_m - east));
    north = point.north_m;
    east = point.east_m;
  }
  return lengths;
}

double CruiseWindDelayS(std::span<const RouteWaypoint> waypoints, std::span<const double> lengths_m, double cruise_mps,
                        double wind_north_mps, double wind_east_mps) {
  if (wind_north_mps == 0.0 && wind_east_mps == 0.0) return 0.0;
  double last_north = 0.0, last_east = 0.0, seconds = 0.0;
  for (std::size_t leg = 0; leg < std::min(waypoints.size(), lengths_m.size()); ++leg) {
    const RouteWaypoint& point = waypoints[leg];
    // Of an arc the mean direction, and its true length.
    const double course = std::atan2(point.east_m - last_east, point.north_m - last_north);
    last_north = point.north_m;
    last_east = point.east_m;
    const double north = std::cos(course), east = std::sin(course);
    const double along = wind_north_mps * north + wind_east_mps * east;
    const double across = wind_east_mps * north - wind_north_mps * east;
    // Reserve the airspeed component needed to cancel drift. An untrackable leg keeps the existing timeout instead of granting
    // an infinite delay.
    if (std::fabs(across) >= cruise_mps) return 0.0;
    const double ground = along + std::sqrt(cruise_mps * cruise_mps - across * across);
    if (ground <= 0.0) return 0.0;
    seconds += lengths_m[leg] / ground;
  }
  return MaxOf(0.0, seconds - Quotient(Sum(lengths_m), cruise_mps));
}

double SustainedTailwind(double previous_mps, const WindVelocity& wind_mps, const WindVelocity& mean_mps, double north,
                         double east, double dt_s, double time_constant_s) {
  const double along = (wind_mps[0] - mean_mps[0]) * north + (wind_mps[1] - mean_mps[1]) * east;
  const double weight = -std::expm1(Quotient(-MaxOf(0.0, dt_s), time_constant_s));
  return previous_mps * (1.0 - weight) + along * weight;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
