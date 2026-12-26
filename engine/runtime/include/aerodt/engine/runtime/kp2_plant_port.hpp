#pragma once

// The seat of the JSBSim plant. JSBSim is not part of this program: it exists as a Python package, and the operator may have
// a build of his own. The runtime knows a plant only as numbers under names and reads and writes those that belong together
// in one call. bindings/runtime_vdt_kp2.cpp puts the Python object in here.

#include <memory>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/vdt_original_drive.hpp"

namespace aerodt::engine::runtime {

class Kp2PlantPort : public simulation::PropertySource {
 public:
  // Numbers that are always read or written together, in the order of their names.
  class Group {
   public:
    virtual ~Group() = default;
    virtual void Read(std::span<double> values) const = 0;
    virtual void Write(std::span<const double> values) = 0;
  };

  [[nodiscard]] virtual std::unique_ptr<Group> GroupOf(const std::vector<std::string>& names) = 0;
  virtual void Write(const std::string& name, double value) = 0;
  // Applies the initial conditions (`ic/...`), or takes one step. False when the plant gives up.
  [[nodiscard]] virtual bool RunInitial() = 0;
  [[nodiscard]] virtual bool Run() = 0;
  // Every property as the plant describes it: "aero/alpha-deg (R)".
  [[nodiscard]] virtual std::vector<std::string> Catalog() const = 0;
  // Holds what every call would otherwise take and give back by itself, such as the lock of the Python interpreter. The
  // runtime holds it during a whole call.
  [[nodiscard]] virtual std::shared_ptr<void> Hold() const { return nullptr; }
};

}  // namespace aerodt::engine::runtime
