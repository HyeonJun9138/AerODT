// The clock and one step of the day.
//
// There are two clocks. `Advance` adds the length of a step to the time, `AdvancePlayback` counts nanoseconds from where the
// day stood when it was asked: the instants differ in their last bits, and with them the day.
//
// Everything is decided on the thread that flies the day, in the order of the fleet. The pilots alone fly on others: a step
// hands their work over while it decides and waits for all of it at the end.

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <tuple>
#include <unordered_set>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/manual_takeover.hpp"
#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/engine/simulation/stand_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::RoundToInteger;

double ScenarioEngine::AdvancePlayback(double to_s, const std::function<bool()>& enough) {
  // A day may stand at any second, and a screen asks at any instant: counted in whole nanoseconds the instants of the steps do
  // not depend on how the time was cut into calls.
  constexpr std::int64_t kNanos = 1'000'000'000;
  const std::int64_t start = RoundToInteger(time_s * kNanos);
  const std::int64_t step = RoundToInteger(kStepSeconds * kNanos);
  const std::int64_t ahead = std::max<std::int64_t>(0, RoundToInteger(to_s * kNanos) - start);
  std::int64_t flown = 0;
  while (ahead - flown * step >= step) {
    started = true;
    ++flown;
    time_s = static_cast<double>(start + flown * step) / kNanos;
    Step(time_s, kStepSeconds);
    if (enough && enough()) break;
  }
  return static_cast<double>(ahead - flown * step) / kNanos;
}

void ScenarioEngine::Advance(double to_s) {
  if (to_s <= time_s) return;
  started = true;
  const double start = time_s;
  std::int64_t count = 0;
  while (time_s < to_s) {
    const double step = std::min(kStepSeconds, to_s - time_s);
    ++count;
    time_s += step;
    // The sum can land just short of the end although whole steps reach it.
    if (time_s < to_s && start + static_cast<double>(count) * kStepSeconds == to_s) time_s = to_s;
    Step(time_s, step);
  }
}

void ScenarioEngine::Step(double now_s, double step_s) {
  struct EndOfStep {
    ScenarioEngine& engine;
    ~EndOfStep() {  // also when the step ends with an exception
      engine.remaining_times.reset();
      engine.dispatch_ground = nullptr;
      engine.dispatch.reset();
      engine.handed_over.reset();
    }
  } end{*this};
  remaining_times.emplace();
  StepObservations(now_s, step_s);
}

void ScenarioEngine::StepObservations(double now_s, double step_s) {
  if (VertiportResourceMonitor* const monitor = psu->ResourceMonitor()) monitor->Advance(now_s);
  if (vertiport_operators) vertiport_operators->Heartbeat(now_s);
  // Everybody decides from the same picture of the fleet, before anybody moves.
  if (pilots) RefreshPredictions(now_s);
  const std::shared_ptr<AircraftTable> everybody = fleet;  // a day that is set out again meanwhile makes a new table
  for (const auto& [id, one] : *everybody)
    if (one->external) manual_takeover::AdvanceRequest(*this, one, now_s);

  struct Barrier {  // a step that ends with an exception waits for the pilots too
    ScenarioEngine& engine;
    ~Barrier() { engine.DropHandedOver(); }
  } barrier{*this};
  BeginHandingOver();

  std::unordered_set<const Aircraft*> stays;  // flown by hand, or parked when the step begins: Fly leaves it alone
  for (const auto& [id, one] : *everybody) {
    scenario_energy::Advance(*this, one, now_s, step_s);
    if (one->external) {
      stays.insert(one.get());
    } else if (one->IsParked()) {
      if (one->unloading && now_s >= one->unloading->from_s + one->unloading->duration_s) {
        one->unloading = nullptr;
        one->passengers = 0;
      }
      stays.insert(one.get());
    }
  }

  // Who leaves first asks first: the place in the schedule would keep the last ones waiting for ever at a busy port.
  struct Next {
    double off_block_s;
    std::string flight;
    AircraftPtr aircraft;
  };
  std::vector<Next> pending;
  for (const auto& [id, one] : *everybody) {
    if (!one->IsParked() || one->external || one->failed) continue;
    if (!one->HasNextFlight()) continue;
    const std::string& flight = one->flights->at(static_cast<std::size_t>(one->next_flight));
    const auto* const row = flights->Find(flight);
    pending.push_back({row ? (*row)->off_block_s : now_s, flight, one});
  }
  std::ranges::stable_sort(pending, {}, [](const Next& next) { return std::tie(next.off_block_s, next.flight); });
  dispatch.emplace();
  terminal->rules.departures_in_turn = SharesDeckAir();
  for (const Next& next : pending)
    if (next.off_block_s <= now_s) dispatch->due.push_back(next.aircraft);
  if (ground_control) dispatch_ground = GroundObservations();
  for (const Next& next : pending)  // one that left may have started another one with it
    if (next.aircraft->IsParked() && !next.aircraft->IsFinished()) MaybeDepart(next.aircraft, now_s);
  gate_line = std::move(dispatch->waits);
  dispatch.reset();
  const ObservationsPtr ground = std::exchange(dispatch_ground, nullptr);  // a departure has renewed it
  if (ground_control) GroundPermissions(now_s, ground);

  for (const auto& [id, one] : *everybody)
    if (!one->IsParked() && !stays.contains(one.get()) && !one->failed) Fly(one, now_s, step_s, ground);
  ObserveHandedOver(now_s);
  AuditClearances(now_s);
  LookForCircularWaits(now_s);
}

}  // namespace aerodt::engine::simulation
