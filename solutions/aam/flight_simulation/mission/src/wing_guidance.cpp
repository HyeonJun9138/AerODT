#include "aerodt/solutions/aam/flight_simulation/wing_guidance.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <vector>

#include "aerodt/engine/runtime/kp2_wind.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/numeric/headings.hpp"

namespace aerodt::solutions::aam::flight_simulation {

using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::TurnTo;

namespace {

// It moves off this high above whatever stands within this distance ahead: by then it is on its wing.
constexpr double kAheadM = 2000.0;
constexpr double kClimbBeginsM = 200.0;  // it is on its way so far before it climbs
constexpr double kOverRoofsM = 25.0;  // and the trees of the hills, which the ground knows nothing of
constexpr double kBesideM = 30.0;
// The nose may turn by this much before the way ahead is looked at again.
constexpr double kLookAgainDeg = 3.0;
constexpr double kLeavesDeg = 6.0;  // and be so far off when it leaves: it comes back while it speeds up
constexpr double kRiseTurnDegS = 8.0;
constexpr double kTurnsOnS = 3.0;  // after the key was let go
// The last metres of a lift are left to the height hold. So is the room under the ceiling.
constexpr double kThereM = 2.0;
constexpr double kUnderCeilingM = 10.0;
// By hand it is looked this long ahead for hills and roofs, and it begins to climb while a part of its climb is enough to pass
// over them.
constexpr double kLookAheadS = 75.0;
constexpr double kLookEveryS = .5;
constexpr double kLookStepM = 100.0;
constexpr double kBesideTheWayM = 10.0;
constexpr double kShareOfClimb = .8;
// Whatever it could not even pass this close with nearly all of its climb is too steep for it.
constexpr double kAllOfClimb = .95;
// Until its wing carries it, it is sure of no more than this share of both.
constexpr double kSpeedsUp = .6;
// And there it turns by half: the rotors of an air taxi that also had to speed up gave their all, its nacelles went forward
// without the speed for it, and it fell. At this share of its slowest speed the turn begins to grow.
constexpr double kHalfTurn = .5;
constexpr double kTurnsMoreAt = .9;
constexpr double kPassesM = 10.0;
// A turn by hand goes on for so long after the hand has let go.
constexpr double kRollsOutS = 4.0;
// So far behind the climb it needs to pass over what stands ahead, a turn by hand gets less, and none.
constexpr double kTurnsLessMps = 1.0;
constexpr double kTurnsNoMoreMps = 2.5;
// It comes back to its rotors this much earlier than it has to in front of something it may not or cannot fly over.
constexpr double kClosedM = 300.0;
constexpr double kBeyondItsStopM = 100.0;
constexpr double kHeightPerS = .35;
// On its wing it stays this high over the ground and over the start, and a fast descent ends here.
constexpr double kLeastHeightM = 20.0;
constexpr double kSpeedChangeMps2 = 1.5;
constexpr double kBrakeMps2 = 1.5;
// On its way home it looks for hills and roofs so far to both sides. While it brakes there the wind from the side no longer moves it:
// it goes where its nose points, this share of the angle between the two away from its straight way.
constexpr double kBesideHomeM = 100.0;
constexpr double kShareOfNose = .6;
constexpr double kTurnPerS = .5;        // of the heading error, on the way home
constexpr double kHomeHeadingDeg = 3.0;
// In a hover across a strong wind the rotors may have to give their all: then it goes up first and turns after that. The wind may
// also keep the nose from the way home. Once that comes no nearer for so long, it leaves, and turns the rest on the wing.
constexpr double kStrongWindMps = 10.0;
constexpr double kSagM = 5.0;
constexpr double kNearerDeg = 1.0;
constexpr double kNoNearerS = 8.0;
constexpr double kOnItsWayMps = 6.0;
constexpr double kTrackControlMps = 15.;  // full ground-track authority of the wing controller
constexpr double kWorthLiftingM = 5.0;  // a descent of less is left to the sticks
constexpr double kStillMps = .4;
constexpr double kLiftTurnDegS = 12.0;
constexpr double kMostStepS = .2;
// How fast it closes in on the pad on its rotors, for each metre that is left. An aircraft of tons answers slowly: at the rate of
// a small one it swung over the pad for three quarters of a minute. What the wind leaves over is learnt near the pad.
constexpr double kClosePerS = .2;
constexpr double kFastestCloseMps = 5.5;
constexpr double kAgainstWindPerS2 = .012;
constexpr double kMostAgainstWindMps = 3.0;
constexpr double kTurnsToTheWindMps = 8.0;  // with its gusts

[[nodiscard]] double SpeedOf(const WingGuidance::State& state) { return Hypot(state.north_mps, state.east_mps); }
// Where it goes over the ground; an aircraft that hardly moves goes where its nose points, not where the wind pushes it.
[[nodiscard]] double WayDeg(const WingGuidance::State& state) {
  return SpeedOf(state) > kOnItsWayMps ? Degrees(std::atan2(state.east_mps, state.north_mps)) : state.heading_deg;
}
// The usual sensitivity gives all an aircraft can do on its wing, the gentle one less.
[[nodiscard]] double ShareOf(double limit, double usual) { return MinOf(1.0, limit / usual); }

}  // namespace

void WingGuidance::Begin(Stage stage) {
  if (stage_ == Stage::kOff) aircraft_->SetCruise(true);
  stage_ = stage;
  upright_ = stage == Stage::kLift;
  climbs_over_ = false;
  closed_ahead_ = false;
  least_height_m_ = 0.0;
}

void WingGuidance::Stop() {
  against_wind_mps_ = {};
  if (stage_ == Stage::kOff) return;
  aircraft_->SetCruise(false);
  stage_ = Stage::kOff;
  climbs_over_ = false;
  looked_ahead_at_s_ = 0.0;  // now for the way it needs to stop
  least_height_m_ = 0.0;
}

double WingGuidance::Towards(double altitude_m, double wanted_m) const {
  return ClampOf((wanted_m - altitude_m) * kHeightPerS, -figures_.climb_mps, figures_.climb_mps);
}

engine::contracts::WindVelocity WingGuidance::Wind() const {
  const std::optional<engine::contracts::AircraftWind> wind = aircraft_->Wind();
  return wind ? wind->ned_mps : engine::contracts::WindVelocity{};
}

bool WingGuidance::ComesNearer(double off_deg, bool high_enough, double time_s) {
  if (!high_enough || off_deg < nearest_deg_ - kNearerDeg) {
    nearest_deg_ = off_deg;
    nearer_at_s_ = time_s;
  }
  return time_s - nearer_at_s_ <= kNoNearerS;
}

double WingGuidance::Within(double climb_mps, const State& state, const FlyingField& field) const {
  const double under_ceiling = MinOf(climb_mps, MaxOf(0.0, (ceiling_m_ - state.altitude_m) * kHeightPerS));
  const double floor_m = MaxOf(0.0, field.GroundRise(state.north_m, state.east_m)) + kLeastHeightM;
  return MaxOf(under_ceiling, Towards(state.altitude_m, floor_m));
}

double WingGuidance::AirSpeedOf(const State& state) const {
  const auto measured = aircraft_->Wind();
  const auto wind = measured ? measured->local_ned_mps.value_or(measured->ned_mps) : engine::contracts::WindVelocity{};
  return Hypot(state.north_mps - wind[0], state.east_mps - wind[1]);
}

double WingGuidance::MostTurnDegS(const State& state) const {
  // It is the air that turns a wing. By its way over the ground alone a small one against 15 m/s banked twice as steeply and sank.
  return Degrees(figures_.MostTurnRadps(MaxOf(SpeedOf(state), AirSpeedOf(state))));
}

double WingGuidance::GustMps() const {
  const std::optional<engine::contracts::AircraftWind> wind = aircraft_->Wind();
  const auto gusts = wind && wind->profile ? engine::runtime::GustProfileNamed(*wind->profile) : std::nullopt;
  return gusts ? engine::runtime::GustOf(wind->ned_mps, *gusts) : 0.0;
}

double WingGuidance::LeastSpeedMps() const {
  const double gust_mps = GustMps();
  // A wind of 9 m/s that turned from the side to the tail dropped an AMVLab at its usual speed onto the ground.
  return gust_mps > 0.0 ? figures_.in_gusts * figures_.slowest_mps + gust_mps : figures_.slowest_mps;
}

double WingGuidance::SlowestMps() const { return MinOf(LeastSpeedMps(), figures_.fastest_mps); }

double WingGuidance::UsualMps() const { return MaxOf(figures_.usual_mps, SlowestMps()); }

WingGuidance::Ahead WingGuidance::Look(const State& state, double turn_rad_s, double as_far_as_m, const FlyingField& field,
                                       Way way, double turned_deg) const {
  const double speed = MaxOf(SpeedOf(state), kOnItsWayMps);
  const bool speeds_up = stage_ == Stage::kAway && AirSpeedOf(state) < figures_.slowest_mps;
  const double climb_per_m = (speeds_up ? kSpeedsUp : 1.0) * figures_.climb_mps / speed;
  const double until_it_stands_m = StoppingWayM(state) + kClosedM;
  Ahead ahead;
  double way_rad = Radians((way == Way::kNose ? state.heading_deg : WayDeg(state)) + turned_deg);
  PlanPoint here{state.north_m, state.east_m};
  for (double way_m = 0.0; way_m < as_far_as_m; way_m += kLookStepM) {
    const double turn_rad = turn_rad_s * kLookStepM / speed;
    if (way == Way::kHome) {
      const double off_rad = Radians(TurnTo(Degrees(way_rad), Degrees(std::atan2(-here.east_m, -here.north_m))));
      way_rad += ClampOf(off_rad, -std::fabs(turn_rad), std::fabs(turn_rad));
    } else {
      way_rad += turn_rad;
    }
    const PlanPoint next{here.north_m + kLookStepM * std::cos(way_rad), here.east_m + kLookStepM * std::sin(way_rad)};
    const double highest_m = field.HighestBetween(here, next, reach_m_ + kBesideTheWayM, FlyingField::Ground::kBeside);
    ahead.least_height_m = MaxOf(ahead.least_height_m, highest_m + kOverRoofsM - kShareOfClimb * climb_per_m * way_m);
    const bool too_high = highest_m + kOverRoofsM > ceiling_m_ - kUnderCeilingM;
    const bool too_steep = highest_m + kPassesM > state.altitude_m + kAllOfClimb * climb_per_m * way_m;
    ahead.too_high = ahead.too_high || (way_m < until_it_stands_m && too_high);
    ahead.too_steep = ahead.too_steep || (way_m < until_it_stands_m && too_steep);
    here = next;
  }
  return ahead;
}

double WingGuidance::LeastHeightM(const State& state, double turn_deg_s, const FlyingField& field) {
  if (state.time_s - looked_ahead_at_s_ < kLookEveryS && least_height_m_ > 0.0) return least_height_m_;
  looked_ahead_at_s_ = state.time_s;
  const double as_far_as_m = kLookAheadS * MaxOf(SpeedOf(state), kOnItsWayMps);
  // Straight on, should the hand let go, and along the turn it flies.
  const Ahead straight = Look(state, 0.0, as_far_as_m, field);
  const Ahead turning = turn_deg_s == 0.0 ? straight : Look(state, Radians(turn_deg_s), as_far_as_m, field);
  closed_ahead_ = turning.too_high || (turning.too_steep && straight.too_steep);
  double least_m = MaxOf(MaxOf(kLeastHeightM, straight.least_height_m), turning.least_height_m);
  // Straight on it can always climb over what stands there or stop before it. A turn that would leave it in front of a slope
  // with neither goes on once it is high enough.
  turn_waits_ = false;
  if (turn_deg_s != 0.0 && !straight.too_steep) {
    for (const double after_s : {kRollsOutS / 2, kRollsOutS}) {
      const Ahead then = Look(state, 0.0, StoppingWayM(state) + kClosedM, field, Way::kByHand, turn_deg_s * after_s);
      turn_waits_ = turn_waits_ || then.too_steep;
      least_m = MaxOf(least_m, then.least_height_m);
    }
  }
  least_height_m_ = MinOf(least_m, ceiling_m_ - kUnderCeilingM);
  return least_height_m_;
}

double WingGuidance::LeastHeightHomeM(const State& state, double turn_deg_s, const FlyingField& field) {
  if (state.time_s - looked_ahead_at_s_ < kLookEveryS && least_height_m_ > 0.0) return least_height_m_;
  looked_ahead_at_s_ = state.time_s;
  const double as_far_as_m =
      MinOf(kLookAheadS * MaxOf(SpeedOf(state), kOnItsWayMps), Hypot(state.north_m, state.east_m));
  const Ahead ahead = Look(state, Radians(turn_deg_s), as_far_as_m, field, Way::kHome);
  least_height_m_ = MinOf(MaxOf(kLeastHeightM, ahead.least_height_m), ceiling_m_ - kUnderCeilingM);
  return least_height_m_;
}

std::optional<double> WingGuidance::ClimbOnTheWayBack(const State& state, const FlyingField& field) {
  if (stage_ != Stage::kOff) return std::nullopt;
  climbs_over_ = false;
  if (state.hovering || upright_) return std::nullopt;  // one that only sank or rose has no way before it
  if (state.time_s - looked_ahead_at_s_ >= kLookEveryS) {
    looked_ahead_at_s_ = state.time_s;
    const double until_it_stands_m = StoppingWayM(state) + kBeyondItsStopM;
    const double over_way_m = Look(state, 0.0, until_it_stands_m, field).least_height_m;
    const double over_nose_m = Look(state, 0.0, until_it_stands_m, field, Way::kNose).least_height_m;
    least_height_m_ = MaxOf(least_height_m_, MinOf(MaxOf(over_way_m, over_nose_m), ceiling_m_ - kUnderCeilingM));
  }
  const double over = Towards(state.altitude_m, least_height_m_);
  if (over <= 0.0) return std::nullopt;
  climbs_over_ = over > kStillMps;
  return over;
}

void WingGuidance::LookAhead(const State& state, const FlyingField& field) {
  const double heading = Radians(state.heading_deg);
  const auto ahead = [&](double way_m) {
    return PlanPoint{state.north_m + way_m * std::cos(heading), state.east_m + way_m * std::sin(heading)};
  };
  const double highest_m = field.HighestBetween(ahead(0.0), ahead(kAheadM), reach_m_ + kBesideM, FlyingField::Ground::kBeside);
  looked_at_deg_ = state.heading_deg;
  rise_to_m_ = MaxOf(figures_.lowest_m, highest_m > 0 ? highest_m + kOverRoofsM : 0.0);
  // And so high that the climb on its wing does for what stands further on, wherever in the few degrees its nose will point.
  std::vector<double> over_m;  // each kLookStepM of the way from there on
  const double usual_mps = UsualMps();
  for (double way_m = kAheadM; way_m < kLookAheadS * usual_mps; way_m += kLookStepM) {
    const double beside_m = reach_m_ + kBesideM + way_m * std::sin(Radians(kLookAgainDeg));
    over_m.push_back(field.HighestBetween(ahead(way_m), ahead(way_m + kLookStepM), beside_m, FlyingField::Ground::kBeside) +
                     kOverRoofsM);
    if (over_m.back() > ceiling_m_ - kUnderCeilingM) {
      // It will stop in front of that, and what lies between is no reason to rise.
      State on_its_way = state;
      on_its_way.north_mps = usual_mps * std::cos(heading);
      on_its_way.east_mps = usual_mps * std::sin(heading);
      on_its_way.climb_mps = 0.0;
      const auto not_flown = static_cast<std::size_t>((StoppingWayM(on_its_way) + kClosedM) / kLookStepM);
      over_m.resize(over_m.size() - std::min(not_flown, over_m.size()));
      break;
    }
  }
  const double climb_per_m = kShareOfClimb * figures_.climb_mps / usual_mps;
  for (std::size_t step = 0; step < over_m.size(); ++step) {
    const double climbs_for_m = MaxOf(0.0, static_cast<double>(step) * kLookStepM - kClimbBeginsM);
    rise_to_m_ = MaxOf(rise_to_m_, over_m[step] - climb_per_m * climbs_for_m);
  }
}

void WingGuidance::Leave(const State& state, const FlyingField& field) {
  if (TooGusty()) {
    throw std::invalid_argument("바람 변화가 순항 한계를 넘습니다. 풍속을 낮춘 뒤 순항으로 전환하세요.");
  }
  LookAhead(state, field);
  if (rise_to_m_ > ceiling_m_ - kUnderCeilingM) {
    throw std::invalid_argument("진행 방향의 건물이나 지형이 비행 고도 한도보다 높습니다. 기수를 돌린 뒤 순항으로 전환하세요.");
  }
  speed_goal_mps_ = UsualMps();
  steered_at_s_ = nearer_at_s_ = turned_by_hand_at_s_ = state.time_s;
  risen_ = false;
  // On its way back from the wing it has the height already.
  Begin(SpeedOf(state) < figures_.slowest_mps / 2 ? Stage::kRise : Stage::kAway);
}

WingGuidance::Command WingGuidance::Steer(const State& state, const PilotInput& input, const ModeLimits& limits,
                                          const FlyingField& field) {
  const ModeLimits usual = LimitsOf(PilotMode::kNormal);
  const double elapsed_s = ClampOf(state.time_s - steered_at_s_, 0.0, kMostStepS);
  steered_at_s_ = state.time_s;
  const double steering = ClampOf(input.yaw + input.right, -1.0, 1.0) * ShareOf(limits.yaw, usual.yaw);
  if (stage_ == Stage::kRise) {
    if (steering != 0.0) turned_by_hand_at_s_ = state.time_s;
    const bool by_hand = state.time_s - turned_by_hand_at_s_ < kTurnsOnS;
    const double off_deg = std::fabs(TurnTo(looked_at_deg_, state.heading_deg));
    // A wind that turns the nose away while it climbs gives it back at the top. Where it may not fly it looks until a hand has
    // turned it away, and goes no further when there is none.
    if (rise_to_m_ > ceiling_m_ - kUnderCeilingM || (off_deg > kLookAgainDeg && (by_hand || !ComesNearer(off_deg, risen_, state.time_s)))) {
      LookAhead(state, field);
    }
    const bool clear = rise_to_m_ <= ceiling_m_ - kUnderCeilingM;
    closed_ahead_ = !clear && !by_hand;
    const double height_m = MinOf(rise_to_m_, ceiling_m_ - kUnderCeilingM);
    risen_ = clear && state.altitude_m >= height_m - (risen_ ? kSagM : figures_.levels_off_m);
    climbs_over_ = !risen_ && rise_to_m_ > figures_.lowest_m;
    if (!risen_ || std::fabs(TurnTo(looked_at_deg_, state.heading_deg)) > kLeavesDeg) {
      return {.climb_mps = Towards(state.altitude_m, height_m), .yaw_rate_deg_s = kRiseTurnDegS * steering};
    }
    stage_ = Stage::kAway;
  }
  const double faster = input.forward * ShareOf(limits.horizontal, usual.horizontal);
  speed_goal_mps_ =
      ClampOf(speed_goal_mps_ + faster * kSpeedChangeMps2 * elapsed_s, SlowestMps(), figures_.fastest_mps);
  const double heading = Radians(state.heading_deg);
  const double climb = Within(figures_.climb_mps * ShareOf(limits.vertical, usual.vertical) * input.climb, state, field);
  const double grows = (AirSpeedOf(state) / figures_.slowest_mps - kTurnsMoreAt) / (1.0 - kTurnsMoreAt);
  const double share_of_turn = kHalfTurn + (1.0 - kHalfTurn) * ClampOf(grows, 0.0, 1.0);
  const double turn_deg_s = steering * share_of_turn * MostTurnDegS(state);
  const double over = Towards(state.altitude_m, LeastHeightM(state, turn_deg_s, field));
  climbs_over_ = over > MaxOf(climb, kStillMps);
  // In the middle of its change an air taxi has no power for a full turn and a climb: it sank with a tower ahead.
  const double behind_mps = climbs_over_ ? over - state.climb_mps : 0.0;
  const double turns =
      turn_waits_ ? 0.0 : ClampOf((kTurnsNoMoreMps - behind_mps) / (kTurnsNoMoreMps - kTurnsLessMps), 0.0, 1.0);
  return {.north_mps = speed_goal_mps_ * std::cos(heading),
          .east_mps = speed_goal_mps_ * std::sin(heading),
          .climb_mps = MaxOf(climb, over),
          .yaw_rate_deg_s = turn_deg_s * turns};
}

double WingGuidance::StoppingWayM(const State& state) const {
  const double speed = SpeedOf(state);
  const double climbs = MinOf(1.0, std::fabs(state.climb_mps) / figures_.climb_mps);
  const double lag_m = (figures_.stop_lag_s + figures_.stop_lag_climbing_s * climbs) * speed;
  if (!figures_.slow_brake) return speed * speed / (2 * kBrakeMps2) + lag_m;
  const auto& [brake_mps2, until_mps] = *figures_.slow_brake;
  const double too_fast_mps = AirSpeedOf(state) - until_mps;
  const double slower_mps = ClampOf(too_fast_mps, 0.0, speed);
  const double left_mps = speed - slower_mps;
  return (speed + left_mps) / 2 * slower_mps / brake_mps2 + left_mps * left_mps / (2 * kBrakeMps2) + lag_m;
}

double WingGuidance::HighestOnTheWayHomeM(const State& state, const FlyingField& field) const {
  const double usual_mps = UsualMps();
  State on_its_way = state;
  on_its_way.north_mps = usual_mps;
  on_its_way.east_mps = on_its_way.climb_mps = 0.0;
  const engine::contracts::WindVelocity wind = Wind();
  const double aside = kShareOfNose * MinOf(1.0, (Hypot(wind[0], wind[1]) + GustMps()) / usual_mps);  // for each metre of its brake
  const double distance = Hypot(state.north_m, state.east_m);
  const double brakes_at_m = StoppingWayM(on_its_way);
  const auto left = [&](double way_m) {
    const double share = MaxOf(0.0, distance - way_m) / distance;
    return PlanPoint{state.north_m * share, state.east_m * share};
  };
  double highest_m = field.HighestOnTheWayHome(state.north_m, state.east_m, reach_m_ + kBesideHomeM, FlyingField::Ground::kBeside);
  if (highest_m <= 0.0 && aside <= 0.0) return highest_m;
  for (double way_m = MaxOf(0.0, distance - brakes_at_m); way_m < distance; way_m += kLookStepM) {
    const double beside_m = reach_m_ + kBesideHomeM + aside * (way_m + kLookStepM - (distance - brakes_at_m));
    highest_m = MaxOf(highest_m, field.HighestBetween(left(way_m), left(way_m + kLookStepM), beside_m, FlyingField::Ground::kBeside));
  }
  return highest_m;
}

void WingGuidance::LeaveForHome(const State& state, double altitude_m) {
  rise_to_m_ = MaxOf(figures_.lowest_m, altitude_m);
  speed_goal_mps_ = UsualMps();
  steered_at_s_ = nearer_at_s_ = state.time_s;
  risen_ = false;
  against_wind_mps_ = {};
  Begin(Stage::kRise);
}

bool WingGuidance::NearHome(const State& state) const {
  return stage_ == Stage::kAway && Hypot(state.north_m, state.east_m) < StoppingWayM(state);
}

WingGuidance::Command WingGuidance::SteerHome(const State& state, const FlyingField& field) {
  // Its way over the ground points home, not its nose: only the straight way was looked at, and the wind would bend it.
  const double error_deg = TurnTo(WayDeg(state), Degrees(std::atan2(-state.east_m, -state.north_m)));
  const double climb = Towards(state.altitude_m, rise_to_m_);
  if (stage_ == Stage::kRise) {
    const double off_deg = std::fabs(error_deg);
    const bool high_enough = state.altitude_m >= rise_to_m_ - (risen_ ? kSagM : figures_.levels_off_m);
    const bool comes_nearer = ComesNearer(off_deg, risen_, state.time_s);
    risen_ = risen_ || high_enough;
    if (!high_enough || (off_deg > kHomeHeadingDeg && comes_nearer)) {
      const engine::contracts::WindVelocity wind = Wind();
      const bool turns = high_enough || Hypot(wind[0], wind[1]) <= kStrongWindMps;
      // One that has climbed over something on its way to a stop goes down to its height on the way, not here.
      return {.climb_mps = MaxOf(0.0, climb), .yaw_rate_deg_s = turns ? TurnTowardsDegS(state, error_deg, kRiseTurnDegS) : 0.0};
    }
    stage_ = Stage::kAway;
  }
  const double heading = Radians(state.heading_deg);
  const double most_deg_s = MostTurnDegS(state);
  speed_goal_mps_ = MaxOf(speed_goal_mps_, SlowestMps());
  // It may leave with its nose far off, and then its way is another one than the straight way it has risen for.
  const double over = Towards(state.altitude_m, LeastHeightHomeM(state, most_deg_s, field));
  // Until motion establishes a course the nose may turn into the wind.
  // Let the transition hold the aligned course, then steer by ground track.
  const double share = ClampOf((SpeedOf(state) - kTrackControlMps) / kOnItsWayMps, 0., 1.);
  return {.north_mps = speed_goal_mps_ * std::cos(heading),
          .east_mps = speed_goal_mps_ * std::sin(heading),
          .climb_mps = MaxOf(climb, over),
          .yaw_rate_deg_s = share * TurnTowardsDegS(state, error_deg, most_deg_s)};
}

double WingGuidance::TurnTowardsDegS(const State& state, double error_deg, double most_deg_s) {
  if (const double elapsed_s = state.time_s - turning_at_s_; elapsed_s != 0.0) {
    turning_deg_s_ = elapsed_s > 0.0 && elapsed_s <= kMostStepS ? TurnTo(turning_from_deg_, state.heading_deg) / elapsed_s : 0.0;
  }
  turning_at_s_ = state.time_s;
  turning_from_deg_ = state.heading_deg;
  return ClampOf((error_deg - figures_.turn_lag_s * turning_deg_s_) * kTurnPerS, -most_deg_s, most_deg_s);
}

double WingGuidance::TurnToTheWindDegS(const State& state) {
  const engine::contracts::WindVelocity wind = Wind();
  if (Hypot(wind[0], wind[1]) + GustMps() <= kTurnsToTheWindMps) return 0.0;
  const double nose_deg = TurnTo(state.heading_deg, Degrees(std::atan2(-wind[1], -wind[0])));
  const double nearer_deg = std::fabs(nose_deg) <= 90.0 ? nose_deg : TurnTo(180.0, nose_deg);
  return TurnTowardsDegS(state, nearer_deg, kRiseTurnDegS);
}

WingGuidance::Command WingGuidance::CloseIn(const State& state, const PlanPoint& place) {
  const double elapsed_s = ClampOf(state.time_s - steered_at_s_, 0.0, kMostStepS);
  steered_at_s_ = state.time_s;
  const double north_m = state.north_m - place.north_m;
  const double east_m = state.east_m - place.east_m;
  const double distance = Hypot(north_m, east_m);
  const double rate = MinOf(kClosePerS, kFastestCloseMps / MaxOf(1.0, distance));
  if (distance < kOverThePadM) {
    const double learnt = kAgainstWindPerS2 * elapsed_s;
    against_wind_mps_[0] = ClampOf(against_wind_mps_[0] - learnt * north_m, -kMostAgainstWindMps, kMostAgainstWindMps);
    against_wind_mps_[1] = ClampOf(against_wind_mps_[1] - learnt * east_m, -kMostAgainstWindMps, kMostAgainstWindMps);
  }
  return {.north_mps = against_wind_mps_[0] - rate * north_m,
          .east_mps = against_wind_mps_[1] - rate * east_m,
          .yaw_rate_deg_s = TurnToTheWindDegS(state)};
}

std::optional<WingGuidance::Command> WingGuidance::Sink(const State& state, const FlyingField& field) {
  const double climb = Within(-figures_.climb_mps, state, field);
  const double left_m = -climb / kHeightPerS;  // the last metres are flown slower and slower
  if (left_m < (stage_ == Stage::kLift ? kThereM : kWorthLiftingM)) {
    Stop();
    return std::nullopt;
  }
  Begin(Stage::kLift);
  return Command{.climb_mps = climb};
}

std::optional<WingGuidance::Command> WingGuidance::Lift(const State& state, const PilotInput& input, const ModeLimits& limits,
                                                        const FlyingField& field) {
  const bool lifting = stage_ == Stage::kLift;
  if (!lifting && !state.hovering) return std::nullopt;  // still on its way back from the wing
  const ModeLimits usual = LimitsOf(PilotMode::kNormal);
  const double floor_m = MaxOf(0.0, field.GroundRise(state.north_m, state.east_m)) + kLeastHeightM;
  const bool high = state.altitude_m > floor_m + (input.climb < 0 ? (lifting ? kThereM : kWorthLiftingM) : 0.0);
  const bool asked = high && input.climb != 0.0 && input.forward == 0.0 && input.right == 0.0;
  if (!lifting && (!asked || SpeedOf(state) > kStoppedMps)) return std::nullopt;
  if (lifting && !asked && std::fabs(state.climb_mps) < kStillMps) {
    Stop();
    return std::nullopt;
  }
  Begin(Stage::kLift);
  const double climb = asked ? figures_.climb_mps * ShareOf(limits.vertical, usual.vertical) * input.climb : 0.0;
  return Command{.climb_mps = asked ? Within(climb, state, field) : 0.0,
                 .yaw_rate_deg_s = kLiftTurnDegS * limits.yaw * input.yaw};
}

}  // namespace aerodt::solutions::aam::flight_simulation
