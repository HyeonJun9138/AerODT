// The day and the aircraft that somebody flies by hand: his poses reach the fleet, and he is told what the service says.

#include <exception>
#include <limits>
#include <memory>
#include <utility>

#include "aerodt/engine/simulation/manual_takeover.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/solutions/aam/mission/played_day.hpp"

namespace aerodt::solutions::aam::mission {

namespace manual_takeover = engine::simulation::manual_takeover;
using foundation::records::Json;
using foundation::records::OrNull;

bool PlayedDay::PlaceByHand(const std::string& aircraft_id, WaitingPose pose) {
  if (!Board().loaded) return false;
  mailbox_->Post(aircraft_id, std::move(pose));
  TellManualWork();  // after the pose is there: the thread forgets it before it looks
  return true;
}

void PlayedDay::PumpManual() {
  MustOwn();
  if (!engine_) return;
  if (!mailbox_->Watched().empty()) TellManualWork();  // again at the next heartbeat, whoever posts or not
  // One at a time: a pose that comes after its aircraft had its turn waits for the next tick, and none is lost.
  for (const std::string& aircraft_id : mailbox_->Waiting()) {
    std::optional<WaitingPose> waiting = mailbox_->Take(aircraft_id);
    if (!waiting) continue;
    try {
      PlacePose(aircraft_id, std::make_shared<const WaitingPose>(std::move(*waiting)));
    } catch (const std::exception&) {
      // A pose that cannot be used is the problem of its pilot: the poses after it land, and the day goes on.
    }
  }
  // Only what a cockpit asked for: the look at an aircraft writes down what its pilot does without a permission.
  const std::vector<std::string> watched = mailbox_->Watched();
  if (watched.empty()) return;
  const double now = Now();
  if (now - advice_at_ < kManualAdviceEveryS) return;
  advice_at_ = now;
  for (const std::string& aircraft_id : watched) KeepAdvice(aircraft_id);
}

bool PlayedDay::PlacePose(const std::string& aircraft_id, const std::shared_ptr<const WaitingPose>& waiting) {
  if (!waiting->usable) return false;
  return engine_ && manual_takeover::Place(engine_->Engine(), aircraft_id, waiting->pose);
}

std::shared_ptr<const Json> PlayedDay::AdviceNow(const std::string& aircraft_id) {
  MustOwn();
  if (!engine_) return nullptr;
  engine::simulation::ScenarioEngine& engine = engine_->Engine();
  manual_takeover::Check(engine, aircraft_id);
  mailbox_->ShowTimes(aircraft_id);
  Json told = manual_takeover::Advisory(engine, aircraft_id);
  if (told.IsNull()) return nullptr;
  told.Set("clock", Json::Object({{"state", NameOf(board_.state)},
                                  {"date", OrNull(date_)},
                                  {"time_s", engine.time_s},
                                  {"rate", board_.speed}}));
  return std::make_shared<const Json>(std::move(told));
}

std::shared_ptr<const Json> PlayedDay::KeepAdvice(const std::string& aircraft_id) {
  std::shared_ptr<const Json> told = AdviceNow(aircraft_id);
  if (told && told->IsNull()) told = nullptr;
  PilotMailbox::Advice advice{told, {}};
  if (told && engine_) {
    const auto* const aircraft = engine_->Engine().fleet->Find(aircraft_id);
    if (aircraft && (*aircraft)->external)
      if (const auto& violations = engine::simulation::LegOf(**aircraft)->violations) advice.violations = *violations;
  }
  mailbox_->Keep(aircraft_id, std::move(advice));
  return told;
}

std::shared_ptr<const Json> PlayedDay::TellPilot(const std::string& aircraft_id) {
  MustOwn();
  std::shared_ptr<const Json> told = KeepAdvice(aircraft_id);
  advice_at_ = Now();
  return told;
}

void PlayedDay::ForgetPilots() {
  MustOwn();
  mailbox_->Clear();
  advice_at_ = -std::numeric_limits<double>::infinity();
}

}  // namespace aerodt::solutions::aam::mission
