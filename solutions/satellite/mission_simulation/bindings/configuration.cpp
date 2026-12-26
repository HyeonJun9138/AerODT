#include "aerodt/solutions/satellite/mission_simulation/configuration.hpp"

#include <tuple>

#include "aerodt/communication/python/binding.hpp"

namespace simulation = aerodt::solutions::satellite::mission_simulation;
namespace sdc = aerodt::engine::contracts::sdc;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::Number;

namespace {

[[nodiscard]] Json Written(const Number& number) { return number.IsWhole() ? Json(number.Whole()) : Json(number.Real()); }

[[nodiscard]] Json ConstellationOf(const simulation::Shell& shell) {
  if (shell.layout == simulation::Shell::Layout::kOrbits) {
    Json orbits = Json::Array();
    for (const auto& orbit : shell.orbits) {
      orbits.Append(Json::Object({{"id", orbit.id},
                                  {"name", orbit.name},
                                  {"plane", orbit.plane},
                                  {"altitude_km", orbit.altitude_km},
                                  {"inclination_deg", orbit.inclination_deg},
                                  {"raan_deg", orbit.raan_deg},
                                  {"phase_deg", orbit.phase_deg}}));
    }
    return Json::Object({{"layout", "orbits"}, {"orbits", orbits}});
  }
  const auto& pattern = shell.pattern;
  return Json::Object({{"layout", "walker"}, {"altitude_km", pattern.altitude_km}, {"inclination_deg", pattern.inclination_deg},
                       {"planes", pattern.planes}, {"per_plane", pattern.per_plane}, {"phasing", pattern.phasing},
                       {"raan_spread_deg", pattern.raan_spread_deg}, {"raan_offset_deg", pattern.raan_offset_deg}});
}

[[nodiscard]] Json ParametersOf(const simulation::Parameters& parameters) {
  const auto& [power, communication, resource, mission, observation] = parameters;
  return Json::Object({{"power", Json::Object({{"panel_w", Written(power.panel_w)},
                                               {"base_load_w", power.base_load_w},
                                               {"compute_load_w", power.compute_load_w},
                                               {"transmit_load_w", power.transmit_load_w},
                                               {"battery_wh", power.battery_wh},
                                               {"initial_soc", power.initial_soc}})},
                       {"communication", Json::Object({{"isl_max_range_km", communication.isl_max_range_km},
                                                       {"isl_capacity_mbps", Written(communication.isl_capacity_mbps)},
                                                       {"ground_capacity_mbps", Written(communication.ground_capacity_mbps)},
                                                       {"isl_loss", Written(communication.isl_loss)},
                                                       {"ground_loss_at_mask", communication.ground_loss_at_mask}})},
                       {"resource", Json::Object({{"storage_mb", Written(resource.storage_mb)}})},
                       {"mission", Json::Object({{"analysis_s_per_mb", mission.analysis_s_per_mb},
                                                 {"transfer_timeout_s", mission.transfer_timeout_s}})},
                       {"observation", Json::Object({{"capture_interval_s", observation.capture_interval_s},
                                                     {"scene_mb", Written(observation.scene_mb)},
                                                     {"min_sun_elevation_deg", observation.min_sun_elevation_deg}})}});
}

}  // namespace

// Python keeps the document (configuration.py). This tells what the calculations read in it,
// for the test that holds the two together.
AERODT_PYTHON_BINDING(configuration) {
  module.def("read", [](const Json& document, double epoch_unix_s) {
    const auto configuration = simulation::Configuration::FromRecord(document, epoch_unix_s);
    const auto& scenario = configuration.scenario;
    Json stations = Json::Array();
    for (const auto& station : configuration.stations)
      stations.Append(Json::Object({{"id", station.id},
                                    {"name", station.name},
                                    {"latitude_deg", station.latitude_deg},
                                    {"longitude_deg", station.longitude_deg},
                                    {"min_elevation_deg", station.min_elevation_deg}}));
    Json targets = Json::Array();
    for (const auto& target : configuration.targets)
      targets.Append(Json::Object({{"id", target.id}, {"name", target.name}, {"latitude_deg", target.latitude_deg},
                                   {"longitude_deg", target.longitude_deg}, {"radius_km", target.radius_km}}));
    Json::Record models;
    for (const auto& [seat, model] : configuration.models) models.Set(seat, model);
    Json::Record bindings;
    for (const auto& [satellite, target] : configuration.bindings)
      bindings.Set(satellite, Json::Object({{"kind", sdc::WordOf(target.kind)}, {"host", target.host}, {"port", target.port}}));
    Json requirements = Json::Array();
    for (const auto& requirement : configuration.requirements) {
      const bool at_least = requirement.compare == simulation::Requirement::Comparison::kAtLeast;
      requirements.Append(Json::Object({{"id", requirement.id}, {"kpi", requirement.kpi}, {"compare", at_least ? ">=" : "<="},
                                        {"threshold", requirement.threshold}, {"document", requirement.document}}));
    }
    return Json::Object({{"scenario", Json::Object({{"id", scenario.id},
                                                    {"epoch_unix_s", scenario.epoch_unix_s},
                                                    {"duration_s", scenario.duration_s},
                                                    {"step_s", scenario.step_s},
                                                    {"seed", scenario.seed}})},
                         {"constellation", ConstellationOf(configuration.constellation)},
                         {"stations", stations},
                         {"targets", targets},
                         {"models", Json(models)},
                         {"parameters", ParametersOf(configuration.parameters)},
                         {"bindings", Json(bindings)},
                         {"requirements", requirements}});
  }, py::arg("document"), py::arg("epoch_unix_s"));
}
