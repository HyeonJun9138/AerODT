#pragma once

// What a forecast of a flight is given: where the aircraft is, what its pilot is about to do, and how it has moved lately.
//
// The rules of thumb ask for the first two at any moment (Input). A learned model also wants the last seconds as evenly spaced
// rows, so whoever asks for it puts the flight on watch for a minute, and every tick of the day that moved it takes a sample
// (Learned, Capture). An answer that was worked out for another day, flight or instruction is dropped: its context or its first
// waypoint is not the one of now any more.
//
// It belongs to whoever holds the lock of the day. Nothing here asks Python.

#include <array>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/data/simulation/prediction_history.hpp"
#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"

namespace aerodt::solutions::aam::mission {

struct PredictionInput {
  engine::contracts::TwinEntity entity;
  engine::contracts::UamPredictionIntent intent;
};

// Which flight of which day a sample belongs to.
struct SampleContext {
  std::int64_t generation{0};  // another one after every change of the day
  std::string scenario_id;
  std::optional<std::string> flight_id;
  std::int64_t continuity_id{0};
  friend bool operator==(const SampleContext&, const SampleContext&) = default;
};

struct LearnedInput {
  PredictionInput input;
  SampleContext context;
  data::simulation::HistoryWindow short_window, mid_window, long_window;  // what the three models look back on
};

class PredictionSamples {
 public:
  static constexpr double kWatchS = 60.0;  // of the clock on the wall
  static constexpr std::size_t kMostWatched = 8;
  static constexpr double kEveryS = 0.2;  // of the day

  // Another day, or the same one from its start: whatever was captured until now holds no more.
  void Forget();

  // The state and the intent of one moment. `entity_id` is `scenario:` and the name of the aircraft; nothing for anybody else.
  // `epoch_s`: the time of the engine as UNIX time.
  [[nodiscard]] std::optional<PredictionInput> Input(engine::simulation::ScenarioEngine& engine, const std::string& entity_id,
                                                     double epoch_s);
  // The same with its past. The flight is on watch from now on; of too many the one that was asked for longest ago goes.
  [[nodiscard]] std::optional<LearnedInput> Learned(engine::simulation::ScenarioEngine& engine, const std::string& entity_id,
                                                    const std::string& scenario_id, double epoch_s, double now_s);
  [[nodiscard]] SampleContext ContextOf(const PredictionInput& input, const std::string& scenario_id) const;

  [[nodiscard]] bool Watching() const { return !watches_.empty(); }
  // After a tick that moved the day: a sample of every flight on watch.
  void Capture(engine::simulation::ScenarioEngine& engine, double epoch_s, double now_s);

 private:
  struct Target {  // what the pilot flies to
    std::int64_t index{0};
    std::array<double, 3> start{}, end{};
    double speed_mps{0.0};
    friend bool operator==(const Target&, const Target&) = default;
  };
  struct Watch {
    std::string entity_id;
    std::string scenario_id;
    double until_s{0.0};
  };
  // The part of its plan a hand-flown aircraft follows, as it was found last. It starts again with another leg or route.
  struct HandFlown {
    std::string aircraft_id;
    engine::simulation::RoutePtr route;
    std::shared_ptr<engine::simulation::HandFlownLeg> leg;
    engine::contracts::UamPredictionIntent found;
  };

  // `always`: also sooner than 0.2 s after the last one.
  std::optional<std::pair<PredictionInput, SampleContext>> Sample(engine::simulation::ScenarioEngine& engine,
                                                                  const std::string& entity_id, const std::string& scenario_id,
                                                                  double epoch_s, bool always);
  const engine::contracts::UamPredictionIntent& ReferenceOf(const engine::simulation::Aircraft& aircraft,
                                                            const engine::contracts::TwinEntity& entity);

  std::int64_t generation_{0};
  data::simulation::PredictionHistory<SampleContext, Target> history_;
  std::vector<Watch> watches_;       // the one asked for last at the end
  std::vector<HandFlown> hand_flown_;  // at most eight, the newest at the end
};

}  // namespace aerodt::solutions::aam::mission
