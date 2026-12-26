#pragma once

// Which compiled flight model flies an aircraft: the one of its aircraft model, loaded and checked when it is needed first.
//
// Only code is shared. Every flight has its own state, whoever flies it.
//
//   auto models = std::make_shared<const models::FlightModelCatalog>(root / "models/packages/vehicles/air");
//   const auto dynamics = engine::dynamics::AamDynamics::FromCatalog(Json::Parse(...));  // engine/dynamics/catalog.json
//   auto libraries = std::make_shared<VehiclePilotLibraries>(root, models, dynamics);

#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>

#include "aerodt/communication/python/native_pilot.hpp"
#include "aerodt/engine/dynamics/civil.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"

namespace aerodt::solutions::aam::mission {

using communication::python::FlightLibrary;
using communication::python::PilotLibrary;

// Where the pilots get their flight models.
class FlightLibraries {
 public:
  FlightLibraries() = default;
  FlightLibraries(const FlightLibraries&) = delete;
  FlightLibraries& operator=(const FlightLibraries&) = delete;
  virtual ~FlightLibraries() = default;

  // Whether the aircraft model decides which library flies. A route has to name its model then.
  [[nodiscard]] virtual bool ByModel() const = 0;
  // The library that flies this aircraft model. std::invalid_argument for a model nobody knows and for a file that holds
  // another aircraft, std::runtime_error for a library that cannot be used.
  [[nodiscard]] virtual std::shared_ptr<const FlightLibrary> For(const std::optional<std::string>& model) = 0;
};

// One library for whatever route: tools, tests and routes from before the aircraft had models of their own.
class OneFlightLibrary final : public FlightLibraries {
 public:
  explicit OneFlightLibrary(std::shared_ptr<const FlightLibrary> library) : library_(std::move(library)) {}

  [[nodiscard]] bool ByModel() const override { return false; }
  [[nodiscard]] std::shared_ptr<const FlightLibrary> For(const std::optional<std::string>&) override { return library_; }

 private:
  std::shared_ptr<const FlightLibrary> library_;
};

// The installed flight models, one for each aircraft model. Any number of threads may ask.
class VehiclePilotLibraries final : public FlightLibraries {
 public:
  // `root` is the folder the built models are found below, see ArtifactPath.
  VehiclePilotLibraries(std::filesystem::path root, std::shared_ptr<const models::FlightModelCatalog> models,
                        const engine::dynamics::AamDynamics& dynamics)
      : root_(std::move(root)), models_(std::move(models)), dynamics_(dynamics) {}

  [[nodiscard]] bool ByModel() const override { return true; }
  [[nodiscard]] std::shared_ptr<const FlightLibrary> For(const std::optional<std::string>& model) override { return Load(model); }

  // As `For`: the first time it loads the file and flies it for one tick, to see whether it is this aircraft. A model that
  // failed is tried again when somebody asks again.
  [[nodiscard]] std::shared_ptr<const PilotLibrary> Load(const std::optional<std::string>& model);
  [[nodiscard]] const std::filesystem::path& Root() const { return root_; }

 private:
  std::filesystem::path root_;
  std::shared_ptr<const models::FlightModelCatalog> models_;
  engine::dynamics::AamDynamics dynamics_;
  std::mutex mutex_;
  std::unordered_map<std::string, std::shared_ptr<const PilotLibrary>> libraries_;  // the checked ones, by model
};

}  // namespace aerodt::solutions::aam::mission
