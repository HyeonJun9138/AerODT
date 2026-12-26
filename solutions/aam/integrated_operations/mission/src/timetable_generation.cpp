#include "aerodt/solutions/aam/mission/timetable_generation.hpp"

#include <algorithm>
#include <set>
#include <stdexcept>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_scheduler.hpp"
#include "aerodt/models/network_slots.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

namespace numeric = foundation::numeric;
using foundation::records::Json;
using foundation::records::MissingField;

constexpr GenerationPhaseInfo kPhases[]{
    {GenerationPhase::kDemand, "demand", "수요를 만드는 중입니다", 6},
    {GenerationPhase::kRoutes, "routes", "항로를 계산하는 중입니다", 22},
    {GenerationPhase::kDispatch, "dispatch", "기체를 배정하는 중입니다", 94},
    {GenerationPhase::kFile, "file", "비행계획을 정리하는 중입니다", 100},
};

[[nodiscard]] const GenerationPhaseInfo& InfoOf(GenerationPhase phase) { return kPhases[static_cast<std::size_t>(phase)]; }
[[nodiscard]] double EndOf(GenerationPhase phase) { return static_cast<double>(InfoOf(phase).end_percent); }

// Says where the run is. A phase takes the percents between the end of the one before it and its own.
class Announcer {
 public:
  explicit Announcer(const GenerationProgress& progress) : progress_(progress) {}

  void Say(GenerationPhase phase, double percent, const std::string& message) const {
    if (progress_) progress_(numeric::RoundToInteger(percent), InfoOf(phase).name, message);
  }
  void Say(GenerationPhase phase, double percent) const { Say(phase, percent, std::string(InfoOf(phase).label)); }
  void End(GenerationPhase phase) const { Say(phase, EndOf(phase)); }

  void RouteStep(std::int64_t step, std::int64_t total) const {
    const double begin = EndOf(GenerationPhase::kDemand);
    const double span = EndOf(GenerationPhase::kRoutes) - begin;
    Say(GenerationPhase::kRoutes,
        begin + span * static_cast<double>(step) / static_cast<double>(std::max<std::int64_t>(1, total)),
        "항로를 계산하는 중입니다. " + ShareOf(step, total));
  }
  void DispatchStep(std::int64_t done, std::int64_t total) const {
    const double begin = EndOf(GenerationPhase::kRoutes);
    const double span = EndOf(GenerationPhase::kDispatch) - begin;
    Say(GenerationPhase::kDispatch,
        begin + span * static_cast<double>(done) / static_cast<double>(std::max<std::int64_t>(1, total)),
        "시간대별로 기체를 배정하고 있습니다. " + ShareOf(done, total));
  }
  // Of one of several complete runs, counted from 0.
  void TrialStep(std::int64_t index, std::int64_t trials, std::int64_t done, std::int64_t total, bool booking) const {
    const double begin = EndOf(GenerationPhase::kRoutes);
    const double span = EndOf(GenerationPhase::kDispatch) - begin;
    const double fraction =
        (static_cast<double>(index) + static_cast<double>(done) / static_cast<double>(std::max<std::int64_t>(1, total))) /
        static_cast<double>(trials);
    const std::string label = booking ? "목표 인원 배정" : "수송력 시험 " + std::to_string(index + 1) + "차";
    Say(GenerationPhase::kDispatch, begin + span * fraction, label + ", 시간대 " + ShareOf(done, total));
  }

 private:
  [[nodiscard]] static std::string ShareOf(std::int64_t done, std::int64_t total) {
    return std::to_string(done) + "/" + std::to_string(total);
  }

  const GenerationProgress& progress_;
};

// A complete run.
struct Run {
  models::DemandPlan demand;
  models::Timetable day;
};

// Which of two runs is better, the larger first.
[[nodiscard]] std::tuple<std::int64_t, std::int64_t, std::int64_t> RankOf(models::SearchObjective objective,
                                                                         const models::Timetable& day) {
  const auto flights = static_cast<std::int64_t>(day.flights.size());
  const std::int64_t passengers = day.summary.carried_passengers;
  if (objective == models::SearchObjective::kMaxFlights) return {flights, passengers, -day.summary.delay_total_s};
  return {passengers, flights, -day.summary.delay_total_s};
}

[[nodiscard]] models::HourlyPassengers ServedBy(const models::Timetable& day) {
  models::HourlyPassengers served;
  for (const models::DemandReview& row : day.review) served[row.service_hour] += row.carried;
  return served;
}

// Everything of a request that stays the same however often its day is dispatched.
class Planner {
 public:
  Planner(const TimetableRequest& request, const GenerationSources& sources, const GenerationOptions& options,
          const Announcer& announcer)
      : request_(request), sources_(sources), options_(options), announcer_(announcer) {
    announcer.Say(GenerationPhase::kDemand, 0.0);
    ReadPorts();
    announcer.End(GenerationPhase::kDemand);
    TimeRoutes();
    announcer.End(GenerationPhase::kRoutes);
    fleet_ = options.fleet ? *options.fleet : FleetOf(request, PlacesOf(*ports_), sources.catalog);
    if (fleet_.empty()) throw GenerationRefused("배치된 기체가 없습니다", "fleet");
    MakeNetwork();
  }

  [[nodiscard]] CapacityOutcome Preview() {
    return CapacityOutcomeOf(ReferenceFor(nullptr, 2), nullptr);
  }

  [[nodiscard]] GeneratedTimetable Generate() {
    GeneratedTimetable made{.request = request_};
    if (request_.demand_mode == DemandMode::kCapacity) {
      BookCapacity(made);
    } else if (request_.od_timing == OdTiming::kCompare) {
      CompareDistributions(made);
    } else {
      Run run = Dispatch(Trips(), [this](std::int64_t done, std::int64_t total) { announcer_.DispatchStep(done, total); });
      made.demand = std::move(run.demand);
      made.day = std::move(run.day);
      made.od_timing = TextOf(OdTiming::kProportional);
    }
    announcer_.End(GenerationPhase::kDispatch);
    announcer_.Say(GenerationPhase::kFile, EndOf(GenerationPhase::kDispatch) + 3.0);
    made.file = models::ScheduleText(made.day.FileRows(), {}, made.day.scenario_date);
    made.route_notes = notes_;
    made.blocked = timings_.blocked;
    made.routed_pairs = static_cast<std::int64_t>(timings_.legs.size());
    std::int64_t stands = 0;
    for (const TimetablePort& port : *ports_) {
      stands += static_cast<std::int64_t>(port.Stands().size());
      made.vertiport_names.Set(port.Id(), port.name);
    }
    made.initial_free_stands = stands - made.day.summary.aircraft;
    const auto name = [&](const std::string& id, const std::optional<std::string>& given) {
      made.waypoint_names.Set(id, given && !given->empty() ? *given : id);
    };
    for (const models::RouteNode& node : network_->Nodes()) name(node.id, node.name);
    for (const models::FatoEndpoint& pad : network_->Pads()) name(pad.id, pad.name);
    announcer_.End(GenerationPhase::kFile);
    return made;
  }

 private:
  void ReadPorts() {
    ports_ = sources_.ports(request_.vertiports);
    if (ports_->size() < 2) throw GenerationRefused("선택한 버티포트를 찾지 못했습니다", "vertiports");
    const bool known = std::ranges::all_of(
        request_.weights, [&](const models::DeckShare& row) { return FindPort(*ports_, row.vertiport) != nullptr; });
    if (!known) throw GenerationRefused("선택한 범위 밖의 버티포트에 수요가 배정되었습니다", "demand.distribution");
  }

  void TimeRoutes() {
    network_ = sources_.network();
    const std::shared_ptr<PlanningSurvey> survey = sources_.survey ? sources_.survey() : nullptr;
    timings_ = TimeLegs(request_.pairs,
                        {.ports = *ports_,
                         .network = *network_,
                         .aircraft = *sources_.aircraft,
                         .profile = sources_.profile,
                         .planning = request_.planning,
                         .survey = survey.get(),
                         .every_pad = true},
                        [this](std::int64_t step, std::int64_t total) { announcer_.RouteStep(step, total); });
    notes_ = timings_.Notes();
    if (survey) {
      for (const auto& [pad, problem] : survey->BlockedPads(*network_)) notes_.push_back(problem);
    }
    if (timings_.legs.empty() && !request_.review_only) {
      throw GenerationRefused(
          "연결된 운항 항로가 없습니다. 이륙(C), 순항(F), 착륙(G) 연결을 확인하세요. 직항으로 대체하지 않습니다", "pairs");
    }
  }

  void MakeNetwork() {
    models::LegNetwork::Decks decks;
    for (const TimetablePort& port : *ports_) {
      if (!port.has_layout) throw MissingField("layout");
      models::DispatchDeck& deck = decks_.emplace_back();
      deck.vertiport = port.Id();
      deck.name = port.name;
      deck.stands = port.Stands();
      deck.chargers = port.ChargerStands();
      decks.insert_or_assign(port.Id(), std::shared_ptr<const models::VertiportLayout>(ports_, &port.vertiport.layout));
    }
    models::WaypointPlaces places;
    for (const models::RouteNode& node : network_->Nodes())
      places.insert_or_assign(node.id, foundation::geodesy::Geodetic{node.latitude_deg, node.longitude_deg});
    for (const models::FatoEndpoint& pad : network_->Pads())
      places.insert_or_assign(pad.id, foundation::geodesy::Geodetic{pad.latitude_deg, pad.longitude_deg});
    for (const models::RotationLeg& leg : timings_.legs) flown_.push_back({leg.origin, leg.destination});
    legs_.emplace(std::move(decks), std::move(places), timings_.legs, request_.planning, sources_.packs,
                  std::make_shared<GroundVisits>(ports_, sources_.catalog));
  }

  [[nodiscard]] std::int64_t Trips() const {
    if (!request_.daily_trips) throw std::invalid_argument("daily_trips: number expected");
    return *request_.daily_trips;
  }

  // The day of so many people, gathered into cabins of `grouping`.
  [[nodiscard]] Run Dispatch(std::int64_t trips, const models::DispatchProgress& progress, std::int64_t grouping = 1,
                             std::optional<models::HourlyPassengers> limits = std::nullopt) const {
    const bool in_window = request_.demand_mode == DemandMode::kWindow || request_.demand_mode == DemandMode::kCapacity;
    const std::int64_t window =
        in_window ? trips : models::WindowDemand(trips, request_.start_minutes, request_.end_minutes);
    const models::OdAllocation allocation =
        models::AllocateOd({.decks = request_.weights, .pairs = request_.pairs, .available_legs = flown_});
    Run run{.demand =
                models::PlanDemand(allocation, models::TripsByHour(window, request_.start_minutes, request_.end_minutes))};
    const models::DispatchRequest asked{
        .demand = grouping > 1 ? models::CabinGroups(run.demand.rows, grouping) : run.demand.rows,
        .fleet = fleet_,
        .decks = decks_,
        .start_minutes = request_.start_minutes,
        .end_minutes = request_.end_minutes,
        .seed = request_.seed,
        .scenario_date = request_.scenario_date,
        .release = request_.release,
        .objective = request_.objective,
        .manual = request_.manual,
        .passenger_limits = std::move(limits)};
    run.day = models::Optimize(*legs_, asked, sources_.catalog, progress);
    return run;
  }

  // ---- demand spread in two ways

  void CompareDistributions(GeneratedTimetable& made) const {
    std::vector<std::int64_t> seats;
    for (const models::FleetAircraft& aircraft : fleet_) seats.push_back(aircraft.place.seats);
    std::ranges::sort(seats);
    const std::pair<std::string_view, std::int64_t> ways[]{{"proportional", 1}, {"reciprocal", seats[(seats.size() - 1) / 2]}};
    std::int64_t index = 0;
    for (const auto& [method, size] : ways) {
      Run run = Dispatch(Trips(), [&](std::int64_t done, std::int64_t total) {
        announcer_.DispatchStep(index * total + done, 2 * total);
      }, size);
      made.distribution_trials.push_back(
          {method, run.day.summary.carried_passengers, static_cast<std::int64_t>(run.day.flights.size()), size});
      if (index++ == 0 || RankOf(request_.objective, run.day) > RankOf(request_.objective, made.day)) {
        made.demand = std::move(run.demand);
        made.day = std::move(run.day);
        made.od_timing = method;
      }
    }
  }

  // ---- a share of the capacity

  [[nodiscard]] Json CapacityKey() const {
    Json asked = request_.ToRecord();
    asked.AsRecord().Erase("capacity_pct");
    Json::List fleet;
    for (const models::FleetAircraft& aircraft : fleet_) {
      Json row = ToRecord(aircraft);
      row.AsRecord().Set("soc_pct", aircraft.soc_pct);
      fleet.push_back(std::move(row));
    }
    Json::List legs;
    for (const models::RotationLeg& leg : timings_.legs) {
      Json::List options;
      for (const models::RotationOption& option : leg.options) options.push_back(ToRecord(option));
      legs.push_back(Json::Record{{"from", leg.origin}, {"to", leg.destination}, {"options", std::move(options)}});
    }
    Json::List layouts;
    for (const TimetablePort& port : *ports_) layouts.push_back(port.layout_record);
    Json::List places;
    for (const models::RouteNode& node : network_->Nodes())
      places.push_back(Json::List{node.id, node.latitude_deg, node.longitude_deg});
    for (const models::FatoEndpoint& pad : network_->Pads())
      places.push_back(Json::List{pad.id, pad.latitude_deg, pad.longitude_deg});
    return Json::Record{{"request", std::move(asked)},
                        {"fleet", std::move(fleet)},
                        {"legs", std::move(legs)},
                        {"layouts", std::move(layouts)},
                        {"places", std::move(places)}};
  }

  // Compares complete runs on the same seed. `best` gets the better one when they are run now.
  [[nodiscard]] std::shared_ptr<const CapacityReference> ReferenceFor(std::optional<Run>* best, std::int64_t steps) const {
    std::vector<std::int64_t> cabins;
    for (const models::FleetAircraft& aircraft : fleet_) cabins.push_back(aircraft.place.seats);
    const models::ProbeSizes sizes = models::ProbeSizesFor(cabins, static_cast<std::int64_t>(timings_.legs.size()),
                                                           request_.start_minutes, request_.end_minutes);
    auto measured = std::make_shared<CapacityReference>();
    if (options_.capacity_reference) {
      measured->key = CapacityKey();
      if (const auto& kept = *options_.capacity_reference; kept && kept->key == measured->key) return kept;
    }
    std::optional<Run> better;
    for (const std::int64_t offered : {sizes.small, sizes.large}) {
      const auto index = static_cast<std::int64_t>(measured->trials.size());
      Run run = Dispatch(offered, [&](std::int64_t done, std::int64_t total) {
        announcer_.TrialStep(index, steps, done, total, false);
      });
      measured->trials.push_back(
          {offered, run.day.summary.carried_passengers, static_cast<std::int64_t>(run.day.flights.size())});
      if (better && RankOf(request_.objective, run.day) <= RankOf(request_.objective, better->day)) continue;
      measured->chosen = offered;
      better = std::move(run);
    }
    measured->served = ServedBy(better->day);
    if (options_.capacity_reference) *options_.capacity_reference = measured;
    if (best) *best = std::move(better);
    return measured;
  }

  [[nodiscard]] CapacityOutcome CapacityOutcomeOf(const std::shared_ptr<const CapacityReference>& reference,
                                                  const Run* run) const {
    std::vector<models::CapacityTrial> trials;
    for (const CapacityReference::Trial& trial : reference->trials) trials.push_back({trial.passengers, trial.flights});
    const auto chosen = std::ranges::find(reference->trials, reference->chosen, &CapacityReference::Trial::offered);
    CapacityOutcome outcome{.trials = reference->trials, .reference_flights = chosen->flights};
    if (run) {
      const models::HourlyPassengers assigned = ServedBy(run->day);
      outcome.report = models::DescribeCapacity(reference->served, *request_.capacity_pct, trials, &assigned);
      outcome.probe = run->demand;
    } else {
      outcome.report = models::DescribeCapacity(reference->served, *request_.capacity_pct, trials);
    }
    return outcome;
  }

  void BookCapacity(GeneratedTimetable& made) const {
    const std::int64_t percent = request_.capacity_pct.value();
    const std::int64_t steps = percent == 100 ? 2 : 3;
    std::optional<Run> best;
    const auto reference = ReferenceFor(&best, steps);
    const auto chosen = std::ranges::find(reference->trials, reference->chosen, &CapacityReference::Trial::offered);
    // A trial that carried nobody contains the cause: parking, energy, closing. A run with nobody allowed would not.
    const bool whole = percent == 100 || chosen->flights == 0;
    Run run;
    if (whole && best) {
      run = *std::move(best);
    } else {
      std::optional<models::HourlyPassengers> limits;
      if (!whole) limits = models::HourlyLimits(reference->served, percent);
      const bool booking = limits.has_value();
      run = Dispatch(reference->chosen, [&](std::int64_t done, std::int64_t total) {
        announcer_.TrialStep(steps - 1, steps, done, total, booking);
      }, 1, std::move(limits));
    }
    made.capacity = CapacityOutcomeOf(reference, &run);
    if (run.day.summary.carried_passengers > made.capacity->report.target_passengers) {
      throw GenerationRefused("시험 편성 결과가 변경되었습니다. 수송력을 다시 계산하세요", "environment");
    }
    made.day = std::move(run.day);
  }

  const TimetableRequest& request_;
  const GenerationSources& sources_;
  const GenerationOptions& options_;
  const Announcer& announcer_;
  std::shared_ptr<const TimetablePorts> ports_;
  std::shared_ptr<const models::RouteNetwork> network_;
  LegTimings timings_;
  std::vector<std::string> notes_;
  std::vector<models::FleetAircraft> fleet_;
  std::vector<models::DispatchDeck> decks_;
  std::vector<models::DeckLeg> flown_;
  std::optional<models::LegNetwork> legs_;
};

}  // namespace

std::span<const GenerationPhaseInfo> GenerationPhases() { return kPhases; }

GeneratedTimetable GenerateTimetable(const TimetableRequest& request, const GenerationSources& sources,
                                     const GenerationOptions& options, const GenerationProgress& progress) {
  const Announcer announcer(progress);
  return Planner(request, sources, options, announcer).Generate();
}

CapacityOutcome MeasureCapacity(const TimetableRequest& request, const GenerationSources& sources,
                                const GenerationOptions& options, const GenerationProgress& progress) {
  const Announcer announcer(progress);
  return Planner(request, sources, options, announcer).Preview();
}

}  // namespace aerodt::solutions::aam::mission
