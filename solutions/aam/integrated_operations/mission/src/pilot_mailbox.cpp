#include "aerodt/solutions/aam/mission/pilot_mailbox.hpp"

#include <cstddef>
#include <utility>

namespace aerodt::solutions::aam::mission {

using foundation::records::Json;
using foundation::records::OrNull;

void PilotMailbox::Post(const std::string& aircraft_id, WaitingPose pose) {
  const std::lock_guard guard(mutex_);
  const std::optional<WaitingPose> before = poses_.Pop(aircraft_id);  // the new one goes to the end of the line
  std::optional<double>& step_s = pose.pose.step_s;
  if (before && step_s && *step_s != 0.0 && before->pose.step_s && *before->pose.step_s != 0.0) *step_s += *before->pose.step_s;
  poses_.Set(aircraft_id, std::move(pose));
}

void PilotMailbox::Put(const std::string& aircraft_id, WaitingPose pose) {
  const std::lock_guard guard(mutex_);
  poses_.Set(aircraft_id, std::move(pose));
}

std::optional<WaitingPose> PilotMailbox::Take(const std::string& aircraft_id) {
  const std::lock_guard guard(mutex_);
  return poses_.Pop(aircraft_id);
}

std::optional<WaitingPose> PilotMailbox::PoseOf(const std::string& aircraft_id) const {
  const std::lock_guard guard(mutex_);
  const WaitingPose* const found = poses_.Find(aircraft_id);
  return found ? std::optional(*found) : std::nullopt;
}

std::vector<std::string> PilotMailbox::Waiting() const {
  const std::lock_guard guard(mutex_);
  return poses_.Keys();
}

void PilotMailbox::ForgetPoses() {
  const std::lock_guard guard(mutex_);
  poses_.Clear();
}

void PilotMailbox::Watch(const std::string& aircraft_id) {
  const std::lock_guard guard(mutex_);
  watched_.Set(aircraft_id, true);
}

bool PilotMailbox::Unwatch(const std::string& aircraft_id) {
  const std::lock_guard guard(mutex_);
  return watched_.Erase(aircraft_id);
}

bool PilotMailbox::Leave(const std::string& aircraft_id) {
  const std::lock_guard guard(mutex_);
  poses_.Erase(aircraft_id);
  advice_.Erase(aircraft_id);
  return watched_.Erase(aircraft_id);
}

bool PilotMailbox::Watches(const std::string& aircraft_id) const {
  const std::lock_guard guard(mutex_);
  return watched_.Contains(aircraft_id);
}

std::vector<std::string> PilotMailbox::Watched() const {
  const std::lock_guard guard(mutex_);
  return watched_.Keys();
}

void PilotMailbox::ForgetWatched() {
  const std::lock_guard guard(mutex_);
  watched_.Clear();
}

void PilotMailbox::Keep(const std::string& aircraft_id, Advice advice) {
  const std::lock_guard guard(mutex_);
  advice_.Set(aircraft_id, std::move(advice));
}

std::shared_ptr<const Json> PilotMailbox::AdviceOf(const std::string& aircraft_id) const {
  const std::lock_guard guard(mutex_);
  const Advice* const found = advice_.Find(aircraft_id);
  return found ? found->told : nullptr;
}

std::vector<std::string> PilotMailbox::Advised() const {
  const std::lock_guard guard(mutex_);
  return advice_.Keys();
}

bool PilotMailbox::DropAdvice(const std::string& aircraft_id) {
  const std::lock_guard guard(mutex_);
  return advice_.Erase(aircraft_id);
}

void PilotMailbox::ForgetAdvice() {
  const std::lock_guard guard(mutex_);
  advice_.Clear();
}

void PilotMailbox::ShowTimes(const std::string& aircraft_id) {
  const std::lock_guard guard(mutex_);
  Advice* const kept = advice_.Find(aircraft_id);
  if (!kept || !kept->told || kept->violations.empty()) return;
  const Json* const named = kept->told->Find("violations");
  if (!named || !named->IsList() || named->Size() != kept->violations.size()) return;
  std::shared_ptr<Json> later;  // a new one: somebody may be reading the one before
  for (std::size_t i = 0; i < kept->violations.size(); ++i) {
    const std::optional<double>& time_s = kept->violations[i]->time_s;
    Json now = OrNull(time_s);
    if (named->At(i).Get("time_s") == now) continue;
    if (!later) later = std::make_shared<Json>(*kept->told);
    later->At("violations").At(i).Set("time_s", std::move(now));
  }
  if (later) kept->told = std::move(later);
}

void PilotMailbox::Clear() {
  const std::lock_guard guard(mutex_);
  poses_.Clear();
  watched_.Clear();
  advice_.Clear();
}

}  // namespace aerodt::solutions::aam::mission
