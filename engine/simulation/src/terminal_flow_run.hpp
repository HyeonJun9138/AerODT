#pragma once

// One run of the terminal: everybody who comes through it, one event after the other.
//
// A passenger is a coroutine (Errand). It says what the passenger does, step by step, and gives way at two commands: Pause
// (time passes) and Served (join the queue of a facility and be served). Everything else happens at once, so the order in which
// the random numbers are drawn can be read off the text of Depart, Stay, PassScreening and Arrive -- it decides what the run
// gives.

#include <algorithm>
#include <array>
#include <coroutine>
#include <cstdint>
#include <deque>
#include <exception>
#include <functional>
#include <memory>
#include <optional>
#include <queue>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/terminal_flow.hpp"
#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "aerodt/models/terminal_design.hpp"

namespace aerodt::engine::simulation::terminal_flow {

using foundation::random::MersenneTwister;
using models::Facility;
using models::FacilityKind;
using models::FloorPoint;
using models::Spread;
using models::TerminalArea;
using models::TerminalDesign;

// What a passenger does, and a part of it: awaiting an errand does it on the way of the one that awaits it.
class [[nodiscard]] Errand {
 public:
  struct promise_type;
  using Handle = std::coroutine_handle<promise_type>;

  struct promise_type {
    std::coroutine_handle<> next = std::noop_coroutine();  // who goes on when this is done
    std::exception_ptr error;

    struct GoOn {
      [[nodiscard]] bool await_ready() const noexcept { return false; }
      [[nodiscard]] std::coroutine_handle<> await_suspend(Handle done) const noexcept { return done.promise().next; }
      void await_resume() const noexcept {}
    };
    [[nodiscard]] Errand get_return_object() { return Errand(Handle::from_promise(*this)); }
    [[nodiscard]] std::suspend_always initial_suspend() const noexcept { return {}; }
    [[nodiscard]] GoOn final_suspend() const noexcept { return {}; }
    void return_void() const noexcept {}
    void unhandled_exception() noexcept { error = std::current_exception(); }
  };

  Errand() = default;
  explicit Errand(Handle handle) : handle_(handle) {}
  Errand(Errand&& other) noexcept : handle_(std::exchange(other.handle_, {})) {}
  Errand& operator=(Errand&& other) noexcept {
    std::swap(handle_, other.handle_);
    return *this;
  }
  Errand(const Errand&) = delete;
  Errand& operator=(const Errand&) = delete;
  ~Errand() {
    if (handle_) handle_.destroy();
  }

  [[nodiscard]] std::coroutine_handle<> Start() const { return handle_; }
  void RethrowError() const {
    if (handle_ && handle_.promise().error) std::rethrow_exception(handle_.promise().error);
  }

  [[nodiscard]] bool await_ready() const noexcept { return false; }
  [[nodiscard]] std::coroutine_handle<> await_suspend(std::coroutine_handle<> caller) const noexcept {
    handle_.promise().next = caller;
    return handle_;
  }
  void await_resume() const { RethrowError(); }

 private:
  Handle handle_;
};

// A flight of the schedule with passengers to come or to go.
struct PlannedFlight {
  std::string key;
  std::string aircraft;
  std::string stand;
  foundation::records::Number ready_s;
  double board_s{};  // boarding begins
  double call_s{};   // the gate calls
  bool arrives{};    // with passengers
  double at_stand_s{};
};

struct Passenger {
  std::string id;
  std::size_t flight{};
  bool departs{};
  double pace{};
  std::uint32_t look{};
  std::optional<FloorPoint> at;  // once on the floor
  bool screened{};
  bool unseated{};
  bool missed{};
  std::vector<double> waits_s;
  std::vector<TerminalFlowReport::TrackStep> track;
  Errand errand;
  std::coroutine_handle<> next;  // where the passenger goes on
};

// One placed facility that serves people: its queue and its servers.
struct Station {
  struct Waiting {
    Passenger* passenger;
    double service_s;
    double joined_s;
  };

  explicit Station(const Facility& facility)
      : item(&facility), servers(facility.servers.value_or(1)), point(facility.ServicePoint()) {}

  // How long one takes here. Only a terminal nobody validated can have a facility without it.
  [[nodiscard]] const Spread& ServiceTime() const;
  // The way someone waiting at or being served by a facility looks: at it.
  [[nodiscard]] double Facing() const;
  // Where the next one to join would stand.
  [[nodiscard]] FloorPoint EndOfQueue() const { return item->QueueSlot(queue.size()); }

  const Facility* item;
  int servers;
  FloorPoint point;
  int busy{};
  std::deque<Waiting> queue;
  int served{};
  std::vector<double> waits_s;
  double busy_s{};
  std::size_t max_queue{};
};

struct Seat {
  FloorPoint at{};
  double heading_deg{};
  bool taken{};
};

class TerminalRun {
 public:
  struct AreaEvent {
    double time_s;
    TerminalArea area;
    int present;  // how many more
    int waiting;
  };
  struct AreaWait {
    double time_s;
    double wait_s;
  };

  // `record` keeps everybody's track. The terminal, the flights and the floor have to outlive the run.
  TerminalRun(const TerminalDesign& terminal, const std::vector<PlannedFlight>& flights, const TerminalOperations& operations,
              std::int64_t seed, TerminalFloor& floor, bool record);
  TerminalRun(const TerminalRun&) = delete;
  TerminalRun& operator=(const TerminalRun&) = delete;

  void Run();

  // What the report reads.
  std::deque<Passenger> passengers;
  std::vector<std::unique_ptr<Station>> stations;  // in the order they were drawn
  std::vector<AreaEvent> events;
  std::array<std::vector<AreaWait>, models::kTerminalAreas> waits;  // by TerminalArea
  std::vector<std::optional<double>> flight_late_s;                 // by flight; nothing when nobody boarded it
  int missed{};
  int fnb_visits{};
  int shop_buyers{};

 private:
  // The two commands of an errand.
  struct PauseCommand {
    TerminalRun& run;
    Passenger& person;
    double seconds;
    [[nodiscard]] bool await_ready() const noexcept { return false; }
    void await_suspend(std::coroutine_handle<> here) const;
    void await_resume() const noexcept {}
  };
  struct ServedCommand {
    TerminalRun& run;
    Passenger& person;
    Station& station;
    double service_s;
    [[nodiscard]] bool await_ready() const noexcept { return false; }
    void await_suspend(std::coroutine_handle<> here) const;
    void await_resume() const noexcept {}
  };
  [[nodiscard]] PauseCommand Pause(Passenger& person, double seconds) { return {*this, person, seconds}; }
  [[nodiscard]] ServedCommand Served(Passenger& person, Station& station, double service_s) {
    return {*this, person, station, service_s};
  }

  // The errands.
  [[nodiscard]] Errand Depart(Passenger& person, const PlannedFlight& flight);
  [[nodiscard]] Errand Arrive(Passenger& person, const PlannedFlight& flight);
  [[nodiscard]] Errand PassScreening(Passenger& person);
  [[nodiscard]] Errand UseAmenities(Passenger& person, double call_s);
  [[nodiscard]] Errand Stay(Passenger& person, FacilityKind kind, double share, Spread minutes, double call_s);
  [[nodiscard]] Errand EatAndDrink(Passenger& person, Station& counter, double planned_s);
  [[nodiscard]] Errand Shop(Passenger& person, Station& shop, double planned_s);

  void CreatePassengers(const PlannedFlight& flight, std::size_t index, const TerminalOperations& operations);
  Passenger& AddPassenger(std::size_t flight, bool departs);

  // An event: a passenger goes on, or a facility is done with one.
  struct Event {
    double time_s;
    std::uint64_t number;  // events at the same time come in the order they were asked for
    Passenger* passenger;
    Station* station;  // done with that passenger; else nothing
    double service_s;
    double wait_s;

    [[nodiscard]] bool operator>(const Event& other) const {
      return time_s != other.time_s ? time_s > other.time_s : number > other.number;
    }
  };
  void Schedule(double time_s, Passenger& passenger, Station* station = nullptr, double service_s = 0.0, double wait_s = 0.0);
  void Resume(Passenger& passenger);
  void Join(Passenger& passenger, Station& station, double service_s);
  void ServeNext(Station& station);
  void Finish(const Event& done);

  void Mark(Passenger& person, WalkerState state, const FloorPoint& at, double time_s,
            std::optional<double> heading_deg = std::nullopt);
  void Mark(Passenger& person, WalkerState state, const FloorPoint& at) { Mark(person, state, at, now_); }
  void Count(TerminalArea area, int present, int waiting = 0) { events.push_back({now_, area, present, waiting}); }
  // Sends a person to the target and answers how long the walk takes. With an anchor the way leads there, and the last piece is
  // straight.
  double Walk(Passenger& person, const FloorPoint& target, const std::optional<FloorPoint>& anchor = std::nullopt);
  double WalkToQueue(Passenger& person, const Station& station) { return Walk(person, station.EndOfQueue(), station.point); }
  // The shortest queue of a kind, of two as short the nearer one.
  [[nodiscard]] Station* Choose(FacilityKind kind, const Passenger& person) const;
  [[nodiscard]] Station* GateFor(const PlannedFlight& flight, const Passenger& person) const;
  [[nodiscard]] Seat* TakeSeat(const Passenger& person, std::vector<Seat>& seats);
  [[nodiscard]] FloorPoint SpotNear(const FloorPoint& point, double radius_m);
  // What is still needed after the optional stops: the walks and queues of screening and the gate.
  [[nodiscard]] double NeededAfter(const Passenger& person) const;
  [[nodiscard]] double Draw(const Spread& spread, double low = 0.0);

  [[nodiscard]] const std::vector<Station*>& Of(FacilityKind kind) const { return by_kind_[static_cast<std::size_t>(kind)]; }

  const TerminalDesign& terminal_;
  const std::vector<PlannedFlight>& flights_;
  TerminalFloor& floor_;
  MersenneTwister random_;
  bool record_;
  double now_{};
  std::uint64_t scheduled_{};
  std::priority_queue<Event, std::vector<Event>, std::greater<>> agenda_;
  std::array<std::vector<Station*>, models::kFacilityKinds> by_kind_;
  std::vector<FloorPoint> entrances_;
  std::vector<FloorPoint> exits_;
  std::vector<Seat> tables_;
  std::vector<Seat> lounge_;
};

}  // namespace aerodt::engine::simulation::terminal_flow
