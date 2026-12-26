#pragma once

// Stand-ins for the five simulation models other teams supply.
//
// Each fills one seat of engine/contracts/sdc.hpp with the simplest model that makes the
// verification environment run end to end: a circular orbit with a battery, links decided by
// geometry, scenes that are descriptions rather than pictures. They are placeholders with
// stated rules, not the programme's models, and every run records that it used them.

#include <cstdint>
#include <map>
#include <optional>
#include <span>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/sdc.hpp"
#include "aerodt/solutions/satellite/mission_simulation/configuration.hpp"
#include "aerodt/solutions/satellite/mission_simulation/orbit.hpp"

namespace aerodt::solutions::satellite::mission_simulation {

namespace seats = engine::contracts::sdc;

// Satellite model: orbit propagation and power change.
class StandInSatelliteModel final : public seats::SatelliteModel {
 public:
  StandInSatelliteModel(std::span<const Member> members, double epoch_unix_s, const PowerParameters& power);

  // Throws MissingField with the identifier of a satellite it does not know.
  [[nodiscard]] seats::SatelliteState State(const std::string& satellite_id, double time_s, double step_s, double load_w,
                                            double battery_soc) override;

 private:
  std::unordered_map<std::string, Propagator> orbits_;
  double epoch_unix_s_;
  PowerParameters power_;
};

// Communication model: contact opportunities, delay and loss.
//
// Inter-satellite links follow the usual grid: each satellite to the one ahead and behind in
// its plane and to the same slot in the neighbouring planes. A link is up while the two ends
// see each other within range. A ground link is up above the station's mask, and only one
// that is up is told.
class StandInCommunicationModel final : public seats::CommunicationModel {
 public:
  static constexpr double kHorizonS = 10800.0;
  static constexpr double kSearchStepS = 20.0;

  StandInCommunicationModel(std::span<const Member> members, std::span<const Station> stations, double epoch_unix_s,
                            const CommunicationParameters& parameters);

  // Of `satellites` it reads who they are and where. Both ends of every pair have to be among them.
  [[nodiscard]] std::vector<seats::LinkState> Links(double time_s, std::span<const seats::SatelliteState> satellites) override;
  [[nodiscard]] std::optional<double> NextGroundContactS(const std::string& satellite_id, double time_s) override {
    return NextGroundContactS(satellite_id, time_s, kHorizonS, kSearchStepS);
  }
  // When this satellite next rises over any station, looked up once per contact: what was
  // found is the answer until that time has passed.
  [[nodiscard]] std::optional<double> NextGroundContactS(const std::string& satellite_id, double time_s, double horizon_s,
                                                         double step_s);
  [[nodiscard]] std::vector<Pair> Pairs() const override { return pairs_; }

 private:
  struct Ground {
    Station station;
    Vector position_ecef_m;
  };
  // The contact that was found, or the time before which there is no use in looking again.
  struct Contact {
    std::optional<double> at_s;
    double look_again_s{};
  };

  std::unordered_map<std::string, Propagator> orbits_;
  std::vector<Ground> ground_;
  double epoch_unix_s_;
  CommunicationParameters parameters_;
  std::vector<Pair> pairs_;  // sorted, the smaller name first
  std::unordered_map<std::string, Contact> next_contact_;
};

// Observation model: scene supply with place and time.
//
// A satellite images a target while its ground point is inside the target's circle and the
// Sun is up there, once in a capture interval. A scene here is a description (cloud cover,
// object count) drawn from the scenario seed, standing in for the picture the real model
// supplies.
class StandInObservationModel final : public seats::ObservationModel {
 public:
  // `seed` as in Scenario::seed.
  StandInObservationModel(std::span<const Target> targets, double epoch_unix_s, const ObservationParameters& parameters,
                          std::string seed);

  // Of `satellites` it reads who they are and which place they are over.
  [[nodiscard]] std::vector<seats::Scene> Scenes(double time_s, double step_s,
                                                 std::span<const seats::SatelliteState> satellites) override;

 private:
  [[nodiscard]] seats::SceneDescription Describe(const std::string& satellite_id, const std::string& target_id,
                                                 const std::string& interval) const;

  std::vector<Target> targets_;
  double epoch_unix_s_;
  ObservationParameters parameters_;
  std::string seed_;
  std::map<std::pair<std::string, std::string>, double> last_taken_s_;  // by satellite and target
};

// Resource model: computing and storage. Every satellite has the same, one job at a time.
class StandInResourceModel final : public seats::ResourceModel {
 public:
  explicit StandInResourceModel(const ResourceParameters& parameters) : parameters_(parameters) {}

  [[nodiscard]] seats::Capacity CapacityOf(const std::string& satellite_id) override;

 private:
  ResourceParameters parameters_;
};

// Mission execution model: how long carrying out a command takes.
class StandInMissionExecutionModel final : public seats::MissionExecutionModel {
 public:
  StandInMissionExecutionModel(const MissionParameters& mission, const PowerParameters& power)
      : mission_(mission), power_(power) {}

  [[nodiscard]] double AnalysisSeconds(const std::string& satellite_id, double size_mb) override;
  [[nodiscard]] double TransferMegabytes(const seats::LinkState& link, double step_s) override;
  [[nodiscard]] double LoadW(bool computing, bool transmitting) override;

 private:
  MissionParameters mission_;
  PowerParameters power_;
};

// One model for each seat, as the configuration names them.
[[nodiscard]] seats::SimulationModels BuildModels(const Configuration& configuration, std::span<const Member> members);

}  // namespace aerodt::solutions::satellite::mission_simulation
