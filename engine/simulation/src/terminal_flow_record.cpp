// The report as the studio draws it.

#include <utility>

#include "aerodt/engine/simulation/terminal_flow.hpp"

namespace aerodt::engine::simulation {

using foundation::records::Json;
using foundation::records::ListOf;
using foundation::records::OrNull;

namespace {

constexpr int kSchemaVersion = 1;

[[nodiscard]] Json RecordOf(const MeanOfRuns& value) { return Json::Object({{"mean", value.mean}, {"ci95", value.ci95}}); }

// Five values for each step: time, x, y, state, heading (-1: the way they walk).
[[nodiscard]] Json TrackOf(const std::vector<TerminalFlowReport::TrackStep>& track) {
  Json::List values;
  values.reserve(track.size() * 5);
  for (const TerminalFlowReport::TrackStep& step : track) {
    values.emplace_back(step.time_s);
    values.emplace_back(step.at[0]);
    values.emplace_back(step.at[1]);
    values.emplace_back(static_cast<int>(step.state));
    values.push_back(step.heading_deg ? Json(*step.heading_deg) : Json(-1));
  }
  return values;
}

}  // namespace

Json TerminalFlowReport::ToRecord() const {
  Json::List area_rows, facility_rows, flight_rows, walkers, states;
  Json::Record series;
  for (const Area& row : areas) {
    const models::TerminalAreaName& name = NameOf(row.area);
    area_rows.push_back(
        Json::Object({{"id", name.id},
                      {"label", name.label},
                      {"area_m2", row.area_m2},
                      {"mean_occupants", row.mean_occupants},
                      {"max_occupants", row.max_occupants},
                      {"mean_wait_s", row.mean_wait_s},
                      {"max_wait_s", row.max_wait_s},
                      {"mean_occupancy", row.mean_occupancy},
                      {"max_occupancy", row.max_occupancy},
                      {"very_congested_share", row.very_congested_share},
                      {"m2_per_person_at_peak", OrNull(row.m2_per_person_at_peak)}}));
    series.Append(std::string(name.id), Json::Object({{"occupants", ListOf(row.series.occupants)},
                                                      {"queue", ListOf(row.series.queue)},
                                                      {"wait_s", ListOf(row.series.wait_s)},
                                                      {"occupancy", ListOf(row.series.occupancy)},
                                                      {"congestion", ListOf(row.series.congestion)}}));
  }
  for (const Facility& row : facilities) {
    const models::FacilitySpec& spec = models::SpecOf(row.kind);
    facility_rows.push_back(Json::Object({{"id", row.id},
                                          {"kind", spec.id},
                                          {"label", spec.label},
                                          {"servers", row.servers},
                                          {"served", row.served},
                                          {"mean_wait_s", row.mean_wait_s},
                                          {"p95_wait_s", row.p95_wait_s},
                                          {"max_wait_s", row.max_wait_s},
                                          {"max_queue", row.max_queue},
                                          {"utilization", row.utilization}}));
  }
  for (const Flight& row : flights)
    flight_rows.push_back(Json::Object({{"key", row.key},
                                        {"aircraft", row.aircraft},
                                        {"stand", row.stand},
                                        {"ready_s", row.ready_s},
                                        {"late_s", row.late_s}}));
  for (const char* const state : kWalkerStates) states.emplace_back(state);
  for (const Walker& walker : replay)
    walkers.push_back(Json::Object({{"id", walker.id},
                                    {"dir", walker.departs ? "dep" : "arr"},
                                    {"flight", walker.flight},
                                    {"cast", walker.look},
                                    {"track", TrackOf(walker.track)}}));
  const Area& worst = areas[static_cast<std::size_t>(summary.bottleneck)];
  return Json::Object({
      {"schema_version", kSchemaVersion},
      {"window_s", Json::Array({window_s[0], window_s[1]})},
      {"bin_s", bin_s},
      {"summary", Json::Object({{"passengers", RecordOf(summary.passengers)},
                                {"departing", RecordOf(summary.departing)},
                                {"arriving", RecordOf(summary.arriving)},
                                {"satisfaction", RecordOf(summary.satisfaction)},
                                {"missed", RecordOf(summary.missed)},
                                {"late_flights", RecordOf(summary.late_flights)},
                                {"mean_wait_s", RecordOf(summary.mean_wait_s)},
                                {"replications", summary.runs},
                                {"bottleneck", Json::Object({{"area", NameOf(worst.area).id},
                                                             {"label", NameOf(worst.area).label},
                                                             {"mean_wait_s", worst.mean_wait_s},
                                                             {"very_congested_share", worst.very_congested_share}})}})},
      {"areas", std::move(area_rows)},
      {"facilities", std::move(facility_rows)},
      {"series", std::move(series)},
      {"flights", std::move(flight_rows)},
      {"economics", Json::Object({{"fnb", RecordOf(economics.fnb)},
                                  {"shop", RecordOf(economics.shop)},
                                  {"staff", economics.staff},
                                  {"kiosks", economics.kiosks},
                                  {"net", economics.net}})},
      {"replay", Json::Object({{"states", std::move(states)}, {"passengers", std::move(walkers)}})},
  });
}

}  // namespace aerodt::engine::simulation
