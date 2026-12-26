#include "aerodt/solutions/satellite/verification/missions.hpp"

#include <algorithm>
#include <functional>
#include <set>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/satellite/mission_simulation/orbit.hpp"

namespace aerodt::solutions::satellite::verification {
namespace {

using foundation::numeric::CompensatedSum;
using foundation::numeric::MaxOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::OrNull;
using mission_simulation::ClusterFunctions;

constexpr std::array<StoryDescription, 4> kStories{{
    {Story::kBasicFlow, "n1", "정상 1", "기본 흐름", "normal", "위성 A가 촬영 지역 위를 지남", true},
    {Story::kUrgentFirst, "n2", "정상 2", "긴급 이벤트 우선", "normal", "위성 D에 일반 데이터 3건이 전송 대기 중", true},
    {Story::kLinkCut, "a1", "비정상 1", "위성 간 링크 단절", "abnormal", "위성 A가 B로 데이터를 보내는 중", false},
    {Story::kNodeFailure, "a3", "비정상 3", "노드 장애", "abnormal", "원본 A, 사본 B와 C를 저장한 상태", true},
}};

constexpr std::int64_t kPassS = 6000;  // a start is looked for this far

[[nodiscard]] double FirstSecond(const std::function<bool(double)>& holds) {
  for (std::int64_t second = 0; second <= kPassS; ++second) {
    if (holds(static_cast<double>(second))) return static_cast<double>(second);
  }
  throw std::invalid_argument("이 통과에서는 임무 조건이 맞지 않습니다.");
}

}  // namespace

const std::array<StoryDescription, 4>& Stories() { return kStories; }

const StoryDescription& StoryOf(std::string_view id) {
  for (const StoryDescription& story : kStories) {
    if (story.id == id) return story;
  }
  throw std::invalid_argument("모르는 임무: " + std::string(id));
}

mission_simulation::ClusterRules ClusterRulesOf(Story story, const MissionRules& rules, const std::string& area) {
  mission_simulation::ClusterRules chosen;
  switch (story) {
    case Story::kBasicFlow:
      break;
    case Story::kUrgentFirst:
      chosen.watch = {area};
      chosen.urgent = rules.priority;
      break;
    case Story::kLinkCut:
      chosen.reroute = rules.reroute;
      break;
    case Story::kNodeFailure:
      chosen.rereplicate = rules.rereplicate;
      break;
  }
  return chosen;
}

double StartS(Story story, const mission_simulation::Configuration& configuration, const mission_simulation::Target& area) {
  const auto members = mission_simulation::MembersOf(configuration.constellation);
  const auto position_of = [&](std::string_view satellite, double time_s) {
    const auto member =
        std::find_if(members.begin(), members.end(), [&](const auto& candidate) { return candidate.id == satellite; });
    if (member == members.end()) throw foundation::records::MissingField(std::string(satellite));
    return mission_simulation::EarthFixedState(member->orbit, configuration.scenario.epoch_unix_s, time_s).position_m;
  };
  if (story == Story::kLinkCut) {
    const mission_simulation::Station& station = configuration.stations.at(0);
    const auto antenna = mission_simulation::SurfacePoint(station.latitude_deg, station.longitude_deg);
    const double seen = FirstSecond([&](double time_s) {
      return mission_simulation::ElevationDeg(antenna, position_of(ClusterFunctions::kDownlink, time_s)) >=
             station.min_elevation_deg;
    });
    return MaxOf(0.0, seen - Mission::kLeadS);
  }
  const double over = FirstSecond([&](double time_s) {
    const auto below = mission_simulation::GeodeticOf(position_of(ClusterFunctions::kImaging, time_s));
    return mission_simulation::GroundDistanceM(below.latitude_deg, below.longitude_deg, area.latitude_deg,
                                               area.longitude_deg) <= area.radius_km * 1000.0;
  });
  return MaxOf(0.0, over - 1.0);
}

Json MissionCheck::ToRecord() const {
  return Json::Object({{"name", name}, {"passed", passed}, {"value", value}, {"target", OrNull(target)}});
}

Json PlannedFault::ToRecord() const {
  Json record = Json::Object({{"at_s", at_s}, {"kind", KindWord()}, {"target", target}});
  if (kind)
    record.Set("duration_s", duration_s);
  else
    record.Set("recovered", recovered);
  return record;
}

bool MissionJudgement::Passed() const {
  return std::all_of(checks.begin(), checks.end(), [](const MissionCheck& check) { return check.passed; });
}

Mission::Mission(Story story, std::shared_ptr<Run> run, double start_s, std::string area)
    : description_(kStories[static_cast<std::size_t>(story)]), run_(std::move(run)), area_(std::move(area)), start_s_(start_s) {
  // Before the mission nothing decides.
  const std::set<std::string> everyone(run_->Order().begin(), run_->Order().end());
  while (run_->TimeS() < start_s_) run_->Step(everyone);
}

// ---- telling

void Mission::Advance() {
  Measure();
  CarryOutPlan();
  if (!told_s_ && Follow()) told_s_ = run_->TimeS();
}

void Mission::Tell(std::int64_t steps) {
  for (std::int64_t step = 0; step < steps && !run_->Finished(); ++step) {
    run_->Step();
    Advance();
    if (Done()) run_->EndAt(foundation::numeric::MinOf(run_->DurationS(), run_->TimeS()));
  }
}

void Mission::Play() {
  while (!Finished()) {
    run_->Step();
    Advance();
  }
}

void Mission::Measure() {
  // Storage in use on the satellites that are working: a failed one's is not the cluster's.
  CompensatedSum stored_mb;
  for (const std::string& satellite : run_->Order()) {
    if (!run_->IsDead(satellite)) stored_mb.Add(run_->UsedMb(satellite));
  }
  peak_mb_ = MaxOf(peak_mb_, stored_mb.Value());
}

void Mission::CarryOutPlan() {
  for (PlannedFault& planned : plan_) {
    if (planned.done_s || run_->TimeS() < start_s_ + planned.at_s) continue;
    if (planned.kind) {
      run_->InjectFault(planned.KindWord(), planned.target, planned.duration_s);
    } else if (run_->IsDead(planned.target)) {
      run_->Restart(planned.target, planned.recovered);
    }
    // A satellite that was brought back by hand before its restart has nothing to restart.
    planned.done_s = run_->TimeS();
  }
}

std::string Mission::SeedDatum(const std::vector<std::string>& holders, const std::string& target_id, bool delivered,
                               std::optional<std::string> origin) {
  return run_->Seed(holders, kSceneMb, target_id, seats::WordOf(seats::Priority::kNormal), delivered, std::move(origin));
}

void Mission::PlanFault(double at_s, FaultKind kind, const std::string& target, double duration_s) {
  plan_.push_back({at_s, kind, target, duration_s, false, std::nullopt});
}

void Mission::PlanRestart(double at_s, const std::string& target, bool recovered) {
  plan_.push_back({at_s, std::nullopt, target, 0.0, recovered, std::nullopt});
}

std::optional<double> Mission::Planned(std::optional<FaultKind> kind, const std::string& target) const {
  for (const PlannedFault& planned : plan_) {
    if (planned.kind == kind && planned.target == target) return planned.done_s;
  }
  return std::nullopt;
}

std::vector<std::string> Mission::CopiesOf(const Datum& datum) const {
  std::vector<std::string> copies;
  for (const std::string& holder : datum.holders) {
    if (holder != datum.origin && !run_->IsDead(holder)) copies.push_back(holder);
  }
  return copies;
}

std::string Mission::Named(const std::vector<std::string>& satellites) const {
  std::string named;
  for (const std::string& satellite : satellites) named += (named.empty() ? "" : ", ") + run_->NameOf(satellite);
  return named;
}

std::int64_t Mission::LostData() const {
  return std::count_if(run_->Data().begin(), run_->Data().end(), [](const auto& datum) { return datum->lost; });
}

// ---- judging

std::string Mission::Digest() const {
  const auto& events = run_->Events();
  if (static_cast<std::int64_t>(events.size()) != run_->EventTotal()) throw std::invalid_argument("임무 기록이 잘렸습니다.");
  Json list = Json::Array();
  for (const Event& event : events) list.Append(event.ToRecord());
  return foundation::hash::Sha256Hex(list.Dump({.ascii_only = false, .sort_keys = true, .compact = true}));
}

Json Mission::Entry() const {
  const MissionJudgement judged = Judge();
  Json checks = Json::Array();
  for (const MissionCheck& check : judged.checks) checks.Append(check.ToRecord());
  const double sent_mb = run_->CarriedMb(seats::LinkKind::kInterSatellite) + run_->CarriedMb(seats::LinkKind::kGround);
  return Json::Object({{"id", description_.id},
                       {"no", description_.number},
                       {"name", description_.name},
                       {"kind", description_.kind},
                       {"passed", judged.Passed()},
                       {"start_s", start_s_},
                       {"duration_s", OrNull(judged.duration_s)},
                       {"recovery_s", OrNull(judged.recovery_s)},
                       {"stored_mb", RoundToDigits(peak_mb_, 1)},
                       {"sent_mb", RoundToDigits(sent_mb, 1)},
                       {"checks", std::move(checks)},
                       {"events", run_->EventTotal()},
                       {"digest", Digest()}});
}

Json Mission::Live() const {
  const MissionJudgement judged = Judge();
  const bool finished = Finished();
  Json plan = Json::Array();
  for (const PlannedFault& planned : plan_) {
    Json item = planned.ToRecord();
    item.Set("done", planned.done_s.has_value());
    plan.Append(std::move(item));
  }
  Json checks = Json::Array();
  for (const MissionCheck& check : judged.checks) {
    Json record = check.ToRecord();
    record.Set("status", check.passed ? "pass" : finished ? "fail" : "waiting");
    checks.Append(std::move(record));
  }
  const double sent_mb = run_->CarriedMb(seats::LinkKind::kInterSatellite) + run_->CarriedMb(seats::LinkKind::kGround);
  return Json::Object({{"id", description_.id},
                       {"no", description_.number},
                       {"name", description_.name},
                       {"kind", description_.kind},
                       {"situation", description_.situation},
                       {"state", !finished         ? "running"
                                 : judged.Passed() ? "passed"
                                                   : "failed"},
                       {"start_s", start_s_},
                       {"horizon_s", start_s_ + kHorizonS},
                       {"told_s", OrNull(told_s_)},
                       {"plan", std::move(plan)},
                       {"checks", std::move(checks)},
                       {"duration_s", OrNull(judged.duration_s)},
                       {"recovery_s", OrNull(judged.recovery_s)},
                       {"stored_mb", RoundToDigits(peak_mb_, 1)},
                       {"sent_mb", RoundToDigits(sent_mb, 1)}});
}

}  // namespace aerodt::solutions::satellite::verification
