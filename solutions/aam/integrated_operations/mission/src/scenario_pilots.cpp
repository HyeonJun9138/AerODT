#include "aerodt/solutions/aam/mission/scenario_pilots.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <functional>
#include <set>
#include <stdexcept>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/solutions/aam/mission/approach_separation.hpp"
#include "aerodt/solutions/aam/mission/departure_conflict.hpp"
#include "aerodt/solutions/aam/mission/flown_path.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::ArrivalEnergyLevel;
using engine::contracts::ArrivalReadback;
using engine::contracts::ArrivalRequestDecision;
using engine::contracts::ArrivalRequestSituation;
using engine::contracts::DepartureBlocker;
using engine::contracts::PilotProblem;
using engine::contracts::PilotProblemKind;
using engine::contracts::SeparationRow;
using engine::contracts::TrafficInSight;
using foundation::geodesy::GreatCircleDistance;
using foundation::numeric::CeilToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::records::IsOneOf;
using foundation::records::KindOf;
using foundation::records::ProblemKind;

namespace {

constexpr double kLeftOverS = 1e-8;  // of a step that is flown in pieces
constexpr double kAboveWingRecoveryMps = 3.0;  // as route_pilot.cpp has it

[[nodiscard]] std::optional<double> Finite(const std::optional<double>& value) {
  return value && std::isfinite(*value) ? value : std::nullopt;
}

}  // namespace

bool IsHeavy(const models::FlightModelCatalog& models, const std::optional<std::string>& model) {
  if (!model || model->empty()) return false;
  try {
    return std::ranges::find(kHeavyVariants, models.Model(model)->native_variant) != kHeavyVariants.end();
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kValue, ProblemKind::kMissingKey, ProblemKind::kSystem})) throw;
    return false;
  }
}

// ---- steps ----

struct PilotFleet::StepBoard {
  std::mutex mutex;
  std::condition_variable flown;
  std::deque<std::shared_ptr<Step>> open;  // in the order they were given; somebody may have begun with some of them already

  void Post(std::shared_ptr<Step> step) {
    const std::scoped_lock lock(mutex);
    while (!open.empty() && open.front()->state_ != Step::State::kWaiting) open.pop_front();
    open.push_back(std::move(step));
  }
  // Flies on this thread, which would only wait otherwise.
  void Help() {
    for (;;) {
      std::shared_ptr<Step> step;
      {
        const std::scoped_lock lock(mutex);
        if (open.empty()) return;
        step = std::move(open.front());
        open.pop_front();
      }
      step->Fly();
    }
  }
};

PilotFleet::Step::Step(PilotFleet& fleet, StepRequest request) : fleet_(fleet), board_(fleet.board_), request_(std::move(request)) {}

bool PilotFleet::Step::Fly() {
  {
    const std::scoped_lock lock(board_->mutex);
    if (state_ != State::kWaiting) return false;
    state_ = State::kFlying;
  }
  std::shared_ptr<Step> following;
  for (Step* step = this; step; step = following.get()) {
    step->FlyOnce();
    std::shared_ptr<Step> next;
    {
      const std::scoped_lock lock(board_->mutex);
      step->state_ = State::kFlown;
      next = std::move(step->next_);
      if (next) next->state_ = State::kFlying;
    }
    board_->flown.notify_all();
    following = std::move(next);
  }
  return true;
}

void PilotFleet::Step::FlyOnce() {
  const auto begun = std::chrono::steady_clock::now();
  try {
    if (!flight_) throw foundation::records::MissingField(request_.aircraft_id);
    answer_ = fleet_.Fly(request_.aircraft_id, *flight_, request_.seconds, request_.hold);
  } catch (const std::exception& problem) {
    if (IsOneOf(problem, {ProblemKind::kValue, ProblemKind::kRuntime, ProblemKind::kSystem})) {
      const auto kind = KindOf(problem) == ProblemKind::kValue ? PilotProblemKind::kInvalid : PilotProblemKind::kRuntime;
      answer_ = PilotProblem{.kind = kind, .text = problem.what()};
    } else {
      defect_ = std::current_exception();
    }
  } catch (...) {
    defect_ = std::current_exception();
  }
  flight_.reset();
  took_s_ = std::chrono::duration<double>(std::chrono::steady_clock::now() - begun).count();
}

bool PilotFleet::Step::Done() const {
  const std::scoped_lock lock(board_->mutex);
  return state_ == State::kFlown;
}

void PilotFleet::Step::Wait() {
  if (Done()) return;
  board_->Help();
  std::unique_lock lock(board_->mutex);
  board_->flown.wait(lock, [this] { return state_ == State::kFlown; });
}

const StepAnswer& PilotFleet::Step::Answer() {
  Wait();
  if (defect_) std::rethrow_exception(defect_);
  return answer_;
}

bool PilotFleet::Step::WaitFor(double seconds) const {
  std::unique_lock lock(board_->mutex);
  return board_->flown.wait_for(lock, std::chrono::duration<double>(seconds), [this] { return state_ == State::kFlown; });
}

bool PilotFleet::LineUp(const std::shared_ptr<Step>& step) {
  Flight* const flight = flights_.Find(step->request_.aircraft_id);
  if (!flight) return true;
  step->flight_ = flight->route_flight;
  const auto before = std::exchange(flight->last_step, step);
  if (!before) return true;
  const std::scoped_lock lock(board_->mutex);
  if (before->state_ == Step::State::kFlown) return true;
  before->next_ = step;
  return false;
}

void PilotFleet::Give(const std::shared_ptr<Step>& step, bool fast) {
  if (!LineUp(step)) return;
  if (crew_.workers == 1) {
    step->Fly();
    return;
  }
  if (!workers_) workers_ = PilotWorkers::ForProcess(crew_);
  board_->Post(step);
  workers_->Give(step, fast);
}

std::shared_ptr<PilotFleet::Step> PilotFleet::Submit(StepRequest request) {
  const Flight* const flight = flights_.Find(request.aircraft_id);
  auto step = std::make_shared<Step>(*this, std::move(request));
  Give(step, flight && flight->heavy);
  return step;
}

void PilotFleet::HandOver(StepRequest request) { handed_over_.push_back(std::make_shared<Step>(*this, std::move(request))); }

std::vector<StepAnswer> PilotFleet::Collect() {
  // Taken away at once: a tick that ends with an exception leaves no step for the next one.
  const auto steps = std::exchange(handed_over_, {});
  for (std::size_t place = 0; const auto& step : LongestFirst(steps)) Give(step, place++ < static_cast<std::size_t>(crew_.fast_workers));
  for (const auto& step : steps) {
    step->Wait();
    if (Flight* const flight = flights_.Find(step->request_.aircraft_id)) flight->took_s = {step->took_s_, flight->took_s[0]};
  }
  std::vector<StepAnswer> answers;
  answers.reserve(steps.size());
  for (const auto& step : steps) answers.push_back(step->Answer());
  return answers;
}

std::vector<std::shared_ptr<PilotFleet::Step>> PilotFleet::LongestFirst(std::vector<std::shared_ptr<Step>> steps) const {
  if (crew_.workers == 1) return steps;
  std::vector<std::pair<double, std::shared_ptr<Step>>> judged;
  judged.reserve(steps.size());
  for (auto& step : steps) {
    const Flight* const flight = flights_.Find(step->request_.aircraft_id);
    judged.emplace_back(flight ? std::ranges::min(flight->took_s) : 0.0, std::move(step));
  }
  std::ranges::stable_sort(judged, std::greater<>(), &decltype(judged)::value_type::first);
  std::ranges::transform(judged, steps.begin(), [](auto& each) { return std::move(each.second); });
  return steps;
}

StepAnswer PilotFleet::Advance(const StepRequest& request) {
  const auto step = std::make_shared<Step>(*this, request);
  if (LineUp(step)) step->Fly();
  return step->Answer();
}

PilotSample PilotFleet::Fly(const std::string& aircraft_id, RouteFlight& flight, double seconds, const std::optional<Geodetic>& hold) {
  if (!sample_cadence_s_) return flight.Advance(seconds, hold);
  SampleTrack track;
  double elapsed = 0.0;
  double remaining = MaxOf(0.0, seconds);
  while (remaining > kLeftOverS) {
    const double piece = MinOf(*sample_cadence_s_, remaining);
    track.samples.emplace_back(0.0, flight.Advance(piece, hold));
    elapsed += piece;
    remaining -= piece;
    track.samples.back().first = elapsed;
    if (track.samples.back().second.done) break;
  }
  if (track.samples.empty()) track.samples.emplace_back(0.0, flight.Advance(0.0, hold));
  PilotSample last = track.samples.back().second;
  track.legs = flight.Profile().legs;
  track.hold = hold;
  const std::scoped_lock lock(samples_mutex_);
  samples_.Set(aircraft_id, std::move(track));
  return last;
}

std::vector<std::pair<std::string, SampleTrack>> PilotFleet::TakeSamples() {
  const std::scoped_lock lock(samples_mutex_);
  std::vector<std::pair<std::string, SampleTrack>> taken;
  taken.reserve(samples_.Size());
  for (auto& [aircraft_id, track] : samples_) taken.emplace_back(aircraft_id, std::move(track));
  samples_.Clear();
  return taken;
}

// ---- flights ----

PilotFleet::PilotFleet(std::shared_ptr<FlightLibraries> libraries, std::shared_ptr<const models::FlightModelCatalog> models, Setup setup)
    : models_(std::move(models)),
      tuning_(std::move(setup.tuning)),
      crew_(std::move(setup.crew)),
      libraries_(std::move(libraries)),
      policy_(std::move(setup.policy)),
      estimates_(models_, *policy_),
      board_(std::make_shared<StepBoard>()) {}

PilotFleet::~PilotFleet() { Close(); }

void PilotFleet::Start(const std::string& aircraft_id, std::shared_ptr<const Route> route, std::optional<double> heading_deg) {
  Finish(aircraft_id);
  auto flight = std::make_shared<RouteFlight>(*libraries_, *route, heading_deg, policy_, tuning_, weather_);
  flights_.Set(aircraft_id, {.route_flight = std::move(flight),
                             .heavy = crew_.fast_workers > 0 && IsHeavy(*models_, route->flight_model)});
}

void PilotFleet::Finish(const std::string& aircraft_id) {
  const auto flight = flights_.Pop(aircraft_id);
  if (!flight) return;
  if (flight->last_step) flight->last_step->Wait();
  flight->route_flight->Close();
}

void PilotFleet::Close() {
  for (const std::string& aircraft_id : AircraftInFlight()) Finish(aircraft_id);
  handed_over_.clear();
  workers_.reset();
}

std::shared_ptr<RouteFlight> PilotFleet::Find(const std::string& aircraft_id) const {
  const Flight* const flight = flights_.Find(aircraft_id);
  return flight ? flight->route_flight : nullptr;
}

void PilotFleet::SetTraffic(const std::string& aircraft_id, double right_m, double speed_factor) {
  if (const auto flight = Find(aircraft_id)) flight->Physics()->SetTraffic(right_m, speed_factor);
}

bool PilotFleet::SetLandingYaw(const std::string& aircraft_id, double heading_deg) {
  const auto flight = Find(aircraft_id);
  return flight && flight->Physics()->GuidesLanding() && flight->Physics()->SetLandingHeading(heading_deg);
}

bool PilotFleet::CanReplaceArrival(const std::string& aircraft_id) const {
  const auto flight = Find(aircraft_id);
  return flight && flight->Physics()->ReplacesArrival();
}

bool PilotFleet::ReplaceArrival(const std::string& aircraft_id, std::shared_ptr<const Route> route) {
  const auto flight = Find(aircraft_id);
  return flight && flight->ReplaceArrival(*route);
}

bool PilotFleet::ContinueFrom(const std::string& aircraft_id, std::int64_t phase_index, std::int64_t segment_index) {
  const auto flight = Find(aircraft_id);
  return flight && flight->ContinueFrom(phase_index, segment_index);
}

std::optional<engine::contracts::PredictionPlan> PilotFleet::PlanOf(const std::string& aircraft_id) const {
  const auto flight = Find(aircraft_id);
  if (!flight) return std::nullopt;
  return engine::contracts::PredictionPlan{.legs = *flight->Profile().legs, .policy = flight->Policy(), .max_speed_mps = flight->SpeedLimit()};
}

std::vector<PilotWorkers::Report> PilotFleet::Threads() const { return workers_ ? workers_->Threads() : std::vector<PilotWorkers::Report>(); }

// ---- the weather of a day ----

void PilotFleet::RequireOnGround() const {
  if (!flights_.Empty()) throw std::invalid_argument("flight_weather: 비행 중에는 기상을 바꿀 수 없습니다.");
}

void PilotFleet::SetDepartureWeather(const std::optional<FlightWeather>& weather, std::span<const std::string> asset_ids) {
  RequireOnGround();
  if (weather) {
    for (const std::string& asset : std::set<std::string>(asset_ids.begin(), asset_ids.end())) {
      std::optional<std::string> model;
      if (libraries_->ByModel()) model = models_->ForAircraft(asset)->id;
      const auto library = [&] {
        try {
          return libraries_->For(model);
        } catch (const std::exception& problem) {
          if (!IsOneOf(problem, {ProblemKind::kRuntime, ProblemKind::kSystem})) throw;
          throw std::invalid_argument(std::string("flight_weather: ") + problem.what());
        }
      }();
      if (!library->KnowsWeather()) {
        throw std::invalid_argument("flight_weather: " + asset + " 비행 엔진을 다시 빌드하고 서버를 재시작하세요.");
      }
    }
  }
  weather_ = weather;
  estimates_.SetWeather(weather);
}

// ---- times ----

void PilotFleet::SetPolicy(std::shared_ptr<const PilotPolicy> policy) {
  policy_ = std::move(policy);
  estimates_.SetPolicy(*policy_);
}

std::vector<double> PilotFleet::EstimateAll(std::span<const EntryRequest> requests, const Progress& progress) {
  if (libraries_->ByModel()) {
    // A day with an aircraft nobody can fly ends here, not at its first departure.
    std::set<std::optional<std::string>> flown;
    for (const EntryRequest& request : requests) flown.insert(request.route->flight_model);
    for (const auto& model : flown) static_cast<void>(libraries_->For(model));
  }
  return estimates_.EstimateMany(requests, progress);
}

void PilotFleet::EstimateMany(std::span<const EntryRequest> requests, const Progress& progress) {
  static_cast<void>(EstimateAll(requests, progress));
}

std::optional<double> PilotFleet::EstimateToEntry(const EntryRequest& request) { return estimates_.Estimate(request); }

std::optional<double> PilotFleet::CachedEntryEstimate(const EntryRequest& request) { return estimates_.Known(request); }

bool PilotFleet::PrepareEntryEstimate(const EntryRequest& request) {
  static_cast<void>(estimates_.Estimate(request));
  return true;
}

double PilotFleet::RemainingRouteEstimate(const Route& route, const PilotPolicy& policy, const EtaObservation& observed) const {
  return RemainingSeconds(route, policy, models_->TimingOf(route.flight_model), observed);
}

// ---- decisions ----

ArrivalRequestDecision ArrivalRequestDecisionOf(const ArrivalRequestSituation& situation, double lead_s) {
  const double remaining_s = situation.remaining_s;
  const bool near_descent = situation.phase_index >= situation.descent_index || situation.near_entry;
  ArrivalRequestDecision decision;
  decision.due = remaining_s <= lead_s || near_descent;
  decision.lead_s = lead_s;
  decision.remaining_s = remaining_s;
  if (near_descent) {
    decision.reason = "도착 진입 구간 도달";
  } else if (decision.due) {
    decision.reason = "예상 접지 " + std::to_string(std::max<std::int64_t>(0, RoundToInteger(remaining_s))) + "초 전";
  } else {
    decision.reason =
        "접근 순번 요청 기준까지 약 " + std::to_string(std::max<std::int64_t>(1, CeilToInteger(remaining_s - lead_s))) + "초";
  }
  return decision;
}

std::vector<DepartureBlocker> DepartureTrafficOf(const Geodetic& start, const Geodetic& climb_end,
                                                 std::span<const TrafficInSight> others, const PilotPolicy& policy,
                                                 const models::FlightModelCatalog& models) {
  std::vector<DepartureBlocker> blockers;
  if (!policy.traffic_avoidance || !policy.pilot_self_hold) return blockers;
  const auto near = [&policy](const Geodetic& a, const Geodetic& b) {
    return std::abs(a.altitude_m - b.altitude_m) < policy.traffic_vertical_m &&
           GreatCircleDistance(a, b) < policy.traffic_horizontal_m;
  };
  DepartureOutlook outlook(start, climb_end, policy, models);
  for (const TrafficInSight& other : others) {
    std::optional<DepartureRisk> risk;
    if (other.climb_end && near(*other.climb_end, climb_end) &&
        GreatCircleDistance(start, other.position) < policy.traffic_horizontal_m) {
      risk = DepartureRisk::kClimbMerge;
    } else if (other.inbound && other.holding && near(other.position, climb_end)) {
      risk = DepartureRisk::kArrivalFix;
    } else if (other.descent && !other.descent->vacating && outlook.MeetsDescent(*other.descent)) {
      if (!outlook.LeavesBehind(*other.descent)) risk = DepartureRisk::kApproachCrossing;
    } else if (other.flight) {
      risk = outlook.RiskWith(*other.flight, other.inbound);
    }
    if (risk)
      blockers.push_back({.flight_id = other.flight_id, .aircraft_id = other.aircraft_id, .reason = std::string(NameOf(*risk))});
  }
  std::ranges::stable_sort(blockers, {}, &DepartureBlocker::flight_id);
  return blockers;
}

std::optional<ArrivalReadback> ArrivalReadbackOf(const TrafficRow& row, double now_s) {
  if (!row.psu_forecast || row.manual || !row.psu_order.value_or(0)) return std::nullopt;
  const auto& forecast = *row.psu_forecast;
  ArrivalReadback readback;
  readback.fato = row.arrival_fato;
  readback.order = *row.psu_order;
  readback.reported_s = RoundToDigits(now_s, 1);
  readback.expected_wait_s = Finite(forecast.expected_wait_s);
  readback.touchdown_soc_pct = Finite(forecast.touchdown_soc_pct);
  readback.reserve_soc_pct = Finite(forecast.reserve_soc_pct);
  readback.critical_soc_pct = Finite(forecast.critical_soc_pct);
  readback.reason = "접지 잔량 판단 자료 부족";
  if (!readback.touchdown_soc_pct || !readback.reserve_soc_pct || !readback.critical_soc_pct) return readback;
  const double soc = *readback.touchdown_soc_pct;
  const double reserve = *readback.reserve_soc_pct;
  const double critical = *readback.critical_soc_pct;
  if (!(0.0 <= critical && critical <= reserve && reserve <= 100.0 && 0.0 <= soc && soc <= 100.0)) return readback;
  if (soc < critical) {
    readback.level = ArrivalEnergyLevel::kCritical;
    readback.reason = "위험 잔량 미달 예상, 조종사 도착 잔량 보고";
  } else if (soc < reserve) {
    readback.level = ArrivalEnergyLevel::kReserve;
    readback.reason = "예비 잔량 미달 예상, 조종사 도착 잔량 보고";
  } else {
    readback.level = ArrivalEnergyLevel::kNormal;
    readback.reason = "접지 예측 잔량이 예비 기준 이상";
  }
  const auto direct = Finite(row.unimpeded_soc_pct);
  const auto burn = Finite(row.hold_soc_pct_per_s);
  if (direct && burn && *burn > 0.0) {
    readback.reserve_hold_budget_s = RoundToDigits(MaxOf(0.0, (*direct - reserve) / *burn), 1);
    readback.critical_hold_budget_s = RoundToDigits(MaxOf(0.0, (*direct - critical) / *burn), 1);
  }
  return readback;
}

PilotFleet::Instructions PilotFleet::CommandTraffic(std::span<const TrafficRow> rows, const PilotPolicy& policy, double now_s) {
  Instructions instructions;
  for (auto& [aircraft_id, command] : awareness_.Decide(rows, policy, now_s)) instructions[aircraft_id].traffic = std::move(command);
  for (const TrafficRow& row : rows) {
    if (auto readback = ArrivalReadbackOf(row, now_s)) instructions[row.aircraft_id].arrival_readback = std::move(readback);
  }
  return instructions;
}

ArrivalRequestDecision PilotFleet::DecideArrivalRequest(const ArrivalRequestSituation& situation) const {
  return ArrivalRequestDecisionOf(situation, policy_->arrival_request_lead_s);
}

std::vector<DepartureBlocker> PilotFleet::DepartureTraffic(const Geodetic& start, const Geodetic& climb_end,
                                                           std::span<const TrafficInSight> others,
                                                           const PilotPolicy& policy) const {
  return DepartureTrafficOf(start, climb_end, others, policy, *models_);
}

std::vector<engine::contracts::FlownPlace> PilotFleet::FlownWay(const engine::contracts::WayAhead& ahead, double horizon_s,
                                                                const PilotPolicy& policy) const {
  return FlownPath(*ahead.route, policy, models_->TimingOf(ahead.route->flight_model), ahead.observed, horizon_s, ahead.waits_at,
                   Wind());
}

GroundVector PilotFleet::Wind() const {
  return weather_ ? GroundVector{weather_->wind_north_mps, weather_->wind_east_mps} : GroundVector{};
}

// With the wind from behind; whoever counts on it does not ask where the aircraft flies.
double PilotFleet::SlowestOnWing(const engine::simulation::Route& route, const PilotPolicy& policy) const {
  const auto [north_mps, east_mps] = Wind();
  return std::max(policy.wing_recover_mps + kAboveWingRecoveryMps, models_->TimingOf(route.flight_model).corners.wing_mps) +
         std::hypot(north_mps, east_mps);
}

std::vector<Geodetic> PilotFleet::SeparationCandidates(const SeparationRow& own, std::span<const SeparationRow> rows,
                                                       const PilotPolicy& policy) const {
  return mission::SeparationCandidates(own, rows, policy);
}

bool PilotFleet::SeparationClear(const SeparationRow& own, const Geodetic& target, std::span<const SeparationRow> rows,
                                 const PilotPolicy& policy) const {
  return IsSeparationClear(own, target, rows, policy);
}

}  // namespace aerodt::solutions::aam::mission
