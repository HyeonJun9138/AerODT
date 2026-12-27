#include "aerodt/communication/python/native_pilot.hpp"

#include <algorithm>
#include <bit>
#include <cmath>
#include <exception>
#include <system_error>
#include <utility>

#include "aerodt/communication/python/native_model_artifacts.hpp"

namespace aerodt::communication::python {
namespace {

using engine::contracts::GuidanceStatus;

constexpr std::size_t kMostWaypoints = 4096;

// The path itself, whatever links lead to it. A file that is not there keeps the name it was given.
[[nodiscard]] std::filesystem::path Resolved(const std::filesystem::path& file) {
  std::error_code problem;
  auto resolved = std::filesystem::weakly_canonical(std::filesystem::absolute(file, problem), problem);
  return problem ? file : resolved.make_preferred();
}

// The number of a library, when flights can be made in it.
[[nodiscard]] int Flyable(int abi) {
  if (abi < 1 || abi > 7) throw std::runtime_error("지원하지 않는 native pilot ABI");
  return abi;
}

[[nodiscard]] bool AllFinite(std::span<const double> values) {
  return std::all_of(values.begin(), values.end(), [](double value) { return std::isfinite(value); });
}

[[nodiscard]] std::span<const double> NumbersOf(std::span<const PilotWaypoint> waypoints) {
  return {reinterpret_cast<const double*>(waypoints.data()), waypoints.size() * 6};
}

}  // namespace

// ---- a library ----

PilotLibrary::PilotLibrary(const std::filesystem::path& file) : file_(Resolved(file)) {
  const LibraryFunctions exports(file_, "aerodt_pilot_");
  exports.Take(functions_.abi, "abi");
  abi_ = Flyable(functions_.abi());
  exports.Take(functions_.error, "error");
  exports.Take(functions_.create, "create");
  exports.TakeIf(functions_.create_weather_v1, "create_weather_v1");
  exports.Take(functions_.step, "step");
  exports.TakeIf(functions_.waypoint_start_v1, "waypoint_start_v1");
  exports.Take(functions_.destroy, "destroy");
  exports.TakeIf(functions_.actuator_observation_v1, "actuator_observation_v1");
  exports.TakeIf(functions_.control_surfaces, "control_surfaces");
  if (ReplacesArrival()) exports.Take(functions_.replace_arrival, "replace_arrival");
  exports.TakeIf(functions_.continue_from_v1, "continue_from_v1");
  if (GuidesLanding()) {
    exports.Take(functions_.set_landing_yaw, "set_landing_yaw");
    exports.Take(functions_.guidance_status, "guidance_status");
  }
  if (TakesTraffic()) exports.Take(functions_.traffic, "traffic");
  if (Tunable()) exports.Take(functions_.create_tuned, "create_tuned");
}

PilotLibrary::PilotLibrary(const PilotFunctions& functions, int abi) : functions_(functions), abi_(Flyable(abi)) {}

std::shared_ptr<FlightPhysics> PilotLibrary::Create(std::span<const PilotWaypoint> waypoints, double heading_deg, double landing_heading_deg,
                                                    std::span<const double> tuning,
                                                    const std::optional<engine::contracts::FlightWeather>& weather) const {
  return std::make_shared<NativePilot>(shared_from_this(), waypoints, heading_deg, landing_heading_deg, tuning, weather);
}

std::runtime_error PilotLibrary::Problem() const {
  const char* text = functions_.error ? functions_.error() : nullptr;
  return std::runtime_error(text && *text ? text : "native pilot failed");
}

std::filesystem::path StandardPilotLibrary(const std::filesystem::path& root) {
  if (auto named = PathInEnvironment("AERODT_UAM_PILOT_LIBRARY"); !named.empty()) return named;
  return ArtifactPath("pilot", "conventional1600", root);
}

// ---- a flight ----

NativePilot::NativePilot(std::shared_ptr<const PilotLibrary> library, std::span<const PilotWaypoint> waypoints, double heading_deg,
                         double landing_heading_deg, std::span<const double> tuning,
                         const std::optional<engine::contracts::FlightWeather>& weather)
    : library_(std::move(library)) {
  if (waypoints.empty() || waypoints.size() > kMostWaypoints) throw std::invalid_argument("invalid waypoint array");
  const auto numbers = NumbersOf(waypoints);
  if (!AllFinite(numbers) || !std::isfinite(heading_deg) || !std::isfinite(landing_heading_deg)) {
    throw std::invalid_argument("non-finite flight profile");
  }
  if (tuning.size() > 15 && library_->Abi() < 3) {
    throw std::runtime_error("접근 수평속도 적용을 위해 native pilot을 재빌드하고 서버를 재시작하세요");
  }
  if (weather && !library_->KnowsWeather()) {
    throw std::runtime_error("flight_weather: 다중 비행 엔진을 다시 빌드하고 서버를 재시작하세요.");
  }
  // A library that takes no numbers flies its own.
  if (!weather && !library_->Tunable()) tuning = {};
  if (!AllFinite(tuning)) throw std::invalid_argument("non-finite pilot tuning");
  const auto& functions = library_->Functions();
  const int count = static_cast<int>(waypoints.size());
  const double* controls = tuning.empty() ? nullptr : tuning.data();
  if (weather) {
    const auto station = weather->Values();
    flight_ = functions.create_weather_v1(numbers.data(), count, heading_deg, landing_heading_deg, controls, static_cast<int>(tuning.size()),
                                          station.data(), static_cast<int>(station.size()));
  } else if (controls) {
    flight_ = functions.create_tuned(numbers.data(), count, heading_deg, landing_heading_deg, controls, static_cast<int>(tuning.size()));
  } else {
    flight_ = functions.create(numbers.data(), count, heading_deg, landing_heading_deg);
  }
  if (!flight_) throw library_->Problem();
}

NativePilot::~NativePilot() {
  try {
    Close();
  } catch (const std::exception&) {
    // The library broke down. What it had of the flight is lost.
  }
}

void NativePilot::RequireOpen() const {
  if (!flight_) throw std::runtime_error("pilot is closed");
}

PilotOutput NativePilot::Advance(double seconds, const std::optional<NedPosition>& hold) {
  RequireOpen();
  if (!(seconds >= 0 && seconds <= 2)) throw std::invalid_argument("native step outside 0..2 seconds");
  if (hold && !AllFinite(*hold)) throw std::invalid_argument("invalid hold position");
  std::array<double, 17> output{};
  if (library_->Functions().step(flight_, seconds, hold ? hold->data() : nullptr, output.data())) throw library_->Problem();
  return std::bit_cast<PilotOutput>(output);
}

std::optional<std::array<double, 4>> NativePilot::ControlSurfaces() const {
  const auto read = library_->Functions().control_surfaces;
  std::array<double, 4> degrees{};
  if (!flight_ || !read || !read(flight_, degrees.data(), static_cast<int>(degrees.size()))) return std::nullopt;
  return degrees;
}

std::shared_ptr<const std::string> NativePilot::ActuatorObservation() const {
  const auto read = library_->Functions().actuator_observation_v1;
  const char* text = flight_ && read ? read(flight_) : nullptr;
  return text && *text ? std::make_shared<const std::string>(text) : nullptr;
}

GuidanceStatus NativePilot::Guidance() const {
  RequireOpen();
  if (!library_->GuidesLanding()) return {.available = false, .reason = "unsupported", .waypoint_index = {}, .landing_yaw_mutable = {}};
  int waypoint = 0;
  int landing_yaw_mutable = 0;
  const char* reason = library_->Functions().guidance_status(flight_, &waypoint, &landing_yaw_mutable);
  if (!reason) throw library_->Problem();
  return {.available = true, .reason = reason, .waypoint_index = waypoint, .landing_yaw_mutable = landing_yaw_mutable != 0};
}

std::optional<double> NativePilot::WaypointStart(int waypoint) const {
  RequireOpen();
  const auto read = library_->Functions().waypoint_start_v1;
  if (!read) return std::nullopt;
  if (waypoint < 0) throw std::invalid_argument("invalid waypoint index");
  const double start_s = read(flight_, waypoint);
  if (!std::isfinite(start_s) || start_s < 0) throw std::invalid_argument("waypoint has not been reached");
  return start_s;
}

void NativePilot::SetTraffic(double right_m, double speed_factor) {
  RequireOpen();
  if (!(right_m >= 0 && right_m <= 80) || !(speed_factor >= .75 && speed_factor <= 1)) throw std::invalid_argument("invalid traffic intent");
  if (!library_->TakesTraffic()) {
    if (right_m != 0 || speed_factor != 1) throw std::runtime_error("교통 회피 적용을 위해 native pilot 재빌드가 필요합니다");
    return;
  }
  if (library_->Functions().traffic(flight_, right_m, speed_factor)) throw library_->Problem();
}

bool NativePilot::SetLandingHeading(double heading_deg) {
  RequireOpen();
  if (!std::isfinite(heading_deg)) throw std::invalid_argument("landing yaw must be finite degrees");
  if (!library_->GuidesLanding()) throw std::runtime_error("착륙 방위 갱신에는 native pilot ABI 5 이상이 필요합니다");
  const int answer = library_->Functions().set_landing_yaw(flight_, heading_deg);
  if (answer < 0) throw library_->Problem();
  return answer != 0;
}

bool NativePilot::ReplaceArrival(int expected_waypoint, int first, std::span<const PilotWaypoint> waypoints, double landing_heading_deg) {
  RequireOpen();
  if (!library_->ReplacesArrival()) return false;
  if (waypoints.size() < 2 || waypoints.size() > kMostWaypoints) throw std::invalid_argument("invalid arrival waypoints");
  const auto numbers = NumbersOf(waypoints);
  if (!AllFinite(numbers) || !std::isfinite(landing_heading_deg)) throw std::invalid_argument("non-finite arrival update");
  const int answer = library_->Functions().replace_arrival(flight_, expected_waypoint, first, numbers.data(),
                                                           static_cast<int>(waypoints.size()), landing_heading_deg);
  if (answer < 0) throw library_->Problem();
  return answer != 0;
}

bool NativePilot::ContinueFrom(int expected_waypoint, int waypoint) {
  RequireOpen();
  if (!library_->Functions().continue_from_v1) return false;
  const int answer = library_->Functions().continue_from_v1(flight_, expected_waypoint, waypoint);
  if (answer < 0) throw library_->Problem();
  return answer != 0;
}

void NativePilot::Close() {
  if (!flight_) return;
  library_->Functions().destroy(flight_);
  flight_ = nullptr;
}

}  // namespace aerodt::communication::python
