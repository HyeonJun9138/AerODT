#pragma once

// Metrology of the fixed civilian library meshes, in their native length units.
//
// Coordinate order is forward, up, starboard. Reference measurements only locate pivots and seams. Configured SI
// dimensions are supplied by the electric package (design.hpp).

#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::models::electric_lab {

struct MultirotorShell {
  double body_length{};
  double beam{};
  double rotor_station{};  // along the diagonal
  double forward_station{};
  double mast_height{};
  double skid_drop{};
};

// A KP-2: the front rotors tilt, a boom on either side joins wing and tail.
struct JoinedShell {
  double span{};
  double length{};
  double beam{};
  double height{};
  double center{};
  double root{};
  double belly{};
  double front{};
  double rear{};
  double forward_up{};
  double aft_up{};
  double boom{};
  double shaft{};
};

struct ShellEntry {
  LibraryShell shell{};
  std::string_view name;      // in the record of a design
  std::string_view airframe;  // the only one it fits
};
[[nodiscard]] std::span<const ShellEntry> LibraryShells();
[[nodiscard]] std::optional<LibraryShell> ShellNamed(std::string_view name);
[[nodiscard]] std::string_view NameOf(LibraryShell shell);
[[nodiscard]] std::string_view AirframeOf(LibraryShell shell);

// The measurements of a shell of that kind, nullptr for one of the other kind.
[[nodiscard]] const MultirotorShell* MultirotorShellOf(LibraryShell shell);
[[nodiscard]] const JoinedShell* JoinedShellOf(LibraryShell shell);

struct BoomFit {
  double scale{};    // of the KP-2A cross section
  double datum_m{};  // of the wing above its root
};
// Every station on a given rail shares one horizontal datum. The local wing camber at 35% chord lies inside the original
// KP-2A lower spar.
[[nodiscard]] BoomFit FitBoom(const ElectricDesign& design, double lateral_m);

struct ShellDimensions {
  double height_m{};
  double clearance_m{};
};
[[nodiscard]] ShellDimensions DimensionsOf(const ElectricDesign& design, LibraryShell shell);

struct BoomOffset {
  double forward_m{};
  double up_m{};
};
// Retains the motor stations of a KP-2 unless the displaced spar leaves its saddle.
[[nodiscard]] BoomOffset BoomOffsetOf(const ElectricDesign& design, const JoinedShell& shell);

// The motors of a design on that shell.
[[nodiscard]] std::vector<DesignMotor> StationsOf(const ElectricDesign& design, LibraryShell shell, double wing_z_m);

}  // namespace aerodt::models::electric_lab
