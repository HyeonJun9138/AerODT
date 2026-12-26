#pragma once

// What a flight is told when it begins: the place it flies at, the figures of its aircraft and the exercise. Each is read once
// from the record the catalogue keeps; whatever else that record says is for the picture.

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"
#include "aerodt/solutions/aam/flight_simulation/mission_scenarios.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// A number that not every record has. Asking for one that is missing is a records::MissingField with its name.
class RecordNumber {
 public:
  explicit RecordNumber(const char* name) : name_(name) {}
  RecordNumber& operator=(double value) {
    value_ = value;
    return *this;
  }
  // Takes the member of its own name.
  void ReadFrom(const foundation::records::Json& record) { value_ = record.RealIf(name_); }

  [[nodiscard]] double Value() const {
    if (!value_) throw foundation::records::MissingField(name_);
    return *value_;
  }
  [[nodiscard]] double Or(double fallback) const { return value_.value_or(fallback); }

 private:
  const char* name_;
  std::optional<double> value_;
};

struct FlightSite {
  // A building of the register: its outline and its height above the ground it stands on.
  struct Building {
    std::string label;  // empty when it has none
    double height_m{};
    std::vector<PlanPoint> footprint;
  };
  // Heights of the ground above the pad on a square grid around it: rows from south to north, each from west to east.
  struct Terrain {
    double spacing_m{};
    std::int64_t half_cells{};
    std::vector<std::vector<double>> rise_m;
  };
  struct Origin {
    double latitude_deg{};
    double longitude_deg{};
    RecordNumber orthometric_height_m{"orthometric_height_m"};
  };
  struct Windsock {
    double latitude_deg{};
    double longitude_deg{};
    double height_m{};
  };

  std::string id;
  std::optional<Origin> origin;
  std::vector<Building> buildings;
  std::optional<Terrain> terrain;
  bool on_terrain{};  // the picture stands the field on the ground as it is, not on a plane
  RecordNumber range_m{"range_m"};
  RecordNumber return_altitude_m{"return_altitude_m"};
  RecordNumber ceiling_m{"ceiling_m"};
  RecordNumber pad_radius_m{"pad_radius_m"};  // of the pad a route begins and ends on
  // Of a field with a runway.
  RecordNumber heading_deg{"heading_deg"};
  RecordNumber runway_length_m{"length_m"};
  std::optional<Windsock> windsock;
  std::vector<std::vector<PlanPoint>> water;

  [[nodiscard]] static FlightSite FromRecord(const foundation::records::Json& site);
};

struct FlightProfile {
  std::string id;
  // What a full stick asks for in the sport mode.
  RecordNumber speed_mps{"speed_mps"};
  RecordNumber climb_mps{"climb_mps"};
  RecordNumber descent_mps{"descent_mps"};
  RecordNumber yaw_rate_deg_s{"yaw_rate_deg_s"};
  RecordNumber wing_bank_deg{"wing_bank_deg"};  // the steepest turn on the wing by hand; none: the rate alone counts
  RecordNumber endurance_minutes{"endurance_minutes"};
  RecordNumber takeoff_height_m{"takeoff_height_m"};
  RecordNumber cruise_height_m{"cruise_height_m"};  // the pilot may ask for the wing from here on
  RecordNumber wing_speed_mps{"wing_speed_mps"};  // from here on the wing carries
  RecordNumber rotor_span_m{"rotor_span_m"};
  RecordNumber collision_radius_m{"collision_radius_m"};
  RecordNumber mass_kg{"mass_kg"};
  // Of a runway aircraft.
  RecordNumber wingspan_m{"wingspan_m"};
  RecordNumber rotation_speed_mps{"rotation_speed_mps"};
  RecordNumber approach_speed_mps{"approach_speed_mps"};
  RecordNumber cruise_speed_mps{"cruise_speed_mps"};
  std::optional<models::HandCruise> hand_cruise;  // of an air taxi that is flown on its wing by hand
  bool cruise_supported{};
  bool control_surfaces{};  // drawn with panels of its own
  bool practice{};          // an air taxi on the practice field
  std::vector<std::string> wind_profiles;

  [[nodiscard]] static FlightProfile FromRecord(const foundation::records::Json& profile);
};

struct FlightScenario {
  // What a picture is to be taken of.
  struct Subject {
    double north_m{};
    double east_m{};
    double height_m{};
  };

  std::string id;
  std::vector<FieldPoint> waypoints;
  std::optional<Subject> subject;
  std::map<std::string, std::vector<FieldPoint>> departure_paths;  // by the name of the aircraft

  [[nodiscard]] static FlightScenario FromRecord(const foundation::records::Json& scenario);
};

}  // namespace aerodt::solutions::aam::flight_simulation
