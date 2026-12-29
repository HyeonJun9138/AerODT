#pragma once

// What a pilot does on the deck of a vertiport before the liftoff and after the landing: people board, a carrier robot takes an
// aircraft on skids, the pilot taxis along the taxiway and stops on the pad or in the gate, people get off, the battery is
// charged. The flight itself and its record stay with the flight class (gate_flight.hpp).
//
// The flight calls Before() and After() around each of its steps and passes the pilot's buttons on. What a pilot may not do now
// is a std::invalid_argument with the text to show.

#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/runtime/vdt_deck.hpp"
#include "aerodt/engine/simulation/skid_transport.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/models/models_uam_energy.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/solutions/aam/flight_simulation/gate_stand.hpp"
#include "aerodt/solutions/aam/flight_simulation/piloted_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

enum class GroundStage {
  kGate,
  kCarrier,  // the robot comes, grips, lifts, lowers or leaves
  kBoarding,
  kBoarded,
  kTaxiOut,
  kDeparture,  // on the pad
  kAir,
  kSettling,  // landed, the rotors run down
  kArrival,   // on a pad
  kAway,      // landed somewhere else
  kTaxiIn,
  kUnload,
  kAlighting,
  kService,
  kRequested,  // the charger of a plant that charges by itself
  kCharging,
  kCharged,
};
[[nodiscard]] std::string_view NameOf(GroundStage stage);  // "taxi_out"

// The site of a flight as the procedure needs it: where it counts its metres from, and its drawn decks.
struct GateSite {
  LonLat origin;
  std::vector<std::shared_ptr<const DrawnDeck>> decks;

  [[nodiscard]] static GateSite FromRecord(const foundation::records::Json& site);
};

struct GateService {
  // The gate a shared flight was handed, both or neither. Without them it begins at the best gate of the origin.
  std::optional<std::string> vertiport;
  std::optional<std::string> gate;
  int passengers{};
  int seats{};     // of the aircraft; one whose cabin is not modelled has none
  bool on_skids{};  // it is carried over the deck
  models::AircraftDoor door;
  std::shared_ptr<const models::EnergyProfile> battery;
};

// How the battery of an aircraft is charged on the deck.
enum class DeckCharging {
  kNone,
  kByDeck,
  kByPlant,  // the plant's own model does it; the pilot only asks
};

// What the procedure asks of the flight it belongs to. These are asked all the time: nothing is kept.
class GroundHandled {
 public:
  using State = engine::contracts::VelocityState;

  virtual ~GroundHandled() = default;
  [[nodiscard]] virtual State Look() = 0;
  [[nodiscard]] virtual double GroundTimeS() = 0;
  [[nodiscard]] virtual const PilotInput& Sticks() const = 0;
  virtual void ReleaseSticks() = 0;
  [[nodiscard]] virtual bool WaitsOnGround() const = 0;  // in the phase before a take-off, and not paused
  [[nodiscard]] virtual double ChargePct() const = 0;
  [[nodiscard]] virtual DeckCharging Charging() const = 0;
  virtual void ChargeTo(double share) = 0;  // 0 to 1
  virtual void StandOn(std::shared_ptr<engine::runtime::DeckFrame> deck) = 0;
  virtual void LeaveDeck() = 0;
  virtual void Note(std::string_view event, const std::function<void(foundation::records::RecordWriter&)>& fill) = 0;
};

class GroundProcedure {
 public:
  using State = GroundHandled::State;
  using SkidTransfer = engine::simulation::SkidTransfer;

  struct Walks {
    std::optional<models::BoardingSchedule> boarding;
    std::optional<models::BoardingSchedule> alighting;
  };

  // The aircraft stands at its gate from now on. `flight` outlives the procedure.
  GroundProcedure(GroundHandled& flight, const GateSite& site, GateService service);

  // The pilot's button "take-off". `take_off` is what the flight does then; when it refuses, the pilot goes on taxiing.
  void TakeOff(const std::function<void()>& take_off);
  // The buttons of the deck: "board", "call_carrier", "taxi_out", "dock", "charge", ...
  void Act(std::string_view request);

  // Before the aircraft flies on for this long. The command is turned into the axes of its solver.
  [[nodiscard]] engine::contracts::VelocityCommand Before(const engine::contracts::VelocityCommand& command, double elapsed_s);
  // After it did. True when the procedure went on by itself: what the screen shows has to be asked anew then.
  [[nodiscard]] bool After(const State& state, double elapsed_s);

  // The record `ground_service` of the screen.
  [[nodiscard]] foundation::records::Json Shown(const State& state) const;
  // The walk that belongs into the record of the last step: once, when it was made anew for a stop off the middle of the stand.
  [[nodiscard]] const std::optional<foundation::records::Json>& WalkToSend() const { return walk_to_send_; }

  [[nodiscard]] GroundStage Stage() const { return stage_; }
  [[nodiscard]] const std::vector<std::shared_ptr<GateStand>>& Stands() const { return stands_; }  // one for each deck
  [[nodiscard]] const std::shared_ptr<GateStand>& Stand() const { return stand_; }                // where it is now
  [[nodiscard]] const std::shared_ptr<engine::runtime::DeckFrame>& Frame() const { return frame_; }
  [[nodiscard]] bool OnSkids() const { return service_.on_skids; }
  [[nodiscard]] const std::shared_ptr<SkidTransfer>& Carrier() const { return carrier_; }  // none for an aircraft on wheels
  // The places the robots wait at, by the vertiport.
  [[nodiscard]] const std::map<std::string, engine::simulation::CarrierHomes>& Bays() const { return bays_; }
  // {vertiport: {boarding, alighting}} for the passengers of this flight, empty without any.
  [[nodiscard]] foundation::records::Json WalksRecord() const;

 private:
  void Enter(GroundStage stage, double duration_s = 0.0);
  [[nodiscard]] Walks WalksAt(const GateStand& stand, const engine::runtime::DeckStand* stopped = nullptr) const;
  [[nodiscard]] const models::BoardingSchedule& Walk(GroundStage stage) const;
  // The robot that has the shortest way to the aircraft. Throws CarrierRouteUnavailable when none can come.
  [[nodiscard]] std::shared_ptr<SkidTransfer> Transfer(const std::vector<LonLat>& way, bool inbound, double heading_deg) const;
  void ParkCarrier();
  [[nodiscard]] std::vector<LonLat> WayOver(const State& state, bool inbound);
  void Drive(const State& state, bool inbound);
  void Dock();
  void FindPad(const State& state);  // after a landing
  // Where the pilot goes after a taxi or a robot: the pad, or the gate with or without people to get off.
  [[nodiscard]] GroundStage AfterTransport(bool inbound) const;
  [[nodiscard]] engine::runtime::DeckGuidance DriveGuidance(const State& state) const;
  [[nodiscard]] bool Plugged() const;

  GroundHandled& flight_;
  std::vector<std::shared_ptr<GateStand>> stands_;
  std::shared_ptr<GateStand> stand_;
  GateService service_;
  std::map<std::string, Walks> walks_;  // by the vertiport, of a flight with passengers
  std::shared_ptr<engine::runtime::DeckFrame> frame_;
  std::map<std::string, engine::simulation::CarrierHomes> bays_;
  std::shared_ptr<SkidTransfer> carrier_;
  std::optional<std::string> pad_id_;
  int aboard_{};

  GroundStage stage_{GroundStage::kGate};
  double stage_start_s_{};
  double stage_duration_s_{};
  // A manual stop moves the door: the walks of the gate are made anew, and each is sent when it begins.
  bool walks_moved_{};
  bool send_walk_{};
  std::optional<foundation::records::Json> walk_to_send_;
};

}  // namespace aerodt::solutions::aam::flight_simulation
