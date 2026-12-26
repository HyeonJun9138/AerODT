#pragma once

// What a played day needs of the engine that flies it. Nothing here asks Python: a day whose engine has nothing of Python in its
// seats is flown, shown and recorded without the interpreter lock.

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "aerodt/data/simulation/operations_history.hpp"
#include "aerodt/engine/simulation/aircraft_now.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation {
class ScenarioEngine;
}

namespace aerodt::solutions::aam::mission {

// Every call comes from whoever has the day's lock.
class ScenarioDayEngine {
 public:
  // A note of the developers on a decision.
  struct Diagnostic {
    std::int64_t sequence{0};
    data::simulation::SharedRecord row;
  };

  explicit ScenarioDayEngine(std::shared_ptr<engine::simulation::ScenarioEngine> engine);
  virtual ~ScenarioDayEngine() = default;

  // For panels, samples and hand flying.
  [[nodiscard]] engine::simulation::ScenarioEngine& Engine() const { return *engine_; }
  // `ground_control`, `elevation` ...: what of it is Python. None: a step never asks for the interpreter lock.
  [[nodiscard]] std::vector<std::string> PythonParts() const;
  // Seconds of the day.
  [[nodiscard]] double TimeS() const;
  [[nodiscard]] bool HasPilots() const;
  // Whole steps of 0.2 s up to `to_s`. `enough`, if there is one, is asked after every step and ends the call. Returns the part
  // of `to_s` that is no whole step, also when it was cut.
  virtual double AdvancePlayback(double to_s, const std::function<bool()>& enough);
  [[nodiscard]] bool AnyFailed() const;
  // The closing time has passed, every aircraft has finished and no battery is being charged. The planned closing time alone is
  // no end: queues and native dynamics can run late, and a flight never stops in the air.
  [[nodiscard]] bool DayDone() const;
  // In the order of the fleet.
  [[nodiscard]] virtual std::vector<engine::simulation::AircraftNow> Fleet() const;
  // Those it does not have yet.
  void TellEvents(data::simulation::OperationsHistory& history) const;
  // The numbers go up also when the engine lets go of its oldest, so only the tail is looked at.
  [[nodiscard]] std::vector<Diagnostic> DiagnosticsAfter(std::int64_t sequence) const;
  // `summary()`, then `pilot_failure` if a flight failed.
  [[nodiscard]] std::shared_ptr<const foundation::records::Json> Summary() const;
  // Aircraft whose battery is being connected or charged.
  [[nodiscard]] std::int64_t ChargingCount() const;

 private:
  [[nodiscard]] foundation::records::Json PilotFailure() const;

  std::shared_ptr<engine::simulation::ScenarioEngine> engine_;
};

}  // namespace aerodt::solutions::aam::mission
