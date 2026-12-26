#pragma once

// A low pass along a street that is the same every time, for the camera of the drone. It flies its five waypoints and lands;
// the first touch of the sticks hands it to the pilot for good.

#include <cstddef>
#include <memory>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/solutions/aam/flight_simulation/drone_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

class UrbanObservationFlight final : public DroneFlight {
 public:
  // The limits of the field hold and the wind stays as it was set, whatever the options say.
  UrbanObservationFlight(std::shared_ptr<engine::contracts::VelocityRuntime> runtime, FlightSite site, FlightProfile profile,
                         FlightScenario scenario, FlightOptions options = {});

  void SetInput(const foundation::records::Json& axes) override;
  void WriteSnapshot(const State& state, foundation::records::RecordWriter& record) const override;

  // Waypoints reached so far.
  [[nodiscard]] std::size_t Leg() const { return leg_; }
  [[nodiscard]] bool Manual() const { return manual_; }

 protected:
  [[nodiscard]] Command PilotVelocity(const State& state) override;

 private:
  std::size_t leg_{};
  bool manual_{};
};

}  // namespace aerodt::solutions::aam::flight_simulation
