#include "aerodt/models/demand_profile.hpp"

#include <unordered_map>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace models = aerodt::models;
using aerodt::communication::python::Field;
using aerodt::communication::python::Key;
using aerodt::communication::python::Truthy;
using namespace py::literals;

namespace {

// `int(value)`: people and minutes may come as text or with decimals.
[[nodiscard]] std::int64_t Whole(const py::object& value) { return py::int_(value).cast<std::int64_t>(); }

struct Window {
  std::int64_t start_minutes;
  std::int64_t end_minutes;
};

[[nodiscard]] Window WindowFrom(const py::object& start_minutes, const py::object& end_minutes) {
  return {Whole(start_minutes), Whole(end_minutes)};
}

[[nodiscard]] double Share(py::handle row, const char* name) {
  const py::object share = row.attr("get")(name);
  return Truthy(share) ? py::float_(share).cast<double>() : 0.0;
}

[[nodiscard]] std::string Text(const py::object& value) { return py::str(value); }

[[nodiscard]] models::OdNetwork NetworkFrom(const py::object& weights, const py::object& pairs,
                                            const py::object& available_legs, const py::object& redistribution_rate) {
  models::OdNetwork network;
  network.redistribution_rate = py::float_(redistribution_rate).cast<double>();
  for (const py::handle row : weights) {
    network.decks.push_back({Text(row["vertiport"]), Share(row, "departure_share"), Share(row, "arrival_share")});
  }
  if (Truthy(pairs)) {
    for (const py::handle pair : pairs) network.pairs.push_back({Text(pair.attr("get")("from")), Text(pair.attr("get")("to"))});
  }
  if (available_legs.is_none()) return network;
  network.available_legs.emplace();
  for (const py::handle leg : available_legs) {
    const auto [from, to] = leg.cast<std::pair<py::object, py::object>>();
    network.available_legs->push_back({Text(from), Text(to)});
  }
  return network;
}

[[nodiscard]] py::list LegRecords(const std::vector<models::LegDemand>& legs) {
  py::list records;
  for (const models::LegDemand& leg : legs) {
    records.append(py::dict("from"_a = leg.leg.from, "to"_a = leg.leg.to, "share"_a = leg.share,
                            "direct_share"_a = leg.direct_share, "redistributed_share"_a = leg.redistributed_share));
  }
  return records;
}

[[nodiscard]] py::dict AllocationRecord(const models::OdAllocation& allocation) {
  py::list lost_legs;
  for (const models::LegShare& leg : allocation.lost_legs) {
    lost_legs.append(py::dict("from"_a = leg.leg.from, "to"_a = leg.leg.to, "share"_a = leg.share));
  }
  return py::dict("legs"_a = LegRecords(allocation.legs), "lost_legs"_a = lost_legs, "direct_share"_a = allocation.direct_share,
                  "disconnected_share"_a = allocation.disconnected_share,
                  "redistributed_share"_a = allocation.redistributed_share, "lost_share"_a = allocation.lost_share,
                  "redistribution_rate"_a = allocation.redistribution_rate);
}

// The rows as Python's dicts. A day has thousands of them between a few decks, so each name is made once.
[[nodiscard]] py::list RowRecords(const std::vector<models::DemandRow>& rows) {
  static const Key kHour("hour"), kServiceHour("service_hour"), kFrom("from"), kTo("to"), kPassengers("passengers");
  std::unordered_map<std::string_view, py::str> names;
  const auto deck = [&](const std::string& name) -> const py::str& { return names.try_emplace(name, name).first->second; };
  py::list records(rows.size());
  for (std::size_t i = 0; i < rows.size(); ++i) {
    py::dict record;
    record[kHour.ptr()] = rows[i].Hour();
    record[kServiceHour.ptr()] = rows[i].service_hour;
    record[kFrom.ptr()] = deck(rows[i].leg.from);
    record[kTo.ptr()] = deck(rows[i].leg.to);
    record[kPassengers.ptr()] = rows[i].passengers;
    records[i] = std::move(record);
  }
  return records;
}

[[nodiscard]] std::vector<models::DemandRow> RowsFrom(const py::object& records) {
  static const Key kServiceHour("service_hour"), kFrom("from"), kTo("to"), kPassengers("passengers");
  std::vector<models::DemandRow> rows;
  for (const py::handle record : records) {
    models::DemandRow row;
    row.service_hour = Field(record, kServiceHour).cast<std::int64_t>();
    row.passengers = Field(record, kPassengers).cast<std::int64_t>();
    row.leg.from = Field(record, kFrom).cast<std::string>();
    row.leg.to = Field(record, kTo).cast<std::string>();
    rows.push_back(std::move(row));
  }
  return rows;
}

[[nodiscard]] models::DemandPlan PlanFrom(const py::object& daily_trips, const py::object& weights, const py::object& pairs,
                                          const py::object& start_minutes, const py::object& end_minutes,
                                          const py::object& available_legs, const py::object& redistribution_rate,
                                          bool in_window) {
  const models::OdNetwork network = NetworkFrom(weights, pairs, available_legs, redistribution_rate);
  const auto [start, end] = WindowFrom(start_minutes, end_minutes);
  const std::int64_t trips = Whole(daily_trips);
  const py::gil_scoped_release released;
  const std::int64_t window_trips = in_window ? trips : models::WindowDemand(trips, start, end);
  return models::PlanDemand(models::AllocateOd(network), models::TripsByHour(window_trips, start, end));
}

}  // namespace

AERODT_PYTHON_BINDING(demand_profile) {
  module.attr("SOURCE") = models::kDemandProfileSource;
  module.attr("OD_REDISTRIBUTION_RATE") = models::kOdRedistributionRate;
  module.attr("HOURLY_DEPARTURE_PCT") = py::tuple(py::cast(models::kHourlyDeparturePct));
  module.attr("HOURLY_ARRIVAL_PCT") = py::tuple(py::cast(models::kHourlyArrivalPct));

  module.def("window_hours", [](const py::object& start_minutes, const py::object& end_minutes) {
    const auto [start, end] = WindowFrom(start_minutes, end_minutes);
    std::vector<std::pair<std::int64_t, double>> hours;
    for (const models::WindowHour& hour : models::WindowHours(start, end)) hours.emplace_back(hour.hour, hour.held);
    return hours;
  }, py::arg("start_minutes"), py::arg("end_minutes"));
  module.def("window_share", [](const py::object& start_minutes, const py::object& end_minutes) {
    const auto [start, end] = WindowFrom(start_minutes, end_minutes);
    return models::WindowShare(start, end);
  }, py::arg("start_minutes"), py::arg("end_minutes"));
  module.def("window_demand", [](const py::object& daily_trips, const py::object& start_minutes,
                                 const py::object& end_minutes) {
    const std::int64_t trips = Whole(daily_trips);
    const auto [start, end] = WindowFrom(start_minutes, end_minutes);
    return models::WindowDemand(trips, start, end);
  }, py::arg("daily_trips"), py::arg("start_minutes"), py::arg("end_minutes"));
  module.def("hourly_trips", [](const py::object& daily_trips, const py::object& start_minutes,
                                const py::object& end_minutes) {
    const auto [start, end] = WindowFrom(start_minutes, end_minutes);
    return models::HourlyTrips(Whole(daily_trips), start, end);
  }, py::arg("daily_trips"), py::arg("start_minutes"), py::arg("end_minutes"));

  module.def("od_allocation", [](const py::object& weights, const py::object& pairs, const py::object& available_legs,
                                 const py::object& redistribution_rate) {
    return AllocationRecord(models::AllocateOd(NetworkFrom(weights, pairs, available_legs, redistribution_rate)));
  }, py::arg("weights"), py::arg("pairs"), py::kw_only(), py::arg("available_legs") = py::none(),
     py::arg("redistribution_rate") = models::kOdRedistributionRate);
  // What absolute share of operating-window demand each connected leg carries.
  module.def("od_shares", [](const py::object& weights, const py::object& pairs, const py::object& available_legs,
                             const py::object& redistribution_rate) {
    return LegRecords(models::AllocateOd(NetworkFrom(weights, pairs, available_legs, redistribution_rate)).legs);
  }, py::arg("weights"), py::arg("pairs"), py::kw_only(), py::arg("available_legs") = py::none(),
     py::arg("redistribution_rate") = models::kOdRedistributionRate);

  module.def("demand_plan", [](const py::object& daily_trips, const py::object& weights, const py::object& pairs,
                               const py::object& start_minutes, const py::object& end_minutes, const py::object& available_legs,
                               const py::object& redistribution_rate, bool in_window) {
    const models::DemandPlan plan = PlanFrom(daily_trips, weights, pairs, start_minutes, end_minutes, available_legs,
                                             redistribution_rate, in_window);
    return py::dict("rows"_a = RowRecords(plan.rows), "lost_rows"_a = RowRecords(plan.lost_rows),
                    "summary"_a = py::dict("operating_window_demand_passengers"_a = plan.window,
                                           "direct_connected_demand_passengers"_a = plan.direct,
                                           "disconnected_od_demand_passengers"_a = plan.Disconnected(),
                                           "redistributed_demand_passengers"_a = plan.redistributed,
                                           "network_lost_demand_passengers"_a = plan.lost,
                                           "network_schedulable_demand_passengers"_a = plan.Schedulable(),
                                           "od_redistribution_rate"_a = plan.redistribution_rate));
  }, py::kw_only(), py::arg("daily_trips"), py::arg("weights"), py::arg("pairs"), py::arg("start_minutes"),
     py::arg("end_minutes"), py::arg("available_legs") = py::none(),
     py::arg("redistribution_rate") = models::kOdRedistributionRate, py::arg("in_window") = false);
  // The rows alone. They add up to the network-schedulable part of the operating-window demand; the network-loss remainder is
  // available from `demand_plan` and is intentionally not turned into a flight row.
  module.def("demand_rows", [](const py::object& daily_trips, const py::object& weights, const py::object& pairs,
                               const py::object& start_minutes, const py::object& end_minutes, const py::object& available_legs,
                               const py::object& redistribution_rate) {
    return RowRecords(PlanFrom(daily_trips, weights, pairs, start_minutes, end_minutes, available_legs, redistribution_rate,
                               false).rows);
  }, py::kw_only(), py::arg("daily_trips"), py::arg("weights"), py::arg("pairs"), py::arg("start_minutes"),
     py::arg("end_minutes"), py::arg("available_legs") = py::none(),
     py::arg("redistribution_rate") = models::kOdRedistributionRate);

  module.def("cabin_groups", [](const py::object& rows, std::int64_t size) -> py::object {
    if (size <= 1 || !Truthy(rows)) return rows;
    const std::vector<models::DemandRow> given = RowsFrom(rows);
    std::vector<models::DemandRow> grouped;
    {
      const py::gil_scoped_release released;
      grouped = models::CabinGroups(given, size);
    }
    return RowRecords(grouped);
  }, py::arg("rows"), py::arg("size"));
}
