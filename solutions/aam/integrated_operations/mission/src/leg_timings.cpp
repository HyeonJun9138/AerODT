#include "aerodt/solutions/aam/mission/leg_timings.hpp"

#include <algorithm>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <tuple>
#include <utility>

#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::MissingField;
using foundation::records::OrNull;
using foundation::records::ProblemKind;
using models::DeckLeg;
using models::FlightStage;
using models::PadUse;
using models::RotationOption;

constexpr double kTaxiMps = 4.0;  // of a plan without a taxi speed
constexpr int kReferenceCabin = 4;

// What `str(problem)` says in Python: the name of a missing field in quotes.
[[nodiscard]] std::string WordsOf(const std::exception& problem) {
  const auto* const missing = dynamic_cast<const MissingField*>(&problem);
  return missing ? foundation::text::Quoted(missing->Name()) : std::string(problem.what());
}

// Every direction once, by name.
[[nodiscard]] std::set<DeckLeg> OrderedLegs(const std::vector<DeckLeg>& pairs) {
  std::set<DeckLeg> legs;
  for (const DeckLeg& pair : pairs) {
    if (pair.from == pair.to) continue;
    legs.insert(pair);
    legs.insert({pair.to, pair.from});
  }
  return legs;
}

// The pads of a port that serve `use` and that the network joins in that direction.
[[nodiscard]] std::vector<std::string> JoinedPads(const TimetablePort& port, PadUse use, const models::RouteNetwork& network) {
  const std::set<std::string> joined = network.LinkedPads(port.Id(), use);
  std::vector<std::string> pads = use == PadUse::kTakeoff ? port.takeoff_pads : port.landing_pads;
  std::erase_if(pads, [&](const std::string& pad) { return !joined.contains(pad); });
  return pads;
}

// The first stand of a deck with a way to a pad, or from it.
class ReferenceStands {
 public:
  [[nodiscard]] const std::string* Of(const TimetablePort& port, const std::string& pad, bool inbound) {
    const auto [known, added] = stands_.try_emplace({port.Id(), pad, inbound}, nullptr);
    if (!added) return known->second;
    const models::TaxiwayGraph& taxiways = port.vertiport.layout.taxiways;
    const auto found = std::ranges::find_if(port.Stands(), [&](const std::string& stand) {
      return (inbound ? taxiways.Between(pad, stand) : taxiways.Between(stand, pad)).has_value();
    });
    if (found != port.Stands().end()) known->second = &*found;
    return known->second;
  }

 private:
  std::map<std::tuple<std::string, std::string, bool>, const std::string*> stands_;
};

class LegTimer {
 public:
  explicit LegTimer(const TimingSources& sources) : sources_(sources) {}

  // The ways to fly a leg, or why there is none.
  [[nodiscard]] std::vector<RotationOption> OptionsOf(const DeckLeg& leg, std::string& reason) {
    const TimetablePort* const from = FindPort(sources_.ports, leg.from);
    const TimetablePort* const to = FindPort(sources_.ports, leg.to);
    if (!from || !to) {
      reason = "버티포트를 찾지 못했습니다";
      return {};
    }
    const std::vector<std::string> from_pads = JoinedPads(*from, PadUse::kTakeoff, sources_.network);
    const std::vector<std::string> to_pads = JoinedPads(*to, PadUse::kLanding, sources_.network);
    if (from_pads.empty() || to_pads.empty() || from->Stands().empty() || to->Stands().empty()) {
      reason = "연결된 출발, 도착 FATO 또는 주기장이 없습니다";
      return {};
    }
    std::vector<RotationOption> options;
    std::optional<std::string> problem;  // the first one
    for (const std::string& from_pad : from_pads) {
      for (const std::string& to_pad : to_pads) {
        std::string words;
        if (auto option = Between(*from, from_pad, *to, to_pad, words)) {
          options.push_back(*std::move(option));
          if (!sources_.every_pad) return options;
        } else if (!problem) {
          problem = std::move(words);
        }
      }
    }
    if (options.empty())
      reason = "연결된 항로 없음 또는 계획 오류 (" + problem.value_or("연결된 항로 없음") + ")";
    return options;
  }

 private:
  [[nodiscard]] std::optional<RotationOption> Between(const TimetablePort& from, const std::string& from_pad,
                                                      const TimetablePort& to, const std::string& to_pad,
                                                      std::string& problem) {
    const std::string* const from_stand = stands_.Of(from, from_pad, false);
    const std::string* const to_stand = stands_.Of(to, to_pad, true);
    if (!from_stand || !to_stand) {
      problem = "사용 가능한 지상 경로가 없습니다";
      return std::nullopt;
    }
    models::PlanRequest request;
    request.from_vertiport = from.Id();
    request.to_vertiport = to.Id();
    request.from_gate = *from_stand;
    request.to_gate = *to_stand;
    request.from_fato = from_pad;
    request.to_fato = to_pad;
    request.seat_capacity = kReferenceCabin;
    request.passengers = sources_.every_pad ? 0 : kReferenceCabin;
    const auto survives = [](const std::exception& error) {
      return foundation::records::IsOneOf(error, {ProblemKind::kValue, ProblemKind::kMissingKey});
    };
    std::optional<models::FlightPlan> plan;
    try {
      plan = models::BuildPlan(request, {.departure = &from.vertiport,
                                         .arrival = &to.vertiport,
                                         .network = sources_.network,
                                         .air_taxi = sources_.aircraft.air_taxi,
                                         .aircraft = sources_.aircraft.choice,
                                         .door = sources_.aircraft.door,
                                         .profile = sources_.profile});
    } catch (const std::exception& error) {
      if (!survives(error)) throw;
      problem = WordsOf(error);
      return std::nullopt;
    }
    RotationOption option = OptionOf(*plan, sources_.planning);
    option.from_fato = from_pad;
    option.to_fato = to_pad;
    if (sources_.survey) {
      try {
        sources_.survey->Clear(*plan, sources_.network, *option.route_path).Raise(option);
      } catch (const std::exception& error) {
        if (!foundation::records::IsOneOf(error, {ProblemKind::kValue})) throw;
        problem = from.Id() + " " + from_pad + " → " + to.Id() + " " + to_pad + " " + WordsOf(error);
        return std::nullopt;
      }
    }
    return option;
  }

  const TimingSources& sources_;
  ReferenceStands stands_;
};

}  // namespace

std::vector<std::string> LegTimings::Notes() const {
  std::vector<std::string> notes;
  for (const auto& [leg, reason] : blocked) notes.push_back(leg.from + " → " + leg.to + ": " + reason);
  return notes;
}

LegTimings TimeLegs(const std::vector<DeckLeg>& pairs, const TimingSources& sources, const LegProgress& progress) {
  const std::set<DeckLeg> ordered = OrderedLegs(pairs);
  LegTimer timer(sources);
  LegTimings timings;
  std::int64_t step = 0;
  for (const DeckLeg& leg : ordered) {
    if (progress) progress(++step, static_cast<std::int64_t>(ordered.size()));
    std::string reason;
    std::vector<RotationOption> options = timer.OptionsOf(leg, reason);
    if (options.empty()) {
      timings.blocked.push_back({leg, std::move(reason)});
    } else {
      timings.legs.push_back({leg.from, leg.to, std::move(options)});
    }
  }
  return timings;
}

RotationOption OptionOf(const models::FlightPlan& plan, const models::PlanningValues& planning) {
  RotationOption option;
  double turnaround_s = 0.0;
  std::vector<std::string> route;
  for (const models::FlightLeg& leg : plan.legs) {
    switch (leg.stage) {
      case FlightStage::kGateOut: option.gate_out_s += leg.duration_s; break;
      case FlightStage::kTakeoff: option.takeoff_s += leg.duration_s; break;
      case FlightStage::kClimb: option.climb_s += leg.duration_s; break;
      case FlightStage::kCruise: option.cruise_s += leg.duration_s; break;
      case FlightStage::kDescent: option.descent_s += leg.duration_s; break;
      case FlightStage::kLanding: option.landing_s += leg.duration_s; break;
      case FlightStage::kGateIn: option.gate_in_s += leg.duration_s; break;
      case FlightStage::kCharge: turnaround_s += leg.duration_s; break;
      default: break;
    }
    if (leg.stage == FlightStage::kGateOut) option.taxi_out_mps = leg.speed_mps != 0.0 ? leg.speed_mps : kTaxiMps;
    if (leg.stage == FlightStage::kGateIn) option.taxi_in_mps = leg.speed_mps != 0.0 ? leg.speed_mps : kTaxiMps;
    for (const std::string& waypoint : leg.waypoints) {
      if (route.empty() || route.back() != waypoint) route.push_back(waypoint);
    }
  }
  option.turnaround_s = turnaround_s;
  option.route_path = std::make_shared<const std::vector<std::string>>(std::move(route));
  option.route_distance_m = plan.air_distance_m;
  models::ApplyPhaseFloors(option, planning);
  return option;
}

Json ToRecord(const RotationOption& option) {
  const auto seconds = [](double value, bool whole) { return whole ? Json(static_cast<std::int64_t>(value)) : Json(value); };
  Json::Record record{{"gate_out_s", option.gate_out_s},
                      {"takeoff_s", seconds(option.takeoff_s, option.whole_takeoff_s)},
                      {"climb_s", option.climb_s},
                      {"cruise_s", option.cruise_s},
                      {"descent_s", option.descent_s},
                      {"air_s", option.air_s},
                      {"landing_s", seconds(option.landing_s, option.whole_landing_s)},
                      {"gate_in_s", option.gate_in_s},
                      {"turnaround_s", *option.turnaround_s},
                      {"airborne_reference_s", option.airborne_reference_s},
                      {"planning_calibration_id", models::kPlanningCalibration}};
  if (option.route_path) {
    record.Append("taxi_out_mps", option.taxi_out_mps);
    record.Append("taxi_in_mps", option.taxi_in_mps);
    record.Append("from_fato", option.from_fato);
    record.Append("to_fato", option.to_fato);
    record.Append("route_path", Json::List(option.route_path->begin(), option.route_path->end()));
    record.Append("route_distance_m", OrNull(option.route_distance_m));
  }
  if (option.surveyed) record.Append("surveyed", true);
  return record;
}

}  // namespace aerodt::solutions::aam::mission
