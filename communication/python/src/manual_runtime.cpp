#include "aerodt/communication/python/manual_runtime.hpp"

#include <bit>
#include <exception>
#include <stdexcept>
#include <utility>

namespace aerodt::communication::python {

using engine::contracts::FlightWeather;
using engine::contracts::PilotGuidanceGoal;
using engine::contracts::PilotVehicleCommand;

CockpitOutput CockpitPhysics::Fly(const PilotVehicleCommand& command, int ticks) {
  const PilotGuidanceGoal goal = command.guidance.value_or(PilotGuidanceGoal{});
  Guide(command.guidance.has_value(), goal.heading_deg, goal.down_m, goal.speed_mps);
  SetDirectPower(command.direct_power);
  return Step({.throttle = command.throttle,
               .roll = command.roll,
               .pitch = command.pitch,
               .on_wing = command.flight_mode == "fixed_wing" ? 1.0 : 0.0,
               .yaw = command.yaw},
              ticks);
}

// ---- a library ----

ManualLibrary::ManualLibrary(const std::filesystem::path& file) {
  const LibraryFunctions library(file, "aerodt_manual_");
  file_ = library.File();
  library.Take(functions_.error, "error");
  library.Take(functions_.create, "create");
  library.Take(functions_.step_v2, "step_v2");
  library.Take(functions_.destroy, "destroy");
  library.Take(functions_.surface, "surface");
  library.Take(functions_.deck, "deck");
  library.TakeIf(functions_.create_weather_v1, "create_weather_v1");
  library.TakeIf(functions_.set_wind_v1, "set_wind_v1");
  library.TakeIf(functions_.override_wind_v1, "override_wind_v1");
  library.TakeIf(functions_.guidance, "guidance");
  library.TakeIf(functions_.direct_power, "direct_power");
  library.TakeIf(functions_.operating_speed, "operating_speed");
  library.TakeIf(functions_.collective, "collective");
  library.TakeIf(functions_.control_surfaces, "control_surfaces");
  library.TakeIf(functions_.actuator_observation_v1, "actuator_observation_v1");
}

std::string ManualLibrary::Problem() const {
  const char* const text = functions_.error();
  return text && *text ? text : "manual flight failed";
}

// ---- a flight ----

ManualRuntime::ManualRuntime(std::shared_ptr<const ManualLibrary> library, double heading_deg,
                             const std::optional<FlightWeather>& weather)
    : library_(std::move(library)), weather_given_(weather.has_value()) {
  const ManualFunctions& functions = library_->Functions();
  if (weather) {
    if (!library_->KnowsWeather()) {
      throw std::runtime_error("flight_weather: 수동 비행 엔진을 다시 빌드하고 서버를 재시작하세요.");
    }
    const auto values = weather->Values();
    flight_ = functions.create_weather_v1(heading_deg, values.data(), static_cast<int>(values.size()));
  } else {
    flight_ = functions.create(heading_deg);
  }
  if (!flight_) throw std::runtime_error(library_->Problem());
}

ManualRuntime::~ManualRuntime() {
  try {
    Close();
  } catch (const std::exception&) {
    // The library broke down. What it had of the flight is lost.
  }
}

void ManualRuntime::Accepted(int answer) const {
  if (!answer) throw std::invalid_argument(library_->Problem());
}

CockpitOutput ManualRuntime::Step(const StickInput& stick, int ticks) {
  const auto input = std::bit_cast<std::array<double, 5>>(stick);
  std::array<double, 13> output{};
  if (!flight_ || !library_->Functions().step_v2(flight_, input.data(), ticks, output.data())) {
    throw std::runtime_error(library_->Problem());
  }
  return std::bit_cast<CockpitOutput>(output);
}

void ManualRuntime::Guide(bool enabled, double heading_deg, double down_m, double speed_mps) {
  if (CanGuide()) {
    Accepted(library_->Functions().guidance(flight_, enabled ? 1 : 0, heading_deg, down_m, speed_mps));
  } else if (enabled) {
    throw std::runtime_error("AP native library rebuild required");
  }
}

void ManualRuntime::SetDirectPower(bool enabled) {
  if (const auto set = library_->Functions().direct_power) {
    Accepted(set(flight_, enabled ? 1 : 0));
  } else if (enabled) {
    throw std::runtime_error("스로틀 직접 추력을 위해 수동 비행 엔진을 다시 빌드하세요");
  }
}

void ManualRuntime::SetOperatingSpeed(double speed_mps) {
  const auto set = library_->Functions().operating_speed;
  if (!set) throw std::runtime_error("운용 속도 적용을 위해 수동 제어 라이브러리를 다시 빌드하세요");
  Accepted(set(flight_, speed_mps));
}

void ManualRuntime::SetGround(double down_m) { Accepted(library_->Functions().surface(flight_, down_m)); }

void ManualRuntime::AddDeck(std::span<const std::array<double, 2>> outline_ne_m, double down_m) {
  // Pairs of doubles lie one after the other, as the library reads them.
  static_assert(sizeof(std::array<double, 2>) == 2 * sizeof(double));
  const double* const numbers = outline_ne_m.empty() ? nullptr : outline_ne_m.front().data();
  Accepted(library_->Functions().deck(flight_, numbers, static_cast<int>(outline_ne_m.size()), down_m));
}

void ManualRuntime::SetWind(const std::array<double, 3>& velocity_ned_mps) {
  if (!CanChangeWind()) throw std::invalid_argument("이 비행 모델에서는 풍속을 직접 변경할 수 없습니다.");
  Accepted(library_->Functions().set_wind_v1(flight_, velocity_ned_mps[0], velocity_ned_mps[1], velocity_ned_mps[2]));
}

void ManualRuntime::OverrideWind(const std::array<double, 3>& wind) {
  if (const auto write = library_->Functions().override_wind_v1) {
    Accepted(write(flight_, wind[0], wind[1], wind[2]));
  } else {
    SetWind(wind);
  }
}

std::optional<double> ManualRuntime::Collective() const {
  const auto read = library_->Functions().collective;
  if (!read) return std::nullopt;
  return flight_ ? read(flight_) : 0.0;  // a flight that is closed gives no power
}

std::optional<std::array<double, 4>> ManualRuntime::ControlSurfaces() const {
  const auto read = library_->Functions().control_surfaces;
  std::array<double, 4> degrees{};
  if (!flight_ || !read || !read(flight_, degrees.data(), static_cast<int>(degrees.size()))) return std::nullopt;
  return degrees;
}

std::shared_ptr<const std::string> ManualRuntime::ActuatorObservation() const {
  const auto read = library_->Functions().actuator_observation_v1;
  const char* const text = flight_ && read ? read(flight_) : nullptr;
  return text && *text ? std::make_shared<const std::string>(text) : nullptr;
}

void ManualRuntime::Close() {
  if (!flight_) return;
  library_->Functions().destroy(flight_);
  flight_ = nullptr;
}

}  // namespace aerodt::communication::python
