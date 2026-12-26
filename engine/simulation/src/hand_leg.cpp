#include "aerodt/engine/simulation/hand_leg.hpp"

#include <chrono>

namespace aerodt::engine::simulation {

using foundation::records::OrNull;

const std::shared_ptr<const HandFlyingSources>& HandFlyingSources::OfProgram() {
  static const auto program = std::make_shared<const HandFlyingSources>(HandFlyingSources{
      [] { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); },
      [](std::string_view prefix) { return contracts::NewMessageId(prefix); }});
  return program;
}

Json ManualViolation::ToRecord() const {
  return Json::Record{{"kind", OrNull(kind)},
                      {"reason", OrNull(reason)},
                      {"time_s", OrNull(time_s)},
                      {"flight_id", OrNull(flight_id)}};
}

Json Communication::ToRecord() const {
  Json::Record record;
  const auto add = [&record](const char* name, const auto& value) {
    if (value) record.Append(name, *value);
  };
  add("time_s", time_s);
  add("kind", kind);
  add("state", state);
  add("reason", reason);
  add("flight_id", flight_id);
  return record;
}

}  // namespace aerodt::engine::simulation
