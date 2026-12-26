#pragma once

// Immutable measured actuator values, separate from navigation estimation.
// The same fields as the dataclasses in engine/contracts/actuator_observation.py.

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/field.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

struct RotorObservation {
  std::string id;
  Number thrust_n;
  Number speed_radps;
  Number tilt_actual_rad;

  static constexpr auto Fields() {
    using Type = RotorObservation;
    return std::tuple{Field{"id", &Type::id}, Field{"thrust_n", &Type::thrust_n}, Field{"speed_radps", &Type::speed_radps},
                      Field{"tilt_actual_rad", &Type::tilt_actual_rad}};
  }
  friend bool operator==(const RotorObservation&, const RotorObservation&) = default;
};

struct TiltObservation {
  std::string id;
  std::string rotor_id;
  Number command;
  Number actual_rad;
  std::optional<Number> target_rad;
  std::optional<Number> rate_radps;

  static constexpr auto Fields() {
    using Type = TiltObservation;
    return std::tuple{Field{"id", &Type::id},
                      Field{"rotor_id", &Type::rotor_id},
                      Field{"command", &Type::command},
                      Field{"actual_rad", &Type::actual_rad},
                      Field{"target_rad", &Type::target_rad},
                      Field{"rate_radps", &Type::rate_radps}};
  }
  friend bool operator==(const TiltObservation&, const TiltObservation&) = default;
};

struct SurfaceObservation {
  std::string id;
  Number actual_rad;

  static constexpr auto Fields() {
    using Type = SurfaceObservation;
    return std::tuple{Field{"id", &Type::id}, Field{"actual_rad", &Type::actual_rad}};
  }
  friend bool operator==(const SurfaceObservation&, const SurfaceObservation&) = default;
};

struct ActuatorObservation {
  std::int64_t schema_version{};
  std::string package_id;
  std::string package_version;
  std::string airframe;
  Number physics_time_s;
  std::vector<RotorObservation> rotors;
  std::vector<TiltObservation> tilts;
  std::vector<SurfaceObservation> surfaces;
  std::optional<std::string> controller_id;
  std::optional<Number> mass_kg;
  std::optional<Number> manual_speed_limit_mps;
  std::optional<Number> manual_operating_speed_mps;
  std::optional<Number> commanded_speed_mps;

  static constexpr auto Fields() {
    using Type = ActuatorObservation;
    return std::tuple{Field{"schema_version", &Type::schema_version},
                      Field{"package_id", &Type::package_id},
                      Field{"package_version", &Type::package_version},
                      Field{"airframe", &Type::airframe},
                      Field{"physics_time_s", &Type::physics_time_s},
                      Field{"rotors", &Type::rotors},
                      Field{"tilts", &Type::tilts},
                      Field{"surfaces", &Type::surfaces},
                      Field{"controller_id", &Type::controller_id},
                      Field{"mass_kg", &Type::mass_kg},
                      Field{"manual_speed_limit_mps", &Type::manual_speed_limit_mps},
                      Field{"manual_operating_speed_mps", &Type::manual_operating_speed_mps},
                      Field{"commanded_speed_mps", &Type::commanded_speed_mps}};
  }
  friend bool operator==(const ActuatorObservation&, const ActuatorObservation&) = default;

  // The message of a flight model (`actuator_observation` version 1), where each group is an object keyed by the part's
  // id. The parts keep the order of the message. A member that is missing or that nobody knows is refused.
  [[nodiscard]] static ActuatorObservation FromRecord(const foundation::records::Json& message);
};

}  // namespace aerodt::engine::contracts
