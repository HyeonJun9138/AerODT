#include "aerodt/solutions/aam/mission/scenario_day_engine.hpp"

#include <stdexcept>
#include <utility>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

using engine::simulation::AircraftNow;
using engine::simulation::LogLine;
using engine::simulation::ScenarioEngine;
using foundation::records::Json;

namespace {

// What the screen is told of a flight that failed: never the text of the engine, which can name folders of this computer.
[[nodiscard]] const char* CauseOfFailure(const std::string& reason) {
  if (reason == "물리 비행이 계획 고도 범위 아래로 이탈했습니다") return "below_altitude";
  if (reason == "조종사가 제한 시간 내 경유점을 획득하지 못했습니다") return "waypoint_timeout";
  return "flight_error";
}

}  // namespace

ScenarioDayEngine::ScenarioDayEngine(std::shared_ptr<ScenarioEngine> engine) : engine_(std::move(engine)) {
  if (!engine_) throw std::invalid_argument("a day needs an engine");
}

std::vector<std::string> ScenarioDayEngine::PythonParts() const { return engine_->PythonParts(); }
double ScenarioDayEngine::TimeS() const { return engine_->time_s; }
bool ScenarioDayEngine::HasPilots() const { return engine_->pilots != nullptr; }

double ScenarioDayEngine::AdvancePlayback(double to_s, const std::function<bool()>& enough) {
  const double left_s = engine_->AdvancePlayback(to_s, enough);
  // The engine gives back all it has not flown. Whole steps of that are still to be flown and must not count as passed.
  if (left_s < engine::simulation::kStepSeconds) return left_s;
  constexpr std::int64_t kNanos = 1'000'000'000;
  const std::int64_t step = foundation::numeric::RoundToInteger(engine::simulation::kStepSeconds * kNanos);
  return static_cast<double>(foundation::numeric::RoundToInteger(left_s * kNanos) % step) / kNanos;
}

bool ScenarioDayEngine::AnyFailed() const { return engine_->AnyFailed(); }
bool ScenarioDayEngine::DayDone() const { return engine_->DayDone(); }
std::int64_t ScenarioDayEngine::ChargingCount() const { return engine_->ChargingCount(); }
std::vector<AircraftNow> ScenarioDayEngine::Fleet() const { return engine_->Fleet(); }

void ScenarioDayEngine::TellEvents(data::simulation::OperationsHistory& history) const { history.Observe(*engine_->events); }

std::vector<ScenarioDayEngine::Diagnostic> ScenarioDayEngine::DiagnosticsAfter(std::int64_t sequence) const {
  std::vector<Diagnostic> found;
  for (LogLine& line : engine_->DiagnosticsSince(sequence)) {
    const std::int64_t own = line->At("diagnostic_sequence").AsInteger();
    found.push_back({own, std::move(line)});
  }
  return found;
}

std::shared_ptr<const Json> ScenarioDayEngine::Summary() const {
  Json summary = engine_->Summary();
  const Json* const failures = summary.Find("pilot_failures");
  if (failures && failures->Truthy())
    if (Json failure = PilotFailure(); !failure.IsNull()) summary.AsRecord().Append("pilot_failure", std::move(failure));
  return std::make_shared<const Json>(std::move(summary));
}

// The last flight that failed.
Json ScenarioDayEngine::PilotFailure() const {
  const LogLine event = engine_->LastEvent(std::nullopt, "pilot_failed");
  if (!event) return {};
  const Json& flight_id = event->At("flight_id");
  const auto* const flight = flight_id.IsText() ? engine_->flights->Find(flight_id.AsText()) : nullptr;
  const auto place = [&](std::string models::FlightRow::* name, const char* id) {
    return flight && !((**flight).*name).empty() ? Json((**flight).*name) : event->At(id);
  };
  const Json* const reason = event->Find("reason");
  return Json::Object({{"aircraft_id", event->At("aircraft_id")},
                       {"flight_id", flight_id},
                       {"time_s", event->At("time_s")},
                       {"cause", CauseOfFailure(reason && reason->IsText() ? reason->AsText() : std::string())},
                       {"origin", place(&models::FlightRow::origin_name, "origin")},
                       {"destination", place(&models::FlightRow::destination_name, "destination")}});
}

}  // namespace aerodt::solutions::aam::mission
