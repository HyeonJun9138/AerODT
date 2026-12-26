#include "aerodt/solutions/satellite/verification/run.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::satellite::verification {

using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::MissingField;

Run::Run(const Json& document, double epoch_unix_s, std::string run_id, seats::SimulationModels models,
         std::shared_ptr<seats::OperatingFunctions> functions, bool routes)
    : document_(document),
      configuration_(mission_simulation::Configuration::FromRecord(document, epoch_unix_s)),
      run_id_(std::move(run_id)),
      models_(std::move(models)),
      functions_(std::move(functions)),
      members_(mission_simulation::MembersOf(configuration_.constellation)),
      step_s_(configuration_.scenario.step_s),
      duration_s_(configuration_.scenario.duration_s),
      route_views_(routes) {
  for (const auto& station : configuration_.stations) stations_.insert(station.id);
  const double initial_soc = configuration_.parameters.power.initial_soc;
  samples_.battery_min = initial_soc;
  for (const mission_simulation::Member& member : members_) {
    index_.emplace(member.id, order_.size());
    order_.push_back(member.id);
    Satellite satellite;
    satellite.name = member.id;
    satellite.plane = member.plane;
    satellite.slot = member.slot;
    satellite.battery_soc = initial_soc;
    satellite.load_w = models_.mission_execution->LoadW(false, false);
    satellites_.push_back(std::move(satellite));
  }
  // A satellite placed one by one may carry a name of its own (위성 A); one of a Walker pattern is its id.
  if (configuration_.constellation.layout == mission_simulation::Shell::Layout::kOrbits) {
    for (const auto& orbit : configuration_.constellation.orbits) {
      if (!orbit.name.empty()) satellites_[IndexOf(orbit.id)].name = orbit.name;
    }
  }
  states_.resize(order_.size());

  std::vector<std::size_t> sorted(order_.size());
  for (std::size_t index = 0; index < sorted.size(); ++index) sorted[index] = index;
  std::sort(sorted.begin(), sorted.end(), [&](std::size_t a, std::size_t b) { return order_[a] < order_[b]; });
  by_name_.resize(sorted.size());
  for (std::size_t place = 0; place < sorted.size(); ++place) by_name_[sorted[place]] = place;

  pairs_ = models_.communication->Pairs();
  std::vector<std::set<std::size_t>> peers(order_.size());  // by place among the sorted names
  for (const auto& [a, b] : pairs_) {
    peers[IndexOf(a)].insert(by_name_[IndexOf(b)]);
    peers[IndexOf(b)].insert(by_name_[IndexOf(a)]);
  }
  for (std::size_t index = 0; index < order_.size(); ++index) {
    for (const std::size_t place : peers[index]) satellites_[index].peers.push_back(sorted[place]);
  }
  Observe(0.0);
}

std::size_t Run::IndexOf(const std::string& satellite) const {
  const auto found = index_.find(satellite);
  if (found == index_.end()) throw MissingField(satellite);
  return found->second;
}

// ---- the clock and the step

std::string Run::Utc(double time_s) const {
  // To the nearest microsecond, and then cut to the second, as Python's datetime does.
  double whole_s = 0.0;
  double micros = std::nearbyint(std::modf(configuration_.scenario.epoch_unix_s + time_s, &whole_s) * 1e6);
  if (micros >= 1e6) whole_s += 1.0;
  if (micros < 0.0) whole_s -= 1.0;
  const std::chrono::sys_seconds moment{std::chrono::seconds(static_cast<std::int64_t>(whole_s))};
  const auto day = std::chrono::floor<std::chrono::days>(moment);
  const std::chrono::year_month_day date(day);
  const std::chrono::hh_mm_ss clock(moment - day);
  std::array<char, 48> text{};
  const int length = std::snprintf(text.data(), text.size(), "%04d-%02u-%02uT%02d:%02d:%02dZ", static_cast<int>(date.year()),
                                   static_cast<unsigned>(date.month()), static_cast<unsigned>(date.day()),
                                   static_cast<int>(clock.hours().count()), static_cast<int>(clock.minutes().count()),
                                   static_cast<int>(clock.seconds().count()));
  return std::string(text.data(), static_cast<std::size_t>(length));
}

Run::Views Run::Step(const std::set<std::string>& external, const std::map<std::string, std::vector<Delivery>>& incoming) {
  outcomes_.Clear();
  time_s_ += step_s_;
  ++sequence_;
  ExpireFaults();
  std::vector<bool> dead(order_.size());
  for (std::size_t index = 0; index < order_.size(); ++index) dead[index] = IsDead(order_[index]);
  Observe(step_s_);
  std::vector<seats::SatelliteState> alive;
  for (std::size_t index = 0; index < order_.size(); ++index) {
    if (!dead[index]) alive.push_back(states_[index]);
  }
  for (const seats::Scene& scene : models_.observation->Scenes(time_s_, step_s_, alive)) Capture(scene);
  AdvanceAnalyses(dead);
  AdvanceTransfers();
  Views views;
  for (std::size_t index = 0; index < order_.size(); ++index) {
    if (dead[index]) continue;
    const std::string& name = order_[index];
    if (external.contains(name)) {
      if (const auto arrived = incoming.find(name); arrived != incoming.end()) {
        for (const Delivery& delivery : arrived->second) outcomes_[name].push_back(Apply(name, delivery));
      }
      views.emplace_back(name, ViewOf(index));
    } else {
      Apply(index, functions_->Decide(ViewOf(index)), seats::Source::kSimulation);
    }
    satellites_[index].recent.clear();
  }
  std::vector<bool> sending(order_.size());
  for (const Transfer& transfer : transfers_) {
    if (transfer.active) sending[IndexOf(transfer.from)] = true;
  }
  for (std::size_t index = 0; index < order_.size(); ++index) {
    Satellite& satellite = satellites_[index];
    const bool computing = !dead[index] && AnalysisOn(index);
    satellite.load_w = models_.mission_execution->LoadW(computing, sending[index]);
    satellite.busy_share += 0.1 * ((computing ? 1.0 : 0.0) - satellite.busy_share);
  }
  Sample();
  return views;
}

void Run::Advance(std::int64_t steps) {
  for (std::int64_t step = 0; step < steps && !Finished(); ++step) Step();
}

void Run::Observe(double step_s) {
  for (std::size_t index = 0; index < order_.size(); ++index) {
    Satellite& satellite = satellites_[index];
    satellite.links.clear();
    satellite.ground_in_view = false;
    seats::SatelliteState state =
        models_.satellite->State(order_[index], time_s_, step_s, satellite.load_w, satellite.battery_soc);
    state.id = order_[index];
    satellite.battery_soc = state.battery_soc;
    const bool low = state.battery_soc < kLowBattery;
    states_[index] = std::move(state);
    if (low && !satellite.low_battery) Record(PowerLow{order_[index], RoundToDigits(100 * satellite.battery_soc, 1)});
    satellite.low_battery = low;
  }
  const auto faulted = [&](FaultKind kind, const std::string& target) {
    return std::any_of(faults_.begin(), faults_.end(),
                       [&](const Fault& fault) { return fault.kind == kind && fault.target == target; });
  };
  links_ = models_.communication->Links(time_s_, states_);
  for (std::size_t index = 0; index < links_.size(); ++index) {
    seats::LinkState& link = links_[index];
    const bool failed = !faults_.empty() && (faulted(FaultKind::kNode, link.a) || faulted(FaultKind::kNode, link.b) ||
                                             faulted(FaultKind::kStation, link.b) || faulted(FaultKind::kLink, link.id) ||
                                             (link.kind == seats::LinkKind::kInterSatellite &&
                                              (faulted(FaultKind::kLink, link.a) || faulted(FaultKind::kLink, link.b))));
    if (failed) {
      link.available = false;
      link.loss = 1.0;
      link.capacity_mbps = 0.0;
      link.fault = true;
    }
    if (const auto a = index_.find(link.a); a != index_.end()) {
      satellites_[a->second].links.push_back(index);
      if (link.kind == seats::LinkKind::kGround && link.available) satellites_[a->second].ground_in_view = true;
    }
    if (const auto b = index_.find(link.b); b != index_.end() && link.b != link.a)
      satellites_[b->second].links.push_back(index);
  }
}

const seats::LinkState* Run::LinkBetween(std::size_t satellite, const std::string& other) const {
  const std::string& name = order_[satellite];
  const seats::LinkState* outward = nullptr;
  const seats::LinkState* inward = nullptr;
  for (const std::size_t index : satellites_[satellite].links) {
    const seats::LinkState& link = links_[index];
    if (link.a == name && link.b == other) outward = &link;
    if (link.a == other && link.b == name) inward = &link;
  }
  return outward ? outward : inward;
}

void Run::Sample() {
  ++samples_.steps;
  double lowest = satellites_.front().battery_soc;
  for (const Satellite& satellite : satellites_) lowest = MinOf(lowest, satellite.battery_soc);
  samples_.battery_min = MinOf(samples_.battery_min, lowest);
  for (const seats::LinkState& link : links_) {
    if (link.kind != seats::LinkKind::kInterSatellite || link.fault) continue;
    ++samples_.isl_total;
    if (link.available) ++samples_.isl_up;
  }
}

// ---- the record

void Run::Count(const std::string& what) { ++counts_[what]; }

void Run::Record(EventDetail detail) {
  Event event{++event_total_, time_s_, std::move(detail)};
  Count(std::string(event.Type()));
  events_.push_back(std::move(event));
  if (events_.size() > kEventLimit) events_.pop_front();
}

void Run::TellAborted(std::size_t satellite, const Transfer& transfer) {
  satellites_[satellite].recent.push_back({std::string(TransferAborted::kType), time_s_, transfer.datum->id, transfer.to});
}

// ---- faults

std::set<std::string> Run::Dead() const {
  std::set<std::string> dead;
  for (const Fault& fault : faults_) {
    if (fault.kind == FaultKind::kNode) dead.insert(fault.target);
  }
  return dead;
}

bool Run::IsDead(std::string_view satellite) const {
  return std::any_of(faults_.begin(), faults_.end(),
                     [&](const Fault& fault) { return fault.kind == FaultKind::kNode && fault.target == satellite; });
}

const Fault& Run::InjectFault(std::string_view kind_word, const std::string& target, std::optional<double> duration_s) {
  const auto kind = seats::Meaning<FaultKind>(kind_word);
  const bool known =
      IsSatellite(target) || IsStation(target) ||
      std::any_of(links_.begin(), links_.end(), [&](const seats::LinkState& link) { return link.id == target; }) ||
      std::any_of(pairs_.begin(), pairs_.end(), [&](const auto& pair) { return pair.first + "|" + pair.second == target; });
  if (!kind || !known) throw std::invalid_argument("장애 대상이나 종류가 올바르지 않습니다.");
  if ((*kind == FaultKind::kNode && !IsSatellite(target)) || (*kind == FaultKind::kStation && !IsStation(target)))
    throw std::invalid_argument("장애 종류와 대상이 맞지 않습니다.");
  if (!duration_s || !(*duration_s >= 1 && *duration_s <= 86400))
    throw std::invalid_argument("장애 지속 시간: 1~86400초여야 합니다.");
  std::string number = std::to_string(++fault_number_);
  if (number.size() < 3) number.insert(0, 3 - number.size(), '0');
  faults_.push_back({"F-" + number, *kind, target, time_s_, time_s_ + *duration_s});
  Record(FaultInjected{faults_.back().id, *kind, target, *duration_s});
  return faults_.back();
}

bool Run::ClearFault(const std::string& fault_id) {
  const auto found = std::find_if(faults_.begin(), faults_.end(), [&](const Fault& fault) { return fault.id == fault_id; });
  if (found == faults_.end()) return false;
  const Fault fault = *found;
  faults_.erase(found);
  Record(FaultCleared{fault.id, fault.kind, fault.target});
  return true;
}

void Run::ExpireFaults() {
  std::vector<std::string> over;
  for (const Fault& fault : faults_) {
    if (fault.until_s <= time_s_) over.push_back(fault.id);
  }
  for (const std::string& fault_id : over) ClearFault(fault_id);
}

void Run::Restart(const std::string& satellite, bool recovered) {
  std::vector<std::string> failed;
  for (const Fault& fault : faults_) {
    if (fault.kind == FaultKind::kNode && fault.target == satellite) failed.push_back(fault.id);
  }
  if (failed.empty()) throw std::invalid_argument("재시작할 장애 위성이 아닙니다.");
  Record(NodeRestart{satellite, recovered});
  if (!recovered) return;
  for (const std::string& fault_id : failed) ClearFault(fault_id);
}

}  // namespace aerodt::solutions::satellite::verification
