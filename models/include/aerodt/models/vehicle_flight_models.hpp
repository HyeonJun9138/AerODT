#pragma once

// Which flight dynamics and controller every offered aircraft is bound to, read from the installed aircraft packages.
//
// Physical values and the controller's identity come from each package's manifest. Every offered aircraft needs a binding,
// also one that only looks different: an unknown aircraft never gets some controller silently.
//
// A catalogue is made once from the folder of the packages and handed to whoever needs it. It never changes afterwards, so
// any number of threads may ask it.

#include <cstdint>
#include <exception>
#include <filesystem>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <variant>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

// The hardest turn, and the slowest one through the air, in which the aircraft holds its height for the autopilot of a flight
// by hand. Measured with the library of its cockpit; an entry in flight_model_bindings.json.
struct HandTurn {
  double acceleration_mps2{};
  double slowest_mps{};
};

// How somebody flies the aircraft on its wing by hand in the flying room. Measured with what flies it there: the library of its
// cockpit (an entry in flight_model_bindings.json) or the plant of its single flights (engine/dynamics/catalog.json). Speeds are
// through the air unless they say otherwise.
struct HandCruise {
  // An aircraft that slows down this gently at first, with its rotors still turned forward: until it is so slow.
  struct SlowBrake {
    double brake_mps2{};
    double until_mps{};
  };

  double lowest_m{};            // the change to the wing begins no lower than this above the take-off
  double usual_mps{};           // the change leads to this speed
  double slowest_mps{};         // between these two the pilot makes it slower and faster
  double fastest_mps{};
  double slowest_ground_mps{};  // over the ground, for a controller that raises its rotors by that speed; 0 for the others
  double turn_mps2{};           // the hardest turn, sideways: MostTurnRadps
  double climb_mps{};           // the fastest climb and descent
  double stop_lag_s{};          // called back, it seems to fly on for so long before it brakes: for the way it says it needs
  double stop_lag_climbing_s{};  // so much longer when it is called back in its fastest climb or descent
  double turn_lag_s{};           // on its rotors its nose turns on for so long once it is asked to stop: 0 for one that stops at once
  std::optional<SlowBrake> slow_brake;
  // What has to be left in a battery whose voltage its rotors feel: with less they no longer carry it.
  struct Battery {
    double rotors_pct{};       // for the rotors at all
    double change_pct{};       // more for the way back from the wing
    double hover_pct_per_s{};  // and for every second on the rotors
  };
  std::optional<Battery> battery;  // none: it is an estimate for the screen
  // A climb ends so far below the height it is for: the height hold of the aircraft does the rest.
  static constexpr double kLevelsOffM = 2.0;
  double levels_off_m{kLevelsOffM};
  // A gust from behind comes faster than an aircraft of tons speeds up. This share of its slowest speed has to be left when the
  // strongest one of a wind has taken its part: the wind of its flight decides from that how slowly it may fly, and whether.
  static constexpr double kInGusts = 1.08;
  double in_gusts{kInGusts};

  // Throws std::invalid_argument for figures nobody can fly by.
  [[nodiscard]] static HandCruise FromRecord(const foundation::records::Json& record);
  // What its hardest turn is at this speed over the ground. One that hardly moves turns no faster than at 4 m/s.
  [[nodiscard]] double MostTurnRadps(double speed_mps) const;
};

struct FlightModel {
  std::string id;
  std::string package_id;
  std::string package_version;
  std::string airframe;
  std::string controller_id;
  double mass_kg{};
  std::int64_t rotor_count{};
  std::int64_t tilt_count{};
  double tested_cruise_mps{};
  std::string label;
  std::string native_variant;                  // names the files of its flight library
  std::string visual_asset_id;                 // the aircraft the package was made for
  std::vector<std::string> rotor_ids;          // sorted
  std::vector<std::string> tilting_rotor_ids;  // sorted
  std::optional<HandTurn> hand_turn;           // none: that of every aircraft
  std::optional<HandCruise> hand_cruise;       // none: the flying room keeps it on its rotors

  // What a plan saves of its model: the physics, not the files and the looks.
  [[nodiscard]] foundation::records::Json Reference() const;
};

// Nominal timing of a model for estimates of an arrival. Kept apart from the saved pin: these are no limits of the flight.
// The values here are those of a route without a model.
struct EtaPerformance {
  double acceleration_mps2{1.5};
  double turn_acceleration_mps2{1.5};
  double turn_speed_mps{15.0};
  double transition_s{12.0};
  // What the pilot of the model plans a corner of its route with, as its flight configuration has it. A corner that asks for more
  // than the wing can do is flown on the rotors; without a sideways acceleration a corner goes by its angle alone.
  struct Corners {
    double rotor_mps{15.0};
    double wing_mps{32.0};
    double lateral_mps2{2.0};
    double braking_response_s{6.0};
    // Its pilot keeps room to brake: he reckons with the speed a way down gives back, and stays on the rotors through a short gap
    // between two corners. For an airframe that has little to brake with.
    bool budgets_braking{};
  };
  Corners corners;
  // Some models hardly climb while they change to the wing: below that speed no faster than that. 0: as fast as they are told.
  double climbs_slowly_below_mps{};
  double climbs_slowly_mps{};
  // How fast it slows down on its wing in level flight, from flown days. On a way down it is less, on a climb more. 0: as its pilot asks.
  double slows_on_wing_mps2{};
  // How a model goes over to its rotors before the approach, from flown days.
  struct ToTheRotors {
    double decides_in_s{};  // it comes there a little faster than told, and goes over as soon as it is as slow as it should be
    double answers_in_s{};  // from then on until it becomes slower
    double levels_off_m{};  // some do not become that slow on a steep way down: only so far before its end. 0: they do
  };
  std::optional<ToTheRotors> to_the_rotors;  // none: at the place its pilot keeps free for it, and `braking_response_s` later
};

class FlightModelCatalog {
 public:
  // `packages` is the folder models/packages/vehicles/air. A package with a fault does not stand in the way of the others:
  // the fault is thrown to whoever asks for that model.
  explicit FlightModelCatalog(const std::filesystem::path& packages);

  // The same object every time. Throws std::invalid_argument for an unknown model and for a package that contradicts
  // itself, std::filesystem::filesystem_error when one of its files is not there.
  [[nodiscard]] const std::shared_ptr<const FlightModel>& Model(const std::optional<std::string>& id) const;
  // Without an aircraft the model of the standard air taxi.
  [[nodiscard]] const std::shared_ptr<const FlightModel>& ForAircraft(const std::optional<std::string>& asset_id = {}) const;
  // The model a plan was made with. `saved` is what the plan kept of it (`Reference`), null in a plan that kept nothing.
  // Throws std::invalid_argument when the aircraft has another model by now.
  [[nodiscard]] const std::shared_ptr<const FlightModel>& ForPlan(const std::optional<std::string>& asset_id,
                                                                  const foundation::records::Json& saved) const;
  [[nodiscard]] const EtaPerformance& TimingOf(const std::optional<std::string>& id) const;

 private:
  template <typename Value>
  using Loaded = std::variant<Value, std::exception_ptr>;  // or why it could not be read
  struct Package {
    Loaded<std::shared_ptr<const FlightModel>> model;
    Loaded<EtaPerformance> timing;
  };

  std::map<std::string, Package> packages_;         // by model
  std::map<std::string, std::string> aircraft_;     // the model of each aircraft
};

}  // namespace aerodt::models
