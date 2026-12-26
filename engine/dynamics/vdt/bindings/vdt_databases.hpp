#pragma once

// The folder of an aircraft as Python names it.

#include <filesystem>
#include <string>
#include <utility>

#include "aerodt/engine/dynamics/vdt/vdt_plant.hpp"

namespace aerodt::engine::dynamics::vdt {

[[nodiscard]] inline std::filesystem::path PathFrom(const std::string& utf8) {
  return std::u8string(utf8.begin(), utf8.end());
}

[[nodiscard]] inline PlantDatabase DatabaseIn(const std::string& folder, std::string id, bool centre_on_rotors) {
  return PlantDatabase::Read(PathFrom(folder), centre_on_rotors ? CentreOfGravity::kRotorCentre : CentreOfGravity::kDatabase,
                             std::move(id));
}

}  // namespace aerodt::engine::dynamics::vdt
