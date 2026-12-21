#pragma once

#include <algorithm>
#include <cmath>
#include <charconv>
#include <limits>
#include <stdexcept>
#include <string>
#include <string_view>
#include "aerodt/digital_twin/runtime/uam_vehicle_runtime.hpp"

// The scalar reports overall tilt progress for the legacy state/status fields.
// Opposite hinge directions cancel in a signed mean. Individual signed
// angles remain available in the actuator observation below.
[[nodiscard]] inline double MeanTiltMagnitudeRad(
    const aerodt::digital_twin::runtime::UamTickResult& tick) {
  if (tick.tilts.empty()) return 0.0;
  double total = 0.0;
  for (const auto& tilt : tick.tilts) total += std::abs(tilt.value.angle_rad);
  return total / static_cast<double>(tick.tilts.size());
}

// Read-only observations at the external adapter, never an alternate state owner.
struct ActuatorTelemetry {
  std::string json;
  void Capture(const aerodt::digital_twin::runtime::UamTickResult& tick,
               const aerodt::digital_twin::runtime::UamRuntimeConfig& config,
               double operating_speed = 0, double commanded_speed = 0) {
    // A flight owns its buffer. Keep the 17-digit, round-trip numeric
    // contract without repeatedly constructing locale-dependent streams.
    json.clear();
    if (json.capacity() < 2048) json.reserve(2048);
    json += "{\"schema_version\":1";
    Identifier(",\"package_id\":", config.package_id);
    Identifier(",\"package_version\":", config.package_version);
    Identifier(",\"airframe\":", config.airframe_id);
    Identifier(",\"controller_id\":", config.controller_id);
    Number(",\"mass_kg\":", config.fast_physics.mass_kg);
    Number(",\"physics_time_s\":", std::chrono::duration<double>(tick.state.vehicle.time.elapsed).count());
    json += ",\"rotors\":{";
    for (std::size_t i=0;i<tick.rotors.size();++i) {
      const auto& r=tick.rotors[i];
      double angle=0;
      for (std::size_t j=0;j<config.tilts.size();++j)
        if (config.tilts[j].target_rotor_id==r.id) angle=tick.tilts[j].value.angle_rad;
      Identifier(i ? "," : "", r.id);
      Number(":{\"thrust_n\":", r.value.thrust_n);
      Number(",\"speed_radps\":", r.value.rotating_speed_radps);
      Number(",\"tilt_actual_rad\":", angle);
      json += '}';
    }
    json += "},\"tilts\":{";
    for (std::size_t i=0;i<tick.tilts.size();++i) {
      const auto& t=tick.tilts[i];
      const auto& hinge = config.tilts[i];
      Identifier(i ? "," : "", t.id);
      Identifier(":{\"rotor_id\":", hinge.target_rotor_id);
      // Only the display channel is normalized. Preserve signed trim in the target.
      Number(",\"command\":", std::clamp(t.value.mapped_control, 0., 1.));
      Number(",\"target_rad\":", hinge.parameters.AngleForControl(t.value.mapped_control));
      Number(",\"actual_rad\":", t.value.angle_rad);
      Number(",\"rate_radps\":", t.value.rate_radps);
      json += '}';
    }
    json += "},\"surfaces\":{";
    for (std::size_t i=0;i<tick.control_surfaces.size();++i) {
      const auto& s=tick.control_surfaces[i];
      Identifier(i ? "," : "", s.id);
      Number(":{\"actual_rad\":", s.value.angle_rad);
      json += '}';
    }
    json += '}';
    if (operating_speed > 0) {
      Number(",\"manual_operating_speed_mps\":", operating_speed);
      Number(",\"commanded_speed_mps\":", commanded_speed);
    }
    json += '}';
  }

 private:
  void Identifier(std::string_view prefix, std::string_view value) {
    json += prefix;
    json += '"';
    for (const auto c : value) {
      if (c == '"' || c == '\\') json += '\\';
      if (static_cast<unsigned char>(c) < 32) {
        constexpr char hex[] = "0123456789abcdef";
        json += "\\u00";
        json += hex[c >> 4];
        json += hex[c & 15];
      } else {
        json += c;
      }
    }
    json += '"';
  }

  void Number(std::string_view prefix, double value) {
    char buf[32];
    const auto [end, error] = std::to_chars(buf, buf + sizeof buf, value,
        std::chars_format::general, std::numeric_limits<double>::max_digits10);
    if (error != std::errc{} || !std::isfinite(value))
      throw std::runtime_error("Invalid actuator observation");
    json += prefix;
    json.append(buf, end);
  }
};
