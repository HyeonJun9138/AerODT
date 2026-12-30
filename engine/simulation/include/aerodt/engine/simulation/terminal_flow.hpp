#pragma once

// Passengers through a vertiport terminal, against the aircraft schedule the deck works to.
//
// The capacity analysis (vertiport_capacity) schedules aircraft on the deck. This puts the people on those aircraft through the
// terminal floor drawn in terminal_design.hpp: departing passengers come in at the entrance some time before their flight
// boards, use a kiosk, buy a coffee, shop, go to the restroom, show their ID, go through security, wait in the lounge and are
// called to their stand's gate; arriving passengers come down from the deck at their gate and leave. Every service is a queue
// in front of a placed facility (a person joins the shortest one of its kind); food and drink, shops and restrooms are places
// people stay a while; seats are where they sit.
//
// What it gives back, after several runs with different draws (the study this grew from ran 500 for capacity): per facility the
// people served, waiting times and how busy it was; per part of the floor the people there, the waiting, the floor occupancy
// and the study's congestion index D = wA*A/Amax + wB*B/Bmax + wC*C/Cmax over time; per flight whether its passengers made it
// (and how late it would be if not); the money (food and drink, shops, staff); passenger satisfaction; and every passenger's
// path through one run for the replay.
//
// The aircraft schedule is not changed by the passengers -- a flight their lateness would delay is reported as such -- so the
// deck's capacity stays the one the capacity analysis computed. Walking follows the floor round what stands on it. Random draws
// only, no storage.

#include <array>
#include <cstddef>
#include <cstdint>
#include <map>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/models/terminal_design.hpp"

namespace aerodt::engine::simulation {

inline constexpr int kMaxTerminalRuns = 50;

// ------------------------------------------------------------------------------- the floor as something to walk on

inline constexpr double kTerminalGridM = 0.5;
// A floor under a large deck (the 여의도 storey is 182 x 128 m) is walked on a coarser grid: the distance fields the walkers
// follow are what the run spends its time on, and a metre is still finer than a person. A cell there is closed when any quarter
// of it lies on something, so nothing on the floor becomes a way through.
inline constexpr double kFineGridAreaM2 = 8000.0;
inline constexpr double kTerminalCoarseGridM = 1.0;

// The floor as a grid of walkable cells, with distance fields to every place people go.
class TerminalFloor {
 public:
  struct Cell {
    int column{};
    int row{};
  };

  explicit TerminalFloor(const models::TerminalDesign& terminal);

  [[nodiscard]] double GridM() const { return grid_m_; }
  [[nodiscard]] int Columns() const { return columns_; }
  [[nodiscard]] int Rows() const { return rows_; }
  // Row by row from the south-west: whether something stands there.
  [[nodiscard]] std::span<const std::uint8_t> Blocked() const { return blocked_; }
  // A point up to one cell outside the west or south wall still belongs to the first column or row.
  [[nodiscard]] int ColumnAt(double x) const { return static_cast<int>((x + width_m_ / 2) / grid_m_); }
  [[nodiscard]] int RowAt(double y) const { return static_cast<int>((y + depth_m_ / 2) / grid_m_); }
  // Whether somebody can stand there.
  [[nodiscard]] bool IsOpen(const models::FloorPoint& point) const;

  // The way from start to target round what stands on the floor: its turns, both ends included. A target nobody can get to is
  // walked to in a straight line.
  //
  // The distance field to a target is kept, by its place to the centimetre, for whoever goes there next.
  [[nodiscard]] std::vector<models::FloorPoint> Path(const models::FloorPoint& start, const models::FloorPoint& target);

 private:
  [[nodiscard]] std::size_t IndexOf(const Cell& cell) const {
    return static_cast<std::size_t>(cell.row) * static_cast<std::size_t>(columns_) + static_cast<std::size_t>(cell.column);
  }
  [[nodiscard]] bool Holds(const Cell& cell) const {
    return 0 <= cell.column && cell.column < columns_ && 0 <= cell.row && cell.row < rows_;
  }
  [[nodiscard]] models::FloorPoint CentreOf(const Cell& cell) const;
  // The cell of a point, or the nearest open one when it lies on something.
  [[nodiscard]] Cell CellOf(const models::FloorPoint& point) const;
  [[nodiscard]] const std::vector<double>& FieldTo(const models::FloorPoint& target);

  double width_m_{};
  double depth_m_{};
  double grid_m_{};
  int columns_{};
  int rows_{};
  std::vector<std::uint8_t> blocked_;
  std::map<std::pair<double, double>, std::vector<double>> fields_;
};

// ---------------------------------------------------------------------------------------------- what it is given

// One aircraft on the deck, as the capacity analysis schedules it.
struct TerminalFlight {
  std::string aircraft;
  std::string stand;
  std::optional<foundation::records::Number> ready_s;  // the turnaround is over
  std::optional<double> at_stand_s;
  bool lands{};  // comes in with passengers; else it stood there from the beginning

  [[nodiscard]] static TerminalFlight FromRecord(const foundation::records::Json& record);
};

struct TerminalOperations {
  double board_s{180.0};
  double deboard_s{120.0};
  double departure_hold_s{};
  int seats{};
  double load_factor{};

  [[nodiscard]] static TerminalOperations FromRecord(const foundation::records::Json& record);
};

struct TerminalRunPlan {
  int runs{10};
  std::int64_t seed{1};
  // The time that is reported. Without one: until the last flight is ready, an hour at least.
  std::optional<std::array<foundation::records::Number, 2>> window_s;
};

// ------------------------------------------------------------------------------------------------ what comes out

enum class WalkerState { kWalk, kQueue, kService, kSit, kStand, kInside, kGone };
inline constexpr std::array<const char*, 7> kWalkerStates{"walk", "queue", "service", "sit", "stand", "inside", "gone"};

// Counts keep their kind: three people are 3, two and a half on average 2.5.
struct MeanOfRuns {
  foundation::records::Number mean;
  double ci95{};
};

struct TerminalFlowReport {
  struct AreaSeries {  // one value for each bin
    std::vector<foundation::records::Number> occupants;
    std::vector<foundation::records::Number> queue;
    std::vector<double> wait_s;
    std::vector<double> occupancy;
    std::vector<double> congestion;
  };
  struct Area {
    models::TerminalArea area{};
    double area_m2{};
    foundation::records::Number mean_occupants;
    foundation::records::Number max_occupants;
    double mean_wait_s{};
    double max_wait_s{};
    double mean_occupancy{};
    double max_occupancy{};
    double very_congested_share{};
    std::optional<double> m2_per_person_at_peak;  // nothing when nobody was there
    AreaSeries series;
  };
  struct Facility {
    std::string id;
    models::FacilityKind kind{};
    int servers{};
    foundation::records::Number served;
    double mean_wait_s{};
    double p95_wait_s{};
    double max_wait_s{};
    std::size_t max_queue{};
    double utilization{};
  };
  struct Flight {
    std::string key;  // "aircraft@index"
    std::string aircraft;
    std::string stand;
    foundation::records::Number ready_s;
    double late_s{};  // how late its passengers would make it
  };
  struct Summary {
    MeanOfRuns passengers;
    MeanOfRuns departing;
    MeanOfRuns arriving;
    MeanOfRuns satisfaction;
    MeanOfRuns missed;
    MeanOfRuns late_flights;
    MeanOfRuns mean_wait_s;
    std::size_t runs{};
    models::TerminalArea bottleneck{};
  };
  struct Economics {  // in won
    MeanOfRuns fnb;
    MeanOfRuns shop;
    std::int64_t staff{};
    std::int64_t kiosks{};
    std::int64_t net{};
  };
  struct TrackStep {
    double time_s{};
    models::FloorPoint at{};
    WalkerState state{};
    std::optional<double> heading_deg;  // without one a person looks the way they walk
  };
  // One passenger of the first run.
  struct Walker {
    std::string id;
    bool departs{};
    std::string flight;
    std::uint32_t look{};  // which figure is drawn
    std::vector<TrackStep> track;
  };

  std::array<foundation::records::Number, 2> window_s;
  double bin_s{};
  Summary summary;
  std::vector<Area> areas;
  std::vector<Facility> facilities;
  std::vector<Flight> flights;
  Economics economics;
  std::vector<Walker> replay;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The observed day at a map vertiport. This read-only projection never changes an aircraft or allocates a stand.
[[nodiscard]] foundation::records::Json ConcourseDay(const foundation::records::Json& terminal,
                                                     std::span<const foundation::records::Json> movements);

// Runs the terminal several times against these aircraft. The same seed gives the same people.
[[nodiscard]] TerminalFlowReport SimulateTerminal(const models::TerminalDesign& terminal,
                                                  std::span<const TerminalFlight> flights, const TerminalOperations& operations,
                                                  const TerminalRunPlan& plan = {});

}  // namespace aerodt::engine::simulation
