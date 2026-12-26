#pragma once

// What happens round an aircraft flown by hand while it stands on its stand: its door, the passengers on their way to the
// building, the cable of the charger and the pilot out on the deck.
//
// Everything follows from the time and the contact in the samples of the aircraft: nothing here has a clock of its own and
// nothing moves the aircraft. While people or a cable are outside the stick is dead (Locked). A flight of its own has no PSU
// that could clear it, and no clearance is made up for it here.

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/solutions/aam/mission/cockpit_motion.hpp"
#include "aerodt/solutions/aam/mission/manual_surfaces.hpp"
#include "aerodt/solutions/aam/mission/stand_drawings.hpp"

namespace aerodt::solutions::aam::mission {

// How far the aircraft may drift from the place a procedure began on before that procedure is describing somewhere the
// aircraft is not. One starts at most four metres from the middle of the stand, and nothing should move at all while it runs,
// so this is a departure rather than pose jitter.
inline constexpr double kStrayM = 8.0;
// How long the reason a procedure ended stays on the cockpit's readout.
inline constexpr double kNoticeS = 12.0;

// Metres between two places of a deck, laid out flat at the latitude of the second.
[[nodiscard]] double MetresBetween(const LonLat& a, const LonLat& b);
// The place so many metres ahead of another one and to the right of it, seen along a heading.
[[nodiscard]] Geodetic PlaceBeside(const Geodetic& place, double heading_deg, double forward_m, double right_m,
                                   double up_m = 0.0);

// ---- what the procedures are told ----

// What they read of the flight plan.
struct StandPlan {
  AssignedStand arrival;
  models::StoredField<std::int64_t> passengers{"passengers"};  // a null counts as missing

  [[nodiscard]] static StandPlan FromRecord(const foundation::records::Json& plan);
};

// What they see of the aircraft.
struct GroundSample {
  double time_s{};
  Geodetic position;
  double heading_deg{};
  bool airborne{};
  double speed_mps{};
  double rotor_radps{};
};

// What PSU says to an aircraft of a running day. Without an answer from it: everything empty.
struct StandAdvice {
  bool gate_reported{};  // PSU has the report that the aircraft stands on its stand
  // The vertiport, stand and landing pad it assigns now. Nothing while it has no destination for the flight.
  std::optional<std::string> destination;
  std::optional<std::string> gate;
  std::optional<std::string> fato;
  std::optional<std::string> flight_id;  // the flight it is about
  // Of the roster, for the page.
  std::shared_ptr<const foundation::records::Json> next_flight;
  std::optional<std::int64_t> remaining_flights;
  bool flight_completed{};
};

// The door of an aircraft model.
struct CabinDoor {
  models::AircraftDoor shape;  // for the walk of the passengers
  models::StoredField<double> forward_m{"forward_m"};
  models::StoredField<double> right_m{"right_m"};
  std::string text;  // the whole record as the page gets it, a JSON object

  // `cockpit.ground_door` of an asset record ...
  [[nodiscard]] static CabinDoor FromRecord(const foundation::records::Json& ground_door);
  // ... or, of a model that has none, a door nobody has measured. Nobody is drawn walking to it when the model has a cockpit
  // but no door.
  [[nodiscard]] static CabinDoor OfAsset(const foundation::records::Json& asset);
};

// ---- a procedure ----

// What a pilot can ask for.
enum class GroundAction { kOpenDoor, kDisembark, kCharge, kLeaveAircraft, kReturnToSeat, kCloseDoor, kRelease };
// "open_door", "disembark", "charge", "crew_out", "crew_in", "close_door", "release"; "reopen" is an older cockpit's
// "open_door". Nothing for a name that is none of them.
[[nodiscard]] std::optional<GroundAction> GroundActionOf(std::string_view name);

struct GroundReply {
  bool accepted{};
  std::string message;  // for the pilot
};

// The passengers' way from the aircraft to the building.
struct AlightingWalk {
  models::BoardingSchedule schedule;
  std::string text;  // its record with the heights above the sea in it, a JSON object

  AlightingWalk(models::BoardingSchedule made, double deck_altitude_m);
};

// Everything a procedure on the stand has decided so far. Times ending in _s without another word are those of the samples.
struct GroundOperation {
  struct Charger {
    std::string id;
    Geodetic socket;
    Geodetic port;  // where the cable goes into the aircraft
  };

  double start_s{};
  Geodetic position;  // of the aircraft: everything is laid out for it
  double heading_deg{};
  std::string vertiport;
  std::string gate;
  // The door moves from one share to the other (0 shut, 1 open) in two seconds.
  double door_from{0.0};
  double door_target{1.0};
  double door_motion_s{};
  std::shared_ptr<const AlightingWalk> walk;  // nothing without passengers
  int door_side{1};                           // 1: the aircraft's right
  Geodetic door;                              // where people step onto the deck
  std::optional<Charger> charger;             // nothing on a stand without one
  double crew_walk_s{};                       // how long the cable is carried from the charger to the aircraft
  std::optional<double> alighting_start_s;
  std::optional<double> alighting_end_s;
  std::optional<double> charge_requested_s;
  double crew_start_s{};  // both after start_s
  double charge_at_s{};
  // The pilot stands on the deck. It lies here so that an aircraft that strays and loses its procedure cannot leave a pilot
  // marked as outside an aircraft that has gone.
  std::optional<double> crew_out_s;
  std::optional<double> release_s;  // door and cable given back in one go, as older cockpits ask for it

  // How far the door is open, whatever charging and release are doing.
  [[nodiscard]] double DoorShare(double time_s) const;
  void MoveDoor(bool open, double time_s);
  [[nodiscard]] double AlightingDuration() const { return walk ? walk->schedule.duration_s : 0.0; }
  [[nodiscard]] int DisconnectDuration() const { return charge_requested_s ? 3 : 0; }
  // A JSON object.
  [[nodiscard]] std::string Text() const;
};

// ---- what the page and the panel see ----

enum class DoorState { kOpening, kOpen, kClosing, kClosed };
[[nodiscard]] std::string_view NameOf(DoorState state);  // "opening"

enum class GroundPhase {
  kIdle,
  kDoorOpening,
  kDoorOpen,
  kDoorClosing,
  kDoorClosed,
  kAlighting,
  kAwaitingCharge,
  kConnecting,
  kCharging,
  kComplete,  // everybody is out and the stand has no charger
  kDisconnecting,
  kReleased,
};
[[nodiscard]] std::string_view NameOf(GroundPhase phase);  // "awaiting_charge"

struct GroundState {
  // Of a procedure, as it was when the state was taken.
  struct Progress {
    GroundOperation operation;
    double elapsed_s{};
    std::string label;  // the phase in words
    bool crew_outside{};
    bool crew_can_leave{};
    DoorState door_state{DoorState::kClosed};
    double door_open{};  // 0 to 1
    bool passage_occupied{};  // somebody is on the stair: the door cannot be shut
    bool alighting_done{};
    std::int64_t passengers_remaining{};
    std::shared_ptr<const CabinDoor> door;
  };

  GroundPhase phase{GroundPhase::kIdle};
  bool locked{};     // the stick is dead
  bool available{};  // while idle: whether a procedure can begin, or why not
  std::string reason;
  std::optional<Progress> progress;  // nothing while idle
  std::shared_ptr<const foundation::records::Json> next_flight;
  std::optional<std::int64_t> remaining_flights;
  bool flight_completed{};

  // Everybody is out and the door is shut: the aircraft can go on to its next flight.
  [[nodiscard]] bool TurnaroundComplete() const {
    return progress && progress->alighting_done && progress->door_state == DoorState::kClosed;
  }
  // `ground_handling` of a message to the page, a JSON object.
  [[nodiscard]] std::string Text() const;
};

class ManualGround {
 public:
  // `origin` is the start point of the flight, which the decks are measured from; without one nothing is known to stand on a
  // deck.
  ManualGround(StandPlan plan, std::shared_ptr<const StandDrawings> drawings, std::vector<ContactDeck> decks,
               std::optional<Geodetic> origin, std::shared_ptr<const CabinDoor> door);

  // `sample` is null before the first one, here and below.
  //
  // A repeated `request_id` gets its answer again and does nothing. Throws std::invalid_argument for one that is not 1 to 80
  // characters long. An unknown action is refused.
  GroundReply Request(std::optional<GroundAction> action, const std::string& request_id, const GroundSample* sample,
                      const PilotInput& pilot);
  // Where the procedure stands at the time of this sample. To be asked at every sample: it ends a procedure whose aircraft has
  // gone and notices when one is finished.
  GroundState Snapshot(const GroundSample* sample, const PilotInput& pilot);
  // Whether a procedure can begin, and what the pilot is told.
  [[nodiscard]] GroundReply Eligibility(const GroundSample* sample, const PilotInput& pilot) const;

  // Takes over what PSU says: the stand for the ground procedures, never the place of the aircraft. A procedure that has begun
  // keeps its own stand.
  void SyncPsu(const StandAdvice& advice);
  // Resets the procedure for the next flight of the roster.
  void NextPlan(StandPlan plan);

  [[nodiscard]] bool Locked() const { return operation_ && !released_; }
  [[nodiscard]] bool CrewOutside() const { return operation_ && operation_->crew_out_s; }
  // Null while there is none. It goes on changing with the requests.
  [[nodiscard]] const std::shared_ptr<GroundOperation>& Operation() const { return operation_; }
  [[nodiscard]] const StandPlan& Plan() const { return plan_; }
  // Whether the stand in it is one PSU has assigned since the plan was made.
  [[nodiscard]] bool Reassigned() const { return reassigned_; }
  // What PSU has of the arrival; nothing for a flight without PSU.
  [[nodiscard]] std::optional<bool> GateReported() const { return gate_reported_; }
  // Why the last procedure ended, or that the stand has changed.
  [[nodiscard]] std::optional<std::string> Notice() const;
  [[nodiscard]] const std::shared_ptr<const CabinDoor>& Door() const { return door_; }
  void SetDoor(std::shared_ptr<const CabinDoor> door) { door_ = std::move(door); }

 private:
  struct Message {
    std::optional<double> at_s;  // nothing until the next snapshot, which is where the clock is
    std::string text;
  };

  // Why the aircraft does not stand on its stand; nothing when it does.
  [[nodiscard]] std::optional<std::string> Misplaced(const GroundSample& sample) const;
  [[nodiscard]] bool Strayed(const GroundSample* sample) const;
  // Lets the time of the sample act on the procedure: ends one whose aircraft has gone, stamps a new notice, notices when one
  // is finished. The phase it is in now.
  GroundPhase Follow(const GroundSample* sample);
  [[nodiscard]] std::shared_ptr<GroundOperation> Begin(const GroundSample& sample) const;
  // Begins one, or says why not: `failed` and the reason.
  [[nodiscard]] std::optional<GroundReply> TryToBegin(const GroundSample* sample, const PilotInput& pilot,
                                                      std::string_view failed);

  [[nodiscard]] GroundReply Answer(std::optional<GroundAction> action, const GroundSample* sample, const PilotInput& pilot);
  [[nodiscard]] GroundReply OpenDoor(const GroundSample* sample, const PilotInput& pilot);
  [[nodiscard]] GroundReply Disembark(const GroundSample* sample, const PilotInput& pilot);
  [[nodiscard]] GroundReply Charge(const GroundSample* sample, const PilotInput& pilot);
  [[nodiscard]] GroundReply LeaveAircraft(const GroundSample* sample);
  [[nodiscard]] GroundReply ReturnToSeat();
  [[nodiscard]] GroundReply CloseDoor(const GroundSample* sample);
  [[nodiscard]] GroundReply Release(const GroundSample* sample);

  StandPlan plan_;
  bool reassigned_{};
  std::shared_ptr<const StandDrawings> drawings_;
  std::vector<ContactDeck> decks_;
  std::optional<Geodetic> origin_;
  std::shared_ptr<const CabinDoor> door_;

  std::shared_ptr<GroundOperation> operation_;
  bool released_{};  // the operation is finished; it stays for the page until the next one begins
  std::optional<Message> notice_;
  foundation::records::OrderedMap<std::string, GroundReply> answers_;  // the last 64

  std::optional<bool> gate_reported_;
  std::shared_ptr<const foundation::records::Json> next_flight_;
  std::optional<std::int64_t> remaining_flights_;
  bool flight_completed_{};
};

}  // namespace aerodt::solutions::aam::mission
