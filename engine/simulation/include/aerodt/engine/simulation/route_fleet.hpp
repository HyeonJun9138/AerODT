#pragma once

// Finite aircraft and their physical stands in a route studio timetable.
//
//   StudyFleet fleet(ports, traffic);
//   StudyAircraft* aircraft = fleet.Candidates("VP001").front();
//   StudyStand* stand = fleet.FreeStand("VP002");
//   fleet.Dispatch({{aircraft, stand, stand_release_s, at_stand_s}}, turnaround_s);

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/route_design.hpp"

namespace aerodt::engine::simulation {

struct StudyAircraftType {
  std::string id;
  std::string name;
  std::int64_t count{};
  foundation::records::OrderedMap<std::string, std::int64_t> initial;  // how many begin the day at which vertiport
  int seats{};
  double cruise_mps{};
  std::optional<std::string> asset_id;  // the model a planner has chosen for one aircraft

  [[nodiscard]] static StudyAircraftType FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct StudyAircraft;

struct StudyStand {
  std::string id;  // "VP001:G1"
  std::string vertiport;
  std::string gate;
  StudyAircraft* aircraft{};
  double free_s{0.0};
};

struct StudyAircraft {
  std::string id;
  std::shared_ptr<const StudyAircraftType> type;
  StudyStand* stand{};  // null when a planner has taken it out
  const StudyStand* initial_stand{};
  double ready_s{0.0};
  std::int64_t flights{};
};

struct FleetPort {
  std::string id;
  std::vector<std::string> stands;
};
[[nodiscard]] std::vector<FleetPort> FleetPortsOf(const models::StudyNetwork& network);

// A flight that moves an aircraft to another stand.
struct StudyMove {
  StudyAircraft* aircraft{};
  StudyStand* stand{};
  double stand_release_s{};
  double at_stand_s{};
};

// Owns the stands and the aircraft; both stay where they are. One thread at a time.
class StudyFleet {
 public:
  using Stands = std::vector<StudyStand*>;

  // Without types a cabin of `seats` stands on half the stands of every vertiport. Throws foundation::text::Refusal when the
  // aircraft do not fit.
  StudyFleet(const std::vector<FleetPort>& ports, const std::optional<std::vector<StudyAircraftType>>& types, int seats,
             double cruise_mps);
  StudyFleet(const StudyFleet&) = delete;
  StudyFleet& operator=(const StudyFleet&) = delete;

  [[nodiscard]] const foundation::records::OrderedMap<std::string, Stands>& StandsByPort() const { return stands_; }
  [[nodiscard]] const std::vector<std::unique_ptr<StudyAircraft>>& Aircraft() const { return aircraft_; }

  // The stand that has been free the longest; null when all are taken.
  [[nodiscard]] StudyStand* FreeStand(const std::string& vertiport) const;
  // All of them, the longest free first.
  [[nodiscard]] std::vector<StudyStand*> FreeStands(const std::string& vertiport) const;
  // The aircraft at a vertiport, the first that is ready first.
  [[nodiscard]] std::vector<StudyAircraft*> Candidates(const std::string& vertiport) const;
  static void Dispatch(std::span<const StudyMove> moves, double turnaround_s);

  [[nodiscard]] foundation::records::Json ToRecord() const;

 private:
  void Place(const std::shared_ptr<const StudyAircraftType>& type, const std::string& vertiport);

  std::vector<std::unique_ptr<StudyStand>> all_stands_;
  foundation::records::OrderedMap<std::string, Stands> stands_;
  std::vector<std::unique_ptr<StudyAircraft>> aircraft_;
};

}  // namespace aerodt::engine::simulation
