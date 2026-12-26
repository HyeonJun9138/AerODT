#pragma once

// What lies between the cockpits and the day. A cockpit sends about twenty poses a second and reads its advice once a second, and
// neither may wait for a day that is flying: it leaves the pose here and takes the last advice from here. Whoever has the day
// puts the poses into the fleet and leaves the next advice.

#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/manual_takeover.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::solutions::aam::mission {

struct WaitingPose {
  engine::simulation::manual_takeover::ManualPose pose;
  bool usable{true};  // false: something in it could not be read. It takes the place of the one before, and nobody applies it
};

// Every method may be called from any thread. The mutex is held for a few instructions and nothing is called with it.
class PilotMailbox {
 public:
  using Violations = std::vector<std::shared_ptr<engine::simulation::ManualViolation>>;

  // ---- poses: one for each aircraft, the newest
  // `step_s` is the time it took to get here, and "here" counts from the last pose the fleet took. So a pose that overtakes one
  // still waiting carries the time of both; with its own alone it would report twice the climb that was flown.
  void Post(const std::string& aircraft_id, WaitingPose pose);
  void Put(const std::string& aircraft_id, WaitingPose pose);  // as it is
  [[nodiscard]] std::optional<WaitingPose> Take(const std::string& aircraft_id);
  [[nodiscard]] std::optional<WaitingPose> PoseOf(const std::string& aircraft_id) const;
  [[nodiscard]] std::vector<std::string> Waiting() const;  // the aircraft, in the order in which their poses came
  void ForgetPoses();

  // ---- who sits in a cockpit
  void Watch(const std::string& aircraft_id);
  bool Unwatch(const std::string& aircraft_id);  // whether he was watched
  // Nobody watches it any more: its advice and a pose that still waits go with it.
  bool Leave(const std::string& aircraft_id);
  [[nodiscard]] bool Watches(const std::string& aircraft_id) const;
  [[nodiscard]] std::vector<std::string> Watched() const;
  void ForgetWatched();

  // ---- what they are told
  struct Advice {
    std::shared_ptr<const foundation::records::Json> told;  // finished. Null: the aircraft is not flown by hand
    Violations violations;                                  // those that are named in it
  };
  void Keep(const std::string& aircraft_id, Advice advice);
  // Null: none, or nothing to say.
  [[nodiscard]] std::shared_ptr<const foundation::records::Json> AdviceOf(const std::string& aircraft_id) const;
  [[nodiscard]] std::vector<std::string> Advised() const;
  bool DropAdvice(const std::string& aircraft_id);
  void ForgetAdvice();
  // A violation that is seen again gets a later time, also in the advice that names it already. With the day's lock, which guards
  // the violations.
  void ShowTimes(const std::string& aircraft_id);

  void Clear();

 private:
  template <typename Value>
  using ByAircraft = foundation::records::OrderedMap<std::string, Value>;

  mutable std::mutex mutex_;  // for the members below
  ByAircraft<WaitingPose> poses_;
  ByAircraft<bool> watched_;
  ByAircraft<Advice> advice_;
};

}  // namespace aerodt::solutions::aam::mission
