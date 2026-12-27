#include "aerodt/solutions/aam/mission/route_eta.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <cstdint>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using engine::simulation::Geodetic;
using engine::simulation::Phase;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using models::FlightStage;
using models::OnGround;

constexpr double kTurnFromDeg = 5.0;  // a smaller change of direction costs no time

struct Leg {
  double distance_m{};
  double climb_m{};
  std::optional<double> bearing_deg;  // nothing when the leg only goes up or down
};
Leg LegBetween(const Geodetic& a, const Geodetic& b) {
  const double north = (b.latitude_deg - a.latitude_deg) * kMetresPerDegree;
  const double east =
      (b.longitude_deg - a.longitude_deg) * kMetresPerDegree * std::cos(Radians((a.latitude_deg + b.latitude_deg) * 0.5));
  Leg leg{Hypot(north, east), b.altitude_m - a.altitude_m, std::nullopt};
  if (leg.distance_m > 0.1) leg.bearing_deg = Degrees(std::atan2(east, north));
  return leg;
}

// The point the first leg leads to: the one behind the observed segment, or the last one of the phase.
std::size_t NextPoint(std::int64_t segment_index, std::size_t count) {
  auto at = std::min(segment_index + 1, static_cast<std::int64_t>(count) - 1);
  if (at < 0) at += static_cast<std::int64_t>(count);  // counted from the end
  return static_cast<std::size_t>(std::max<std::int64_t>(at, 0));
}

// How an aircraft moves from leg to leg while its time is counted.
struct Motion {
  double speed_mps{};
  double bearing_deg{};
};

// ---- what makes two questions the same ----

std::vector<const Phase*> WayToTheQueue(const Route& route) {
  const std::size_t end = std::min(route.descent_index.value_or(route.phases.size()), route.phases.size());
  std::vector<const Phase*> way;
  way.reserve(end);
  for (std::size_t at = 0; at < end; ++at) {
    if (!OnGround(route.phases[at]->stage)) way.push_back(route.phases[at].get());
  }
  return way;
}

bool SamePhase(const Phase* a, const Phase* b) {
  return a == b || (a->stage_name == b->stage_name && a->speed_mps == b->speed_mps &&
                    std::ranges::equal(a->points, b->points, SamePlace));
}

class Hasher {
 public:
  void Add(std::size_t value) {
    hash_ = (hash_ ^ value) * 0x9E3779B97F4A7C15ull;
    hash_ ^= hash_ >> 32;
  }
  void Add(double value) { Add(static_cast<std::size_t>(std::bit_cast<std::uint64_t>(value + 0.0))); }  // -0.0 equals 0.0
  void Add(const std::string& text) { Add(std::hash<std::string>{}(text)); }
  [[nodiscard]] std::size_t Value() const { return hash_; }

 private:
  std::size_t hash_{0x243F6A8885A308D3ull};
};

}  // namespace

LegTime TravelTime(double distance_m, double initial_speed_mps, double target_speed_mps, double acceleration_mps2) {
  if (distance_m <= 0) return {0.0, initial_speed_mps};
  const double target = MaxOf(0.1, target_speed_mps);
  const double initial = MaxOf(0.0, initial_speed_mps);
  if (initial == target) return {distance_m / target, target};
  const double sign = target >= initial ? 1.0 : -1.0;
  const double squares = foundation::numeric::Power(target, 2) - foundation::numeric::Power(initial, 2);
  const double ramp_distance = std::abs(squares) / (2 * acceleration_mps2);
  if (distance_m < ramp_distance) {
    const double final_square = foundation::numeric::Power(initial, 2) + sign * 2 * acceleration_mps2 * distance_m;
    const double final_speed = std::sqrt(MaxOf(0.0, final_square));
    return {std::abs(final_speed - initial) / acceleration_mps2, final_speed};
  }
  return {std::abs(target - initial) / acceleration_mps2 + (distance_m - ramp_distance) / target, target};
}

namespace {

// `path`, when somebody wants it, gets the end of every leg.
double SecondsAlong(const Route& route, const PilotPolicy& policy, const models::EtaPerformance& timing,
                    const EtaObservation& observed, std::vector<TimedPoint>* path) {
  const double acceleration = MinOf(timing.acceleration_mps2, MaxOf(0.1, policy.approach_brake_mps2));
  const double turn_limit = timing.turn_speed_mps;
  const auto& velocity = observed.velocity_ned_mps;
  Motion now{velocity ? Hypot((*velocity)[0], (*velocity)[1]) : 0.0, observed.heading_deg.value_or(0.0)};
  if (now.speed_mps > 1.0) now.bearing_deg = Degrees(std::atan2((*velocity)[1], (*velocity)[0]));

  double total = 0.0;
  bool on_the_wing = false;
  const auto end = observed.end_index.value_or(static_cast<std::int64_t>(route.phases.size()));
  for (std::int64_t index = observed.first_index; index < end; ++index) {
    const Phase& phase = *route.phases.at(static_cast<std::size_t>(index));
    const bool taxi_out = phase.stage == FlightStage::kGateOut;
    if (OnGround(phase.stage) && !(observed.position && taxi_out)) continue;
    const std::vector<Geodetic>& points = phase.points;
    const bool from_position = observed.position && !points.empty() && (index == observed.first_index || taxi_out);
    const double requested = MaxOf(0.1, phase.speed_mps);
    const double target =
        phase.stage == FlightStage::kDescent ? MinOf(requested, policy.approach_horizontal_speed_mps) : requested;
    const std::size_t next = from_position ? NextPoint(observed.segment_index, points.size()) : 1;
    for (std::size_t to = next; to < points.size(); ++to) {
      const bool first_of_phase = to == next;
      const bool first = first_of_phase && index == observed.first_index;
      const Leg leg = LegBetween(first_of_phase && from_position ? *observed.position : points[to - 1], points[to]);
      double rate = phase.stage == FlightStage::kLanding ? policy.landing_rate_mps
                    : leg.climb_m < 0                    ? policy.descent_rate_mps
                                                         : policy.climb_rate_mps;
      if (leg.distance_m < 0.1) rate = MinOf(rate, requested);

      double level_s = 0.0;
      if (leg.bearing_deg) {
        const double angle = std::abs(FloorModulo(*leg.bearing_deg - now.bearing_deg + 180.0, 360.0) - 180.0);
        if (angle > kTurnFromDeg) {
          const double turn_speed = MinOf(MaxOf(now.speed_mps, target), turn_limit);
          total += Radians(angle) * MaxOf(1.0, turn_speed) / timing.turn_acceleration_mps2;
          now.speed_mps = MinOf(now.speed_mps, turn_speed);
        }
        now.bearing_deg = *leg.bearing_deg;
        const LegTime level = TravelTime(leg.distance_m, now.speed_mps, target, acceleration);
        level_s = level.seconds;
        now.speed_mps = level.end_speed_mps;
      } else {
        now.speed_mps = 0.0;
      }
      double vertical_s = std::abs(leg.climb_m) / MaxOf(0.1, rate);
      if (first && velocity && std::abs(leg.climb_m) > 0.1) {
        // It climbs or sinks already: from the rate it has, and back first when it goes the wrong way.
        const double down = (*velocity)[2];
        const double initial = leg.climb_m > 0 ? -down : down;
        vertical_s = TravelTime(std::abs(leg.climb_m), MaxOf(0.0, initial), rate, acceleration).seconds;
        if (initial < 0) vertical_s += std::abs(initial) / acceleration;
      }
      total += MaxOf(level_s, vertical_s);
      if ((phase.stage == FlightStage::kClimb || phase.stage == FlightStage::kCruise) && target > turn_limit && !on_the_wing) {
        const double share_left = observed.tilt_deg ? ClampOf(1.0 - *observed.tilt_deg / 90.0, 0.0, 1.0) : 1.0;
        total += timing.transition_s * share_left;
        on_the_wing = true;
      }
      if (path) path->push_back({total, points[to]});
    }
  }
  // The queue comes after the rotors have turned up again. That time counts once, also for an aircraft that is seen in
  // cruise already.
  if (on_the_wing) total += MaxOf(timing.transition_s, policy.reverse_transition_s);
  return MaxOf(0.0, total);
}

}  // namespace

double RemainingSeconds(const Route& route, const PilotPolicy& policy, const models::EtaPerformance& timing,
                        const EtaObservation& observed) {
  return SecondsAlong(route, policy, timing, observed, nullptr);
}

std::vector<TimedPoint> TimedPath(const Route& route, const PilotPolicy& policy, const models::EtaPerformance& timing,
                                  const EtaObservation& observed, const Geodetic& from) {
  std::vector<TimedPoint> path{{0.0, from}};
  SecondsAlong(route, policy, timing, observed, &path);
  return path;
}

std::vector<TimedPoint> EntryPath(const Route& route, const PilotPolicy& policy, const models::EtaPerformance& timing,
                                  EtaObservation observed) {
  if (!route.descent_index || observed.first_index >= static_cast<std::int64_t>(*route.descent_index)) return {};
  observed.end_index = static_cast<std::int64_t>(*route.descent_index);
  const Geodetic from =
      observed.position ? *observed.position : route.phases.at(static_cast<std::size_t>(observed.first_index))->points.at(0);
  return TimedPath(route, policy, timing, observed, from);
}

bool EntryEstimates::Question::operator==(const Question& other) const {
  if (hash != other.hash || heading_deg != other.heading_deg || weather != other.weather) return false;
  if (policy != other.policy && *policy != *other.policy) return false;
  return route == other.route || (route->flight_model == other.route->flight_model &&
                                  std::ranges::equal(WayToTheQueue(*route), WayToTheQueue(*other.route), SamePhase));
}

EntryEstimates::EntryEstimates(std::shared_ptr<const models::FlightModelCatalog> models, const PilotPolicy& policy)
    : models_(std::move(models)), policy_(std::make_shared<const PilotPolicy>(policy)) {}

EntryEstimates::Question EntryEstimates::QuestionOf(const EntryRequest& request) const {
  static_cast<void>(models_->TimingOf(request.route->flight_model));  // refuses an unknown model before anything is looked up
  Question question{.route = request.route,
                    .heading_deg = foundation::numeric::RoundToDigits(request.heading_deg.value_or(0.0), 3),
                    .policy = policy_,
                    .weather = weather_};
  Hasher hash;
  hash.Add(question.route->flight_model.value_or(std::string()));
  for (const Phase* const phase : WayToTheQueue(*question.route)) {
    hash.Add(phase->stage_name);
    hash.Add(phase->speed_mps);
    for (const Geodetic& point : phase->points) {
      hash.Add(point.latitude_deg);
      hash.Add(point.longitude_deg);
      hash.Add(point.altitude_m);
    }
  }
  hash.Add(question.heading_deg);
  question.hash = hash.Value();
  return question;
}

std::optional<double> EntryEstimates::Known(const EntryRequest& request) const {
  const auto found = kept_.find(QuestionOf(request));
  return found == kept_.end() ? std::nullopt : std::optional<double>(found->second);
}

double EntryEstimates::Estimate(const EntryRequest& request) { return Answer(QuestionOf(request), request); }

double EntryEstimates::Answer(const Question& question, const EntryRequest& request) {
  if (const auto found = kept_.find(question); found != kept_.end()) return found->second;
  if (kept_.size() >= kMostKept) kept_.clear();
  EtaObservation to_the_queue;
  to_the_queue.heading_deg = request.heading_deg;
  if (request.route->descent_index) to_the_queue.end_index = static_cast<std::int64_t>(*request.route->descent_index);
  const models::EtaPerformance& timing = models_->TimingOf(request.route->flight_model);
  const double seconds = RemainingSeconds(*request.route, *policy_, timing, to_the_queue);
  kept_.emplace(question, seconds);
  return seconds;
}

std::vector<double> EntryEstimates::EstimateMany(std::span<const EntryRequest> requests, const Progress& progress) {
  std::vector<Question> questions;
  questions.reserve(requests.size());
  std::unordered_map<Question, std::size_t, HashOf> places;  // of each different question in `different`
  std::vector<std::size_t> different;                        // the last request with it
  for (std::size_t at = 0; at < requests.size(); ++at) {
    questions.push_back(QuestionOf(requests[at]));
    const auto [place, added] = places.try_emplace(questions.back(), different.size());
    if (added) {
      different.push_back(at);
    } else {
      different[place->second] = at;
    }
  }
  const int total = static_cast<int>(different.size());
  if (progress && total > 0) progress(0, total);
  for (int done = 0; done < total; ++done) {
    const std::size_t at = different[static_cast<std::size_t>(done)];
    Answer(questions[at], requests[at]);
    if (progress) progress(done + 1, total);
  }
  std::vector<double> answers;
  answers.reserve(requests.size());
  for (std::size_t at = 0; at < requests.size(); ++at) answers.push_back(Answer(questions[at], requests[at]));
  return answers;
}

}  // namespace aerodt::solutions::aam::mission
