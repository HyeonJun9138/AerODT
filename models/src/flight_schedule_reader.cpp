// Reading the file of a day.

#include <algorithm>
#include <cmath>
#include <set>
#include <stdexcept>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/csv_rows.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/models/flight_schedule_members.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::RoundToDigits;
using foundation::records::CsvReader;
using foundation::records::Json;
using foundation::records::OrderedMap;
using foundation::records::RealFromText;
using foundation::text::Refusal;
using foundation::text::Stripped;
using schedule_members::WholeOf;

constexpr std::string_view kByteOrderMark = "\xEF\xBB\xBF";

[[nodiscard]] bool IsKnownColumn(std::string_view name) {
  const auto in = [name](std::span<const std::string_view> columns) {
    return std::find(columns.begin(), columns.end(), name) != columns.end();
  };
  return in(RequiredColumns()) || in(OptionalColumns());
}

// The first line of the file: which cell of a row a column is. A name is what is left without the blanks around it, and of
// columns with one name the last counts, in the place of the first.
class Header {
 public:
  struct Column {
    std::size_t cell{};
    bool unknown{};
  };

  explicit Header(std::vector<std::string> first_line) : first_line_(std::move(first_line)) {
    // By the name as it is written first: two columns that differ only in their blanks are two columns to Python's
    // csv.DictReader, and the one whose name comes up last wins even where it has a cell further left.
    OrderedMap<std::string_view, std::size_t> written;
    for (std::size_t i = 0; i < first_line_.size(); ++i) written.Set(first_line_[i], i);
    for (const auto& [name, cell] : written) {
      if (name.empty()) continue;  // a column without a name is not read
      const std::string_view stripped = Stripped(name);
      columns_.SetDefault(stripped, {.cell = cell, .unknown = !IsKnownColumn(stripped)}).cell = cell;
    }
  }
  Header(const Header&) = delete;  // the names in `columns_` point into `first_line_`
  Header& operator=(const Header&) = delete;

  [[nodiscard]] const OrderedMap<std::string_view, Column>& Columns() const { return columns_; }
  [[nodiscard]] const Column* Find(std::string_view name) const { return columns_.Find(name); }

 private:
  std::vector<std::string> first_line_;
  OrderedMap<std::string_view, Column> columns_;
};

// A line of the file. A cell that is not there reads as an empty one.
class Row {
 public:
  Row(const Header& header, const std::vector<std::string>& cells) : header_(header), cells_(cells) {}

  // As it is written, blanks included.
  [[nodiscard]] std::string_view Cell(const Header::Column& column) const {
    return column.cell < cells_.size() ? std::string_view(cells_[column.cell]) : std::string_view();
  }
  [[nodiscard]] std::string_view Cell(std::string_view name) const {
    const Header::Column* const column = header_.Find(name);
    return column ? Cell(*column) : std::string_view();
  }
  [[nodiscard]] std::string Text(std::string_view name) const { return std::string(Stripped(Cell(name))); }
  // Nothing for a blank cell and for one that is no finite number.
  [[nodiscard]] std::optional<double> Number(std::string_view name) const {
    const auto number = RealFromText(Stripped(Cell(name)));  // strips more than a number may have round it
    return number && std::isfinite(*number) ? number : std::nullopt;
  }
  // Columns that nobody here knows, where they say something.
  [[nodiscard]] Json::Record Unknown() const {
    Json::Record extra;
    for (const auto& [name, column] : header_.Columns()) {
      if (column.unknown && !Stripped(Cell(column)).empty()) extra.Append(std::string(name), Cell(column));
    }
    return extra;
  }

 private:
  const Header& header_;
  const std::vector<std::string>& cells_;
};

// A row that cannot be used, with the words the user is shown.
class RowFault : public Refusal {
 public:
  using Refusal::Refusal;
};

struct FlightTimes {
  std::optional<std::int64_t> off_block, lift_off, handoff, touchdown, in_block, turnaround;
};

// The clock times of one flight, in order, with the day's rollover applied.
//
// A schedule that runs past midnight writes 00:20 for twenty past midnight, which is smaller than the 23:50 it took off at, so
// a day is added and the sequence goes on rising.
//
// Only a large step backwards is a rollover. A flight whose lift-off is a minute before its off-block is a mistake in the file,
// and treating that as midnight would move the flight twenty-four hours and make a plausible day out of a typo. Below the
// threshold the time is held at the one before it and the disagreement is reported.
FlightTimes RisingTimes(const Row& row, const std::string& flight_id, std::vector<std::string>& problems) {
  FlightTimes times;
  std::optional<std::int64_t>* const members[] = {&times.off_block, &times.lift_off, &times.handoff,
                                                  &times.touchdown, &times.in_block, &times.turnaround};
  std::optional<std::int64_t> previous;
  std::int64_t days = 0;
  for (std::size_t i = 0; i < TimeColumns().size(); ++i) {
    const std::string_view column = TimeColumns()[i];
    std::optional<std::int64_t> clock;
    try {
      clock = ClockSeconds(row.Cell(column));
    } catch (const std::invalid_argument& error) {
      // Name the flight and the column: "06:6x" somewhere in 947 rows is not something anybody can find from the value alone.
      throw RowFault(flight_id + ": " + std::string(column) + " " + error.what());
    }
    if (!clock) continue;
    std::int64_t moment = *clock + days * kDaySeconds;
    if (previous && moment < *previous) {
      if (static_cast<double>(*previous - moment) > kRolloverSeconds) {
        ++days;
        moment += kDaySeconds;
      } else {
        problems.push_back(flight_id + ": " + std::string(column) + "이(가) 앞 시각보다 이릅니다");
        moment = *previous;
      }
    }
    *members[i] = moment;
    previous = moment;
  }
  return times;
}

// The nodes the file names for a flight. Throws std::invalid_argument, with the reason, for a text that is no such list.
std::vector<std::string> RoutePathOf(std::string_view text, const std::optional<double>& waypoint_count) {
  static constexpr std::size_t kFewest = 2;
  static constexpr std::size_t kMost = 4096;
  // The parser takes the mark that a file may begin with; a cell may not.
  if (text.starts_with(kByteOrderMark))
    throw std::invalid_argument("Unexpected UTF-8 BOM (decode using utf-8-sig): line 1 column 1 (char 0)");
  const Json list = Json::Parse(text);
  const bool named = list.IsList() && list.Size() >= kFewest && list.Size() <= kMost &&
                     std::all_of(list.AsList().begin(), list.AsList().end(),
                                 [](const Json& node) { return node.IsText() && !Stripped(node.AsText()).empty(); });
  if (!named) throw std::invalid_argument("2~4096개의 경유점 이름 배열이 필요합니다");
  std::vector<std::string> path;
  path.reserve(list.Size());
  for (const Json& node : list.AsList()) path.emplace_back(Stripped(node.AsText()));
  if (waypoint_count && *waypoint_count != static_cast<double>(path.size()))
    throw std::invalid_argument("route_waypoint_count와 route_path 길이가 다릅니다");
  return path;
}

std::optional<double> RealOf(const std::optional<std::int64_t>& time) {
  return time ? std::optional(static_cast<double>(*time)) : std::nullopt;
}

// Reads the rows of one file and remembers what has to be said about them.
class DayReader {
 public:
  explicit DayReader(const ScheduleSource& source) : source_(source) {}

  // Throws RowFault for a row that is left out.
  [[nodiscard]] std::shared_ptr<FlightRow> Flight(const Row& row, std::size_t line) {
    const std::string flight_id = row.Text("flight_plan_id");
    if (flight_id.empty()) throw RowFault(std::to_string(line) + "행: flight_plan_id가 비어 있습니다");
    if (!seen_.insert(flight_id).second) throw RowFault(flight_id + ": 같은 비행 번호가 두 번 나옵니다");

    auto flight = std::make_shared<FlightRow>();
    flight->flight_id = flight_id;
    flight->aircraft_id = row.Text("aircraft_id");
    if (flight->aircraft_id.empty()) throw RowFault(flight_id + ": aircraft_id가 비어 있습니다");

    flight->origin = row.Text("origin_vertiport_id");
    flight->destination = row.Text("destination_vertiport_id");
    for (const std::string& vertiport : {flight->origin, flight->destination}) {
      if (vertiport.empty()) throw RowFault(flight_id + ": 출발/도착 버티포트가 비어 있습니다");
      if (!source_.vertiports.Empty() && !source_.vertiports.Contains(vertiport))
        throw RowFault(flight_id + ": 버티포트 " + vertiport + "이(가) 배치되어 있지 않습니다");
    }
    if (flight->origin == flight->destination) throw RowFault(flight_id + ": 출발과 도착 버티포트가 같습니다");

    // Whole numbers as doubles until they are compared: a cell may say 1e300.
    const double sold = std::trunc(row.Number("seat_capacity").value_or(0.0));
    if (!(sold > 0.0)) throw RowFault(flight_id + ": seat_capacity가 올바르지 않습니다");
    const SeatClass& cabin = SeatClassFor(WholeOf(sold));
    if (sold > static_cast<double>(cabin.seats)) cut_.push_back(flight_id);
    flight->seats = std::min(WholeOf(sold), cabin.seats);
    flight->seat_class = cabin.seats;
    const double passengers = std::max(0.0, std::trunc(row.Number("passenger_count").value_or(0.0)));
    if (passengers > sold) problems.push_back(flight_id + ": 탑승객이 좌석보다 많아 좌석 수로 맞췄습니다");
    flight->passengers = std::min(WholeOf(passengers), flight->seats);
    flight->load_factor = RoundToDigits(static_cast<double>(flight->passengers) / static_cast<double>(flight->seats), 4);

    const FlightTimes times = RisingTimes(row, flight_id, problems);
    if (!times.off_block) throw RowFault(flight_id + ": off_block_time이 비어 있습니다");
    flight->off_block_s = static_cast<double>(*times.off_block);
    flight->lift_off_s = RealOf(times.lift_off);
    flight->handoff_s = RealOf(times.handoff);
    flight->touchdown_s = RealOf(times.touchdown);
    flight->in_block_s = RealOf(times.in_block);
    flight->turnaround_s = RealOf(times.turnaround);

    flight->status = row.Text("flight_status");
    if (flight->status.empty()) flight->status = kReadyStatus;
    // A flight with no touchdown time in the file is one the generator could not place at the far end. Say so rather than
    // letting it read as ready.
    flight->resolved = times.touchdown.has_value();
    if (flight->status == kReadyStatus && !flight->resolved) flight->status = kUnresolvedStatus;

    if (const std::string route = row.Text("route_path"); !route.empty()) {
      try {
        flight->route_path =
            std::make_shared<const std::vector<std::string>>(RoutePathOf(route, row.Number("route_waypoint_count")));
      } catch (const std::invalid_argument& error) {
        flight->route_error = flight_id + ": route_path 오류 (" + error.what() + ")";
        problems.push_back(*flight->route_error);
        flight->route_path = std::make_shared<const std::vector<std::string>>();
      }
    }

    // A cell of blanks is a code of the operator's that says nothing, and stays empty; only a cell without anything gets ours.
    const std::string_view type = row.Cell("aircraft_type_id");
    flight->type_id = Stripped(type.empty() ? cabin.type_id : type);
    flight->asset_id = cabin.asset_id;
    flight->scenario_id = row.Text("scenario_id");
    flight->date = row.Text("scenario_date");
    flight->origin_name = row.Text("origin_vertiport_name");
    flight->destination_name = row.Text("destination_vertiport_name");
    flight->departure_stand = row.Text("departure_stand_id");
    flight->departure_fato = row.Text("departure_fato_id");
    flight->arrival_stand = row.Text("arrival_stand_id");
    flight->arrival_fato = row.Text("arrival_fato_id");
    flight->airborne_seconds = row.Number("airborne_time_sec");
    flight->block_seconds = row.Number("block_time_sec");
    flight->planned_departure_wait_s = PlannedWait(row, "departure_resource_wait_sec");
    flight->planned_arrival_wait_s = PlannedWait(row, "arrival_resource_wait_sec");
    flight->demand_hour = WholeOf(row.Number("demand_hour").value_or(-1.0));
    flight->extra = row.Unknown();
    return flight;
  }

  // What only a file that is right as a whole may say. Throws Refusal for the file.
  void Limits(const Row& row, FlightRow& flight) {
    // An invalid energy limit must not silently turn into an unconditional departure, or discard one leg from an otherwise
    // valid rotation.
    if (!row.Text("required_departure_soc_pct").empty()) {
      const auto limit = row.Number("required_departure_soc_pct");
      if (!limit || !(0.0 < *limit && *limit <= 100.0))
        throw Refusal(flight.flight_id + ": 필요 출발 잔량은 0% 초과 100% 이하여야 합니다");
      flight.required_departure_soc_pct = limit;
    }
    const std::string asset = row.Text("aircraft_asset_id");
    if (asset.empty()) return;
    if (const auto [entry, added] = assigned_.try_emplace(flight.aircraft_id, asset); !added && entry->second != asset)
      throw Refusal(flight.aircraft_id + ": 같은 기체에 서로 다른 AAM 기종을 지정했습니다");
    const AamModel* const model = Catalog().Find(asset);
    // The seats that were sold, before the cabin cut them.
    if (!model || static_cast<double>(model->seats) != std::trunc(row.Number("seat_capacity").value_or(0.0)))
      throw Refusal(flight.aircraft_id + ": " + asset + " 기종과 좌석 수를 확인하세요");
  }

  // Pins the entire rotation, including a row whose optional cell is blank. A contradictory explicit model is not a row to
  // discard and silently fly.
  void PinModels(FlightRows flights) {
    for (const auto& flight : flights) {
      const auto entry = assigned_.find(flight->aircraft_id);
      if (entry == assigned_.end()) continue;
      const std::string& asset = entry->second;
      const AamModel& model = Catalog().At(asset);
      if (flight->seats != model.seats) throw Refusal(flight->aircraft_id + ": 지정한 기종과 좌석 수가 다릅니다");
      const auto check = [&](const std::string& vertiport, const std::string& stand, const std::string& fato) {
        const DeckMarkings* const deck = source_.vertiports.Find(vertiport);
        if (deck && !Fits(*deck, model.extent_m, stand, fato))
          throw Refusal(flight->flight_id + ": " + vertiport + " 주기장 또는 FATO 규격에 맞지 않는 기종 " + asset);
      };
      check(flight->origin, flight->departure_stand, flight->departure_fato);
      check(flight->destination, flight->arrival_stand, flight->arrival_fato);
      flight->asset_id = asset;
    }
  }

  // One line for the whole file: an old eight-seat day would otherwise fill the list with the same sentence.
  void TellCuts() {
    if (cut_.empty()) return;
    const SeatClass& largest = SeatClasses().back();
    problems.insert(problems.begin(), std::to_string(cut_.size()) + "편은 좌석이 가장 큰 " + std::string(largest.label) + " 기체보다 많아 " +
                                          std::to_string(largest.seats) + "석으로 맞췄습니다 (첫 편 " + cut_.front() + ")");
  }

  [[nodiscard]] bool NamesModels() const { return !assigned_.empty(); }

  std::vector<std::string> problems;

 private:
  static double PlannedWait(const Row& row, std::string_view column) {
    const double wait = row.Number(column).value_or(0.0);
    return wait == 0.0 ? 0.0 : wait;  // never -0.0
  }
  const FleetCatalog& Catalog() {
    if (!catalog_) {
      if (!source_.catalog)
        throw std::logic_error("ReadSchedule: the file names an airframe and there is no catalogue to look it up");
      catalog_ = source_.catalog();
    }
    return *catalog_;
  }

  const ScheduleSource& source_;
  std::shared_ptr<const FleetCatalog> catalog_;
  std::unordered_set<std::string> seen_;                    // flight ids
  std::vector<std::string> cut_;                            // flights that sell more seats than there are
  std::unordered_map<std::string, std::string> assigned_;  // aircraft_id -> asset_id
};

// The text without lone surrogates, which UTF-8 has no form for: what is hashed and measured.
std::string EncodedText(std::string_view text) {
  std::string encoded;
  encoded.reserve(text.size());
  std::size_t kept = 0;
  for (std::size_t at = text.find('\xED'); at != std::string_view::npos; at = text.find('\xED', at + 1)) {
    if (at + 2 >= text.size() || static_cast<unsigned char>(text[at + 1]) < 0xA0) continue;
    encoded.append(text.substr(kept, at - kept));
    kept = at + 3;
  }
  encoded.append(text.substr(kept));
  return encoded;
}

}  // namespace

std::shared_ptr<DaySchedule> ReadSchedule(std::string_view text, const ScheduleSource& source) {
  if (Stripped(text).empty()) throw Refusal("비어 있는 파일입니다");
  const std::string encoded = EncodedText(text);
  if (encoded.size() > kLargestScheduleBytes) throw Refusal("파일이 너무 큽니다 (32 MB 한도)");

  std::string_view table = text;
  while (table.starts_with(kByteOrderMark)) table.remove_prefix(kByteOrderMark.size());
  CsvReader rows(table);
  std::vector<std::string> first_line;
  (void)rows.Next(first_line);
  const Header header(std::move(first_line));
  std::string missing;
  for (const std::string_view column : RequiredColumns()) {
    if (header.Find(column)) continue;
    if (!missing.empty()) missing += ", ";
    missing += column;
  }
  if (!missing.empty()) throw Refusal("필요한 열이 없습니다: " + missing);

  auto day = std::make_shared<DaySchedule>();
  DayReader reader(source);
  std::vector<std::string> cells;
  std::size_t line = 1;
  while (rows.Next(cells)) {
    if (cells.empty()) continue;  // an empty line does not count
    ++line;
    const Row row(header, cells);
    std::shared_ptr<FlightRow> flight;
    try {
      flight = reader.Flight(row, line);
    } catch (const RowFault& fault) {
      reader.problems.push_back(fault.Words());
      continue;
    }
    reader.Limits(row, *flight);
    day->flights.push_back(std::move(flight));
    if (day->flights.size() > kMostFlights)
      throw Refusal("비행 편수가 한도를 넘었습니다 (" + std::to_string(kMostFlights) + "편)");
  }
  reader.TellCuts();
  if (day->flights.empty()) {
    throw Refusal("읽을 수 있는 비행이 없습니다" +
                  (reader.problems.empty() ? std::string() : " (" + reader.problems.front() + ")"));
  }
  reader.PinModels(day->flights);

  std::stable_sort(day->flights.begin(), day->flights.end(), [](const auto& a, const auto& b) {
    return std::tie(a->off_block_s, a->flight_id) < std::tie(b->off_block_s, b->flight_id);
  });
  const auto first_said = [&](std::string FlightRow::* member) {
    const auto found = std::find_if(day->flights.begin(), day->flights.end(),
                                    [member](const auto& flight) { return !((*flight).*member).empty(); });
    return found == day->flights.end() ? std::string() : (**found).*member;
  };
  day->content_sha256 = foundation::hash::Sha256Hex(encoded);
  day->schedule_id = source.schedule_id.empty() ? day->content_sha256.substr(0, 16) : source.schedule_id;
  day->name = source.name;
  day->date = first_said(&FlightRow::date);
  day->scenario_id = first_said(&FlightRow::scenario_id);
  if (reader.NamesModels()) day->fleet_policy = kMixedFleet;
  day->aircraft = FleetOf(day->flights);
  std::set<std::string> vertiports;
  for (const auto& flight : day->flights) vertiports.insert({flight->origin, flight->destination});
  day->vertiports.assign(vertiports.begin(), vertiports.end());
  day->window = WindowOf(day->flights);
  day->problem_count = static_cast<std::int64_t>(reader.problems.size());
  day->problems = std::move(reader.problems);
  if (day->problems.size() > DaySchedule::kProblemsShown) day->problems.resize(DaySchedule::kProblemsShown);
  return day;
}

}  // namespace aerodt::models
