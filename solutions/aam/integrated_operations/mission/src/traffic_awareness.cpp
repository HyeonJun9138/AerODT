#include "aerodt/solutions/aam/mission/traffic_awareness.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <map>
#include <unordered_set>
#include <utility>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;

constexpr double kInfinity = std::numeric_limits<double>::infinity();

// The observed aircraft, sorted by identifier.
using Rows = std::vector<const TrafficRow*>;

[[nodiscard]] bool Restrictive(TrafficAction action) {
  return action == TrafficAction::kYield || action == TrafficAction::kWaitClear;
}

// Uses a pad's latest PSU order within its places in the overall merge.
//
// A rank of 1 on one pad carries no precedence over a rank of 2 on another. Reassigning only
// comparable positions keeps one acyclic order even where three aircraft approach two
// different pads. A current refusal ranks behind a usable slot. An aircraft without an update
// retains its place.
[[nodiscard]] std::vector<ArrivalPriority> PrioritiesOf(const Rows& rows) {
  std::vector<ArrivalPriority> priorities;
  priorities.reserve(rows.size());
  for (const TrafficRow* const row : rows) priorities.push_back(PriorityOfArrival(*row));
  // By pad, and among emergencies by deadline: their order is the PSU's reason for the slots and must not be turned round by
  // them.
  std::map<std::tuple<std::string, std::string, std::int64_t, double>, std::vector<std::size_t>> pads;
  for (std::size_t index = 0; index < rows.size(); ++index) {
    const TrafficRow& row = *rows[index];
    if (row.destination.empty() || row.arrival_fato.empty() || !Arriving(row) || row.approach_started_s ||
        std::get<0>(priorities[index]) <= 0 || (!row.psu_order && !row.psu_slot_unavailable)) {
      continue;
    }
    pads[{row.destination, row.arrival_fato, std::get<1>(priorities[index]), std::get<2>(priorities[index])}].push_back(index);
  }
  for (const auto& [pad, indices] : pads) {
    std::vector<ArrivalPriority> slots;
    for (const std::size_t index : indices) slots.push_back(priorities[index]);
    std::sort(slots.begin(), slots.end());
    std::vector<std::size_t> ranked = indices;
    const auto rank = [&](std::size_t index) {
      const auto order = rows[index]->psu_order.value_or(0);
      return std::pair(order ? static_cast<double>(order) : kInfinity, priorities[index]);
    };
    std::stable_sort(ranked.begin(), ranked.end(), [&](std::size_t a, std::size_t b) { return rank(a) < rank(b); });
    for (std::size_t i = 0; i < ranked.size(); ++i) priorities[ranked[i]] = slots[i];
  }
  return priorities;
}

// The geometry of one decision: every aircraft against every other.
class Pairs {
 public:
  Pairs(const Rows& rows, const PilotPolicy& policy)
      : rows_(rows),
        horizon_s_(policy.traffic_lookahead_s),
        horizontal_m_(policy.traffic_horizontal_m),
        vertical_m_(policy.traffic_vertical_m) {
    velocities_.reserve(rows.size());
    for (const TrafficRow* const row : rows) velocities_.push_back(ObservedVelocity(row->motion));
  }

  // The aircraft the following questions are asked for.
  void LookFrom(std::size_t own) {
    own_ = own;
    const Geodetic& at = rows_[own]->position;
    const double scale = std::cos(Radians(at.latitude_deg));
    offsets_.resize(rows_.size());
    distances_.resize(rows_.size());
    for (std::size_t j = 0; j < rows_.size(); ++j) {
      const Geodetic& to = rows_[j]->position;
      offsets_[j] = {(to.latitude_deg - at.latitude_deg) * 111320, (to.longitude_deg - at.longitude_deg) * 111320 * scale,
                     to.altitude_m - at.altitude_m};
      distances_[j] = Hypot(offsets_[j][0], offsets_[j][1]);
    }
  }
  [[nodiscard]] const Velocity& Motion(std::size_t j) const { return velocities_[j]; }
  [[nodiscard]] const Offset& To(std::size_t j) const { return offsets_[j]; }
  [[nodiscard]] double Distance(std::size_t j) const { return distances_[j]; }
  [[nodiscard]] ClosestApproach Plain(std::size_t j) const { return Moved(j, horizon_s_, velocities_[own_]); }
  [[nodiscard]] ClosestApproach Moved(std::size_t j, double horizon_s, const Velocity& own) const {
    return Closest(offsets_[j], own, velocities_[j], horizon_s);
  }

  // Whether flying `proposed` stays clear of aircraft j, or at least comes no nearer than now.
  [[nodiscard]] bool KeepsClear(std::size_t j, const Velocity& proposed) const {
    const ClosestApproach moved = Moved(j, horizon_s_, proposed);
    return moved.horizontal_m >= MinOf(horizontal_m_, Plain(j).horizontal_m) || moved.vertical_m >= vertical_m_;
  }
  template <typename Skip>
  [[nodiscard]] bool KeepsClearOfAll(const Velocity& proposed, Skip&& skip) const {
    for (std::size_t j = 0; j < rows_.size(); ++j) {
      if (j != own_ && !skip(j) && !KeepsClear(j, proposed)) return false;
    }
    return true;
  }

 private:
  const Rows& rows_;
  double horizon_s_;
  double horizontal_m_;
  double vertical_m_;
  std::vector<Velocity> velocities_;
  std::size_t own_{};
  std::vector<Offset> offsets_;
  std::vector<double> distances_;
};

struct Conflict {
  double time_s;
  double miss_m;
  std::size_t other;
};

[[nodiscard]] double SlowerFactor(const PilotPolicy& policy, double speed) {
  return MaxOf(.75, MinOf(1.0, (policy.wing_recover_mps + 3) / MaxOf(speed, 1)));
}

// Cruise: keep right, slow down, or say why neither is possible.
void DecideInCruise(TrafficCommand& command, const Pairs& pairs, const TrafficRow& own, std::size_t i, std::size_t threat,
                    double time_s, const PilotPolicy& policy, double previous_right_m, bool meets_arrival) {
  const double horizon = policy.traffic_lookahead_s;
  const double offset = MinOf(policy.traffic_right_m, MaxOf(0, own.right_room_m));
  // Do not return through a conflict just because its bearing or classification changed.
  // Returning is a manoeuvre too.
  command.right_m = MinOf(offset, previous_right_m);
  const auto& [n, e, z] = pairs.Motion(i);
  const double speed = Hypot(n, e);
  // A commanded offset develops gradually, through native guidance.
  const double response_s = MaxOf(8.0, MinOf(horizon, MaxOf(time_s, 8.0)));
  const double remaining_offset = offset - own.right_offset_m;
  const Velocity candidate{n - e / MaxOf(speed, 1) * remaining_offset / response_s,
                           e + n / MaxOf(speed, 1) * remaining_offset / response_s, z};
  const double baseline = pairs.Plain(threat).horizontal_m;
  const Offset& p = pairs.To(threat);
  const auto& [vn, ve, vz] = pairs.Motion(threat);
  const bool same_heading = (n * vn + e * ve) > 0.98 * MaxOf(1, speed * Hypot(vn, ve));
  const bool ahead = (p[0] * (n + vn) + p[1] * (e + ve)) > 0;
  const auto is_threat = [threat](std::size_t j) { return j == threat; };
  // Same-lane followers open a gap. The symmetric mean heading prevents both aircraft calling
  // each other the leader in a turn.
  const double factor = SlowerFactor(policy, speed);
  const Velocity slower{n * factor, e * factor, z};
  if (same_heading) {
    // A predecessor may be reversing for approach while the follower still needs wing speed.
    // Slowing alone cannot follow it indefinitely; retain a checked right-hand gap.
    const double lateral_rate = MaxOf(0.0, MinOf(2.0, remaining_offset / MaxOf(horizon, 1.0)));
    const Velocity separated{slower[0] - e / MaxOf(speed, 1) * lateral_rate, slower[1] + n / MaxOf(speed, 1) * lateral_rate,
                             z};
    const ClosestApproach slowed = pairs.Moved(threat, horizon, slower);
    const ClosestApproach apart = pairs.Moved(threat, horizon, separated);
    if (ahead && speed > policy.wing_recover_mps && slowed.horizontal_m < policy.traffic_horizontal_m &&
        slowed.vertical_m < policy.traffic_vertical_m && apart.horizontal_m > slowed.horizontal_m + 1 && offset > 0 &&
        pairs.KeepsClearOfAll(separated, is_threat)) {
      command.action = TrafficAction::kAvoidRight;
      command.right_m = offset;
      command.speed_factor = factor;
      command.reason = "선행편 접근 감속, 우측 간격 확보와 감속 병행";
    } else if (ahead && factor < 1 && pairs.KeepsClearOfAll(slower, is_threat)) {
      command.action = TrafficAction::kSlow;
      command.speed_factor = factor;
      command.reason = "동일 항로 선행편, 추종 간격 확보";
    } else {
      command.reason = !ahead ? "후속편 감속 확인, 항로 유지" : "추종 감속 여유 부족, 근접 경보 유지";
    }
    return;
  }
  if (offset > 0 && speed > policy.wing_recover_mps && pairs.Moved(threat, horizon, candidate).horizontal_m > baseline + 1 &&
      pairs.KeepsClearOfAll(candidate, is_threat)) {
    command.action = TrafficAction::kAvoidRight;
    command.right_m = offset;
    command.reason = "예상 조우, 우측 여유 내 회피";
    // A slow arrival that comes the other way can leave too little room to turn back after the offset. The closing speed is
    // eased as well, but only when the offset with less speed stays clear of everybody.
    if (meets_arrival && n * vn + e * ve < 0 && Hypot(vn, ve) < policy.wing_recover_mps && factor < 1.) {
      const Velocity combined{candidate[0] - n * (1. - factor), candidate[1] - e * (1. - factor), z};
      const ClosestApproach eased = pairs.Moved(threat, horizon, combined);
      if ((eased.horizontal_m >= policy.traffic_horizontal_m || eased.vertical_m >= policy.traffic_vertical_m) &&
          pairs.KeepsClearOfAll(combined, is_threat)) {
        command.speed_factor = factor;
        command.reason = "저속 접근편과 마주침, 우측 회피와 감속 병행";
      }
    }
    return;
  }
  // Speed reduction is also checked; do not blindly slow into traffic following behind or
  // below the wing recovery speed.
  if (pairs.Moved(threat, horizon, slower).horizontal_m > baseline + 1 && pairs.KeepsClearOfAll(slower, is_threat)) {
    command.action = TrafficAction::kSlow;
    command.speed_factor = factor;
    command.reason = "진로 여유 부족, 속도 조정";
  } else {
    command.reason = "회피 여유 부족, 근접 경보 유지";
  }
}

}  // namespace

Offset RelativePosition(const Geodetic& from, const Geodetic& to) {
  return {(to.latitude_deg - from.latitude_deg) * 111320,
          (to.longitude_deg - from.longitude_deg) * 111320 * std::cos(Radians(from.latitude_deg)),
          to.altitude_m - from.altitude_m};
}

Velocity ObservedVelocity(const ObservedMotion& motion) {
  const double heading = Radians(motion.heading_deg.value_or(0));
  const double speed = MaxOf(0, motion.ground_speed_mps ? *motion.ground_speed_mps : motion.speed_mps.value_or(0));
  return {motion.north_mps ? *motion.north_mps : speed * std::cos(heading),
          motion.east_mps ? *motion.east_mps : speed * std::sin(heading), motion.climb_mps.value_or(0)};
}

ClosestApproach Closest(const Offset& p, const Velocity& own, const Velocity& other, double horizon_s) {
  const Velocity v{other[0] - own[0], other[1] - own[1], other[2] - own[2]};
  const double vv = Power(v[0], 2) + Power(v[1], 2);
  const double t = vv > 1e-6 ? MaxOf(0.0, MinOf(horizon_s, -(p[0] * v[0] + p[1] * v[1]) / vv)) : 0.0;
  return {t, Hypot(p[0] + v[0] * t, p[1] + v[1] * t), std::fabs(p[2] + v[2] * t)};
}

bool Arriving(const TrafficRow& row) {
  const std::string& phase = row.route_phase ? *row.route_phase : row.phase;
  return row.sequence && (row.terminal_arrival_active || phase == "descent" || phase == "landing");
}

ArrivalPriority PriorityOfArrival(const TrafficRow& row) {
  // Reaching the native alignment waypoint does not transfer the pad. A paused aircraft
  // without a grant must still yield to its actual owner.
  const double sequence = row.sequence.value_or(0);
  // Between two final clearances the earlier one counts: the PSU gave the later one behind it.
  if (row.final_authorized_s) {
    return {-1,
            0,
            kInfinity,
            false,
            *row.final_authorized_s,
            row.requested_s.value_or(0),
            sequence != 0 ? sequence : kInfinity,
            row.aircraft_id};
  }
  // The deadline of an emergency has the charge for the touchdown and the taxi in it. It is compared across the paths that
  // merge, before the age of an approach.
  const bool emergency =
      row.reserve_level == 2 && row.reserve_deadline_s && std::isfinite(*row.reserve_deadline_s) && row.route_phase != "landing";
  return {row.route_phase == "landing" ? 0 : 1,
          -row.reserve_level,
          emergency ? *row.reserve_deadline_s : kInfinity,
          !row.approach_started_s,
          row.approach_started_s.value_or(kInfinity),
          row.requested_s.value_or(0),
          sequence != 0 ? sequence : kInfinity,
          row.aircraft_id};
}

std::vector<ArrivalPriority> MergePriorities(std::span<const TrafficRow> observations) {
  Rows rows;
  rows.reserve(observations.size());
  for (const TrafficRow& row : observations) rows.push_back(&row);
  return PrioritiesOf(rows);
}

std::optional<ResumedApproach> ResumeOfApproach(const Geodetic& position, const std::optional<Geodetic>& target,
                                                const PilotPolicy& policy, double horizon_s) {
  if (!target) return std::nullopt;
  const auto [n, e, z] = RelativePosition(position, *target);
  const double distance = Hypot(n, e);
  if (distance < 1) return std::nullopt;
  const double speed = MinOf(policy.approach_horizontal_speed_mps, policy.approach_gain * distance);
  if (speed <= 0) return std::nullopt;
  const double duration = MinOf(horizon_s, distance / speed);
  const double climb = MaxOf(-policy.descent_rate_mps, MinOf(0.0, z / distance * speed));
  return ResumedApproach{{n / distance * speed, e / distance * speed, climb}, duration};
}

TrafficAwareness::Commands TrafficAwareness::Decide(std::span<const TrafficRow> observations, const PilotPolicy& policy,
                                                    double now_s) {
  Commands result;
  if (!policy.traffic_avoidance) {
    previous.Clear();
    return result;
  }
  const double horizon = policy.traffic_lookahead_s;
  const double horizontal = policy.traffic_horizontal_m;
  const double vertical = policy.traffic_vertical_m;
  Rows rows;
  rows.reserve(observations.size());
  for (const TrafficRow& row : observations) rows.push_back(&row);
  std::stable_sort(rows.begin(), rows.end(),
                   [](const TrafficRow* a, const TrafficRow* b) { return a->aircraft_id < b->aircraft_id; });
  Pairs pairs(rows, policy);
  const std::vector<ArrivalPriority> priority = PrioritiesOf(rows);
  std::vector<char> arriving(rows.size());
  for (std::size_t i = 0; i < rows.size(); ++i) arriving[i] = Arriving(*rows[i]);

  for (std::size_t i = 0; i < rows.size(); ++i) {
    const TrafficRow& own = *rows[i];
    const std::string& identifier = own.aircraft_id;
    const TrafficCommand* const old = previous.Find(identifier);
    std::optional<ResumedApproach> resume;
    if (arriving[i] && own.phase == "hold" && old && old->action == TrafficAction::kYield)
      resume = ResumeOfApproach(own.position, own.resume_target, policy, horizon);
    pairs.LookFrom(i);
    const double reach = MaxOf(own.motion.speed_mps.value_or(0), resume ? Hypot(resume->velocity[0], resume->velocity[1]) : 0);
    std::vector<Conflict> conflicts;
    std::unordered_set<std::string> ignored_assigned;
    for (std::size_t j = 0; j < rows.size(); ++j) {
      if (j == i) continue;
      const TrafficRow& other = *rows[j];
      // Once the lower-priority arrival owns a PSU holding assignment, all of its movement is
      // screened by the queue transfer check. Keeping that yielding aircraft as a reason for
      // the committed leader to `wait_clear` creates a closed loop: the leader waits for the
      // follower, while the follower correctly waits for the leader. Holding-bay candidates
      // and every transfer are screened against the approach traffic, so the leader may keep
      // vacating the corridor while the follower remains controlled.
      if (arriving[i] && arriving[j] && own.destination == other.destination && priority[i] < priority[j] &&
          other.psu_holding_assigned) {
        ignored_assigned.insert(other.aircraft_id);
        continue;
      }
      // Broad phase also bounds the effect of distant unrelated traffic.
      if (pairs.Distance(j) > horizontal + horizon * (reach + other.motion.speed_mps.value_or(0))) continue;
      const ClosestApproach plain = pairs.Plain(j);
      if (plain.horizontal_m < horizontal && plain.vertical_m < vertical) {
        conflicts.push_back({plain.time_s, plain.horizontal_m, j});
      } else if (resume) {
        // A stopped follower must not be released just because its present velocity is zero.
        // Check its intended re-entry, both descending and while waiting for rotor readiness.
        for (const Velocity& intended : {resume->velocity, Velocity{resume->velocity[0], resume->velocity[1], 0.0}}) {
          const ClosestApproach moved = pairs.Moved(j, resume->duration_s, intended);
          if (moved.horizontal_m < horizontal && moved.vertical_m < vertical) {
            conflicts.push_back({moved.time_s, moved.horizontal_m, j});
            break;
          }
        }
      }
    }

    if (conflicts.empty()) {
      if (old && now_s - old->observed_s < policy.traffic_clear_s &&
          (own.phase == "cruise" || own.phase == "descent" || own.phase == "hold")) {
        const bool assigned_follower_cleared = old->traffic_id && ignored_assigned.contains(*old->traffic_id);
        const bool restrictive = Restrictive(old->action);
        TrafficCommand command = *old;
        command.action = assigned_follower_cleared || !restrictive ? TrafficAction::kRecover : old->action;
        command.reason = assigned_follower_cleared ? "후속기 PSU 대기점 배정 확인, 접근 재개"
                         : restrictive             ? "교통 해소 연속 확인 중, 현재 대기 유지"
                                                   : "교통 해소 확인 후 항로 복귀";
        command.traffic_order.reset();
        result.Set(identifier, std::move(command));
      }
      continue;
    }

    std::vector<Conflict> arrival_conflicts;
    std::vector<Conflict> predecessors;
    for (const Conflict& conflict : conflicts) {
      if (!arriving[i] || !arriving[conflict.other] || own.destination != rows[conflict.other]->destination) continue;
      arrival_conflicts.push_back(conflict);
      if (priority[conflict.other] < priority[i]) predecessors.push_back(conflict);
    }
    // A follower leaves or stops clear of the common approach. The strict leader must keep
    // vacating it: stopping the leader until a stationary follower moves can produce A waits
    // for B waits for C, even though every FATO is empty.
    const std::vector<Conflict>& relevant = predecessors.empty() ? conflicts : predecessors;
    const Conflict nearest = *std::min_element(relevant.begin(), relevant.end(), [&](const Conflict& a, const Conflict& b) {
      return std::tie(a.time_s, a.miss_m, rows[a.other]->aircraft_id) <
             std::tie(b.time_s, b.miss_m, rows[b.other]->aircraft_id);
    });
    const std::size_t k = nearest.other;
    const TrafficRow& threat = *rows[k];
    TrafficCommand command{.action = TrafficAction::kMonitor,
                           .right_m = 0.0,
                           .speed_factor = 1.0,
                           .traffic_id = threat.aircraft_id,
                           .cpa_s = RoundToDigits(nearest.time_s, 1),
                           .miss_m = RoundToDigits(nearest.miss_m, 1),
                           .observed_s = now_s,
                           .reason = "예상 근접, 진로 확인",
                           .traffic_order = std::nullopt};
    if (!arrival_conflicts.empty() && arrival_conflicts.size() == conflicts.size()) {
      if (!predecessors.empty()) {
        command.action = TrafficAction::kYield;
        command.reason = "PSU 선행편 우선, 분리 대기 지점 이동";
      } else {
        command.reason = "후속기 양보 지시, 선행편 접근 계속";
      }
      if (own.arrival_fato == threat.arrival_fato && own.psu_order.value_or(0) && threat.psu_order.value_or(0) &&
          !own.approach_started_s && !threat.approach_started_s) {
        command.traffic_order = {own.arrival_fato, *own.psu_order, *threat.psu_order};
      }
    } else if (own.phase == "cruise") {
      DecideInCruise(command, pairs, own, i, k, nearest.time_s, policy, old ? old->right_m.value_or(0.0) : 0.0,
                     !arriving[i] && arriving[k]);
      const auto& [n, e, z] = pairs.Motion(i);
      const auto& [vn, ve, vz] = pairs.Motion(k);
      if ((n * vn + e * ve) > 0.98 * MaxOf(1, Hypot(n, e) * Hypot(vn, ve))) {
        result.Set(identifier, std::move(command));  // a follower's answer stands as it is
        continue;
      }
    } else if (policy.pilot_self_hold && own.phase == "hold" && old && old->action == TrafficAction::kYield) {
      // Braking removes the forward velocity used below. Keep the established follower
      // yielding until the conflict clears.
      command.action = TrafficAction::kYield;
      command.reason = "접근 전방 교통, 감속 대기";
    } else if (own.phase == "descent") {
      const Offset& p = pairs.To(k);
      const auto& [n, e, z] = pairs.Motion(i);
      // Following aircraft yields; the leader must keep vacating its path.
      if (p[0] * n + p[1] * e > 0) {
        command.action = TrafficAction::kYield;
        command.reason = "접근 전방 교통, 감속 대기";
      }
    }
    // A conflict can alternate between an ordered arrival and generic traffic as the other
    // aircraft crosses a phase boundary. That is not evidence that the approach is clear. Keep
    // an established stop/yield until there has been a full conflict-free interval; otherwise
    // the pilot receives hold/release commands every second.
    if (command.action == TrafficAction::kMonitor && old && Restrictive(old->action) &&
        !(!arrival_conflicts.empty() && predecessors.empty())) {
      command.action = old->action;
      command.reason = "근접 교통 상태 변경 중, 기존 분리 대기 유지";
    }
    if (resume && command.action == TrafficAction::kYield) command.reason = "접근 재개 경로의 선행 교통 확인, 분리 대기 유지";
    if (!policy.pilot_self_hold && Restrictive(command.action)) {
      // The pilot may still see the traffic and say so; what it may not do is stop for it.
      // Every pilot-side wait in the engine is reached through one of these two actions, so
      // downgrading them here leaves PSU's own holds as the only thing left standing - which
      // is the whole point of turning this off. The warning survives in the record so the
      // manoeuvre that did not happen is still visible.
      command.action = TrafficAction::kMonitor;
      command.reason = *command.reason + ", 조종사 자율 대기 꺼짐";
    }
    result.Set(identifier, std::move(command));
  }

  previous.Clear();
  for (const auto& [identifier, command] : result) {
    if (command.action != TrafficAction::kRecover || now_s - command.observed_s < policy.traffic_clear_s)
      previous.Set(identifier, command);
  }
  return result;
}

}  // namespace aerodt::solutions::aam::mission
