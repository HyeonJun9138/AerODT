// How long a robot says it will still need until it has driven off, against how long it then takes.

#include "aerodt/engine/simulation/skid_transport.hpp"

#include <cmath>
#include <exception>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <vector>

namespace {

using namespace aerodt::engine::simulation;

constexpr double kStepS = 0.25;

void Expect(bool holds, const char* label) {
  if (!holds) throw std::runtime_error(label);
}

[[nodiscard]] SkidTransfer TakesAlong(const std::vector<GroundPoint>& line, bool inbound, double heading_deg) {
  static const aerodt::models::DeckGround kGround;
  static const aerodt::models::TaxiwayGraph kTaxiways;
  return SkidTransfer(SkidAssignment{"K01", line, inbound, heading_deg, false}, CarrierDeck{kGround, kTaxiways}, std::nullopt);
}

// Steps the robot to its bay and compares what it says at every step.
[[nodiscard]] double DrivesOff(SkidTransfer& job) {
  const double said_s = job.LeavesInS();
  double gone_s = 0.0;
  while (job.phase != CarrierPhase::kParked) {
    Expect(std::abs(job.LeavesInS() - (said_s - gone_s)) <= kStepS, "it knows at every moment how long it still needs");
    job.Advance(kStepS);
    gone_s += kStepS;
    Expect(gone_s < 600.0, "it reaches its bay");
  }
  Expect(job.LeavesInS() == 0.0, "nothing is left when it stands in its bay");
  Expect(std::abs(gone_s - said_s) <= kStepS, "it took as long as it said");
  return said_s;
}

void TestItKnowsWhenItWillBeGone(bool inbound) {
  const std::vector<GroundPoint> line{{0.0, 0.0}, {65.0, 0.0}, {65.0, 30.0}};
  SkidTransfer job = TakesAlong(inbound ? std::vector<GroundPoint>{line.rbegin(), line.rend()} : line, inbound, 0.0);
  const double before_s = job.LeavesInS();
  job.phase = CarrierPhase::kLoaded;
  Expect(job.LeavesInS() == before_s, "while it drives there, the same as before");
  job.Unload(inbound ? 180.0 : 90.0);
  Expect(std::abs(DrivesOff(job) - before_s) < 1.0, "what it said before the aircraft stood there");
  Expect(before_s > kCarrierLiftS + kCarrierGripS, "it has a way to go");
}

}  // namespace

int main() try {
  TestItKnowsWhenItWillBeGone(false);
  TestItKnowsWhenItWillBeGone(true);
  std::cout << "AERODT_CARRIER_LEAVES=PASS\n";
  return 0;
} catch (const std::exception& error) {
  std::cerr << "AERODT_CARRIER_LEAVES=FAIL: " << error.what() << '\n';
  return 1;
}
