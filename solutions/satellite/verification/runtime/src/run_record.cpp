// What leaves a run: its parts as records, what it is judged by, and the snapshot that is shown.
#include <algorithm>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/satellite/verification/run.hpp"

namespace aerodt::solutions::satellite::verification {
namespace {

using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::Number;
using foundation::records::OrNull;
using foundation::records::TextOrNull;

constexpr std::size_t kTransfersShown = 40;

[[nodiscard]] Json Written(const std::vector<std::string>& texts) { return Json(Json::List(texts.begin(), texts.end())); }

// `list[-count:]`: where the last `count` begin. None at all of nothing asked for means all of them.
[[nodiscard]] std::size_t FirstOfLast(std::size_t size, std::int64_t count) {
  const auto whole = static_cast<std::int64_t>(size);
  return static_cast<std::size_t>(count > 0 ? std::max<std::int64_t>(0, whole - count) : std::min(whole, -count));
}

[[nodiscard]] std::string_view WordOf(Transfer::Kind kind) { return kind == Transfer::Kind::kCopy ? "copy" : "move"; }

}  // namespace

Json Fault::ToRecord() const {
  return Json::Object(
      {{"id", id}, {"kind", seats::WordOf(kind)}, {"target", target}, {"from_s", from_s}, {"until_s", until_s}});
}

Json Datum::ToRecord() const {
  Json judged;
  if (verdict) {
    judged = Json::Object({{"cloud_fraction", OrNull(verdict->cloud_fraction)},
                           {"objects", OrNull(verdict->objects)},
                           {"source", seats::WordOf(verdict->source)}});
  }
  return Json::Object({{"id", id},
                       {"origin", origin},
                       {"target_id", target_id},
                       {"created_s", created_s},
                       {"size_mb", size_mb},
                       {"scene", scene ? scene->ToRecord() : Json()},
                       {"holders", Written(holders)},
                       {"analysed_s", OrNull(analysed_s)},
                       {"analysed_by", TextOrNull(analysed_by)},
                       {"keep", analysed_s ? Json(keep) : Json()},
                       {"verdict", std::move(judged)},
                       {"delivered_s", OrNull(delivered_s)},
                       {"station", TextOrNull(station)},
                       {"lost", lost},
                       {"priority", seats::WordOf(priority)},
                       {"source", TextOrNull(source)},
                       {"hash", hash}});
}

Json Transfer::ToRecord() const {
  return Json::Object({{"data_id", datum->id},
                       {"from", from},
                       {"to", to},
                       {"remaining_mb", remaining_mb},
                       {"kind", WordOf(kind)},
                       {"waited_s", waited_s},
                       {"active", active},
                       {"asked_s", asked_s}});
}

Json CommandOutcome::ToRecord() const {
  if (!readable) {
    return Json::Object({{"accepted", Json::Array()},
                         {"rejected", Json::Array({Json::Object({{"index", nullptr}, {"reason", "invalid_commands"}})})}});
  }
  Json refused = Json::Array();
  for (const Rejection& rejection : rejected) {
    refused.Append(Json::Object(
        {{"index", rejection.index}, {"command", rejection.command}, {"reason", seats::WordOf(rejection.reason)}}));
  }
  return Json::Object({{"accepted", Json(Json::List(accepted.begin(), accepted.end()))}, {"rejected", std::move(refused)}});
}

std::string_view Run::StateOf(const Datum& datum) const {
  if (datum.delivered_s) return "delivered";
  if (datum.lost) return "lost";
  if (datum.analysed_s) return seats::WordOf(datum.keep ? seats::DatumState::kKept : seats::DatumState::kRejected);
  const bool analysing =
      std::any_of(analyses_.begin(), analyses_.end(), [&](const Analysis& job) { return job.datum == &datum; });
  return seats::WordOf(analysing ? seats::DatumState::kAnalysing : seats::DatumState::kRaw);
}

mission_simulation::RunFacts Run::Facts(const mission_simulation::TargetFacts& targets) const {
  mission_simulation::RunFacts facts;
  facts.run_id = run_id_;
  facts.time_s = time_s_;
  facts.steps = samples_.steps;
  facts.events = event_total_;
  facts.data.reserve(data_.size());
  for (const auto& datum : data_) {
    facts.data.push_back({datum->created_s, datum->analysed_s, datum->analysed_s ? std::optional(datum->keep) : std::nullopt,
                          datum->delivered_s, datum->lost});
  }
  facts.overflows = samples_.overflows;
  facts.battery_min = samples_.battery_min;
  facts.isl_up = samples_.isl_up;
  facts.isl_total = samples_.isl_total;
  facts.models = configuration_.models;
  facts.targets = targets;
  return facts;
}

mission_simulation::VerificationReport Run::Verify(const mission_simulation::TargetFacts& targets) const {
  return mission_simulation::Evaluate(Facts(targets), configuration_.requirements);
}

Json Run::Snapshot(const std::map<std::string, std::string>& sources, std::int64_t events, std::int64_t data) const {
  Json satellites = Json::Array();
  for (std::size_t index = 0; index < order_.size(); ++index) {
    const std::string& name = order_[index];
    const Satellite& satellite = satellites_[index];
    const seats::SatelliteState& state = states_[index];
    const auto source = sources.find(name);
    const auto& held = satellite.holdings;
    const auto raw = std::count_if(held.begin(), held.end(), [](const Datum* datum) { return !datum->analysed_s; });
    const auto kept = std::count_if(held.begin(), held.end(), [](const Datum* datum) { return datum->keep; });
    const Number used_mb = UsedMb(index);
    satellites.Append(Json::Object(
        {{"id", name},
         {"name", satellite.name},
         {"plane", satellite.plane},
         {"slot", satellite.slot},
         {"source", source == sources.end() ? std::string(seats::WordOf(seats::Source::kSimulation)) : source->second},
         {"alive", !IsDead(name)},
         {"latitude_deg", state.latitude_deg},
         {"longitude_deg", state.longitude_deg},
         {"altitude_km", state.altitude_km},
         {"position_ecef_m", Json(Json::List(state.position_ecef_m.begin(), state.position_ecef_m.end()))},
         {"sunlit", state.sunlit},
         {"battery_pct", RoundToDigits(100 * state.battery_soc, 1)},
         {"generation_w", state.generation_w},
         {"load_w", satellite.load_w},
         {"computing", AnalysisOn(index) != nullptr},
         {"compute_share", RoundToDigits(satellite.busy_share, 3)},
         {"storage_used_mb", used_mb.IsWhole() ? used_mb : Number(RoundToDigits(used_mb, 1))},
         {"storage_capacity_mb", models_.resource->CapacityOf(name).storage_mb},
         {"raw", static_cast<std::int64_t>(raw)},
         {"kept", static_cast<std::int64_t>(kept)},
         {"held", held.size()}}));
  }

  Json links = Json::Array();
  for (const seats::LinkState& link : links_) {
    const bool active = std::any_of(transfers_.begin(), transfers_.end(), [&](const Transfer& transfer) {
      return transfer.active &&
             ((transfer.from == link.a && transfer.to == link.b) || (transfer.from == link.b && transfer.to == link.a));
    });
    Json record = link.ToRecord();
    record.Set("active", active);
    links.Append(std::move(record));
  }

  Json rings = Json::Array();
  std::set<std::int64_t> drawn;
  for (const mission_simulation::Member& member : members_) {
    if (!drawn.insert(member.plane).second) continue;
    Json points = Json::Array();
    for (const auto& point : mission_simulation::RingPoints(member.orbit, configuration_.scenario.epoch_unix_s, time_s_))
      points.Append(Json(Json::List(point.begin(), point.end())));
    rings.Append(Json::Object({{"plane", member.plane}, {"points", std::move(points)}}));
  }

  const auto counted = [&](const std::string& what) {
    const std::int64_t* const count = counts_.Find(what);
    return count ? *count : 0;
  };
  Json functions = Json::Object();
  for (const std::string_view word : seats::Spelling<seats::OperatingFunction>::kWords)
    functions.Set(std::string(word), counted("function." + std::string(word)));
  const auto lost = std::count_if(data_.begin(), data_.end(), [](const auto& datum) { return datum->lost; });
  const auto waiting =
      std::count_if(data_.begin(), data_.end(), [](const auto& datum) { return !datum->analysed_s && !datum->lost; });

  std::vector<const Datum*> by_age;
  by_age.reserve(data_.size());
  for (const auto& datum : data_) by_age.push_back(datum.get());
  std::stable_sort(by_age.begin(), by_age.end(), [](const Datum* a, const Datum* b) { return a->created_s < b->created_s; });
  Json newest_data = Json::Array();
  for (std::size_t at = by_age.size(); at > FirstOfLast(by_age.size(), data); --at) {
    const Datum& datum = *by_age[at - 1];
    newest_data.Append(Json::Object({{"id", datum.id},
                                     {"origin", datum.origin},
                                     {"target_id", datum.target_id},
                                     {"state", StateOf(datum)},
                                     {"holders", Written(datum.holders)},
                                     {"created_s", datum.created_s},
                                     {"analysed_s", OrNull(datum.analysed_s)},
                                     {"delivered_s", OrNull(datum.delivered_s)},
                                     {"station", TextOrNull(datum.station)},
                                     {"size_mb", datum.size_mb}}));
  }

  Json transfers = Json::Array();
  for (std::size_t at = 0; at < std::min(transfers_.size(), kTransfersShown); ++at) {
    const Transfer& transfer = transfers_[at];
    const Number remaining_mb = transfer.remaining_mb > 0 ? transfer.remaining_mb : Number(0.0);
    transfers.Append(
        Json::Object({{"data_id", transfer.datum->id},
                      {"from", transfer.from},
                      {"to", transfer.to},
                      {"kind", WordOf(transfer.kind)},
                      {"remaining_mb", remaining_mb.IsWhole() ? remaining_mb : Number(RoundToDigits(remaining_mb, 1))},
                      {"active", transfer.active}}));
  }

  Json faults = Json::Array();
  for (const Fault& fault : faults_) faults.Append(fault.ToRecord());
  Json newest_events = Json::Array();
  for (std::size_t at = events_.size(); at > FirstOfLast(events_.size(), events); --at)
    newest_events.Append(events_[at - 1].ToRecord());

  return Json::Object({{"run", Json::Object({{"id", run_id_},
                                             {"sim_time_s", time_s_},
                                             {"utc", Utc(time_s_)},
                                             {"step_s", step_s_},
                                             {"duration_s", duration_s_},
                                             {"sequence", sequence_},
                                             {"finished", Finished()},
                                             {"scenario", document_.At("scenario")},
                                             {"models", document_.At("models")}})},
                       {"constellation", document_.At("constellation")},
                       {"satellites", std::move(satellites)},
                       {"links", std::move(links)},
                       {"stations", document_.At("stations")},
                       {"targets", document_.At("targets")},
                       {"rings", std::move(rings)},
                       {"mission", Json::Object({{"captured", counted("captured")},
                                                 {"analysed", counted("analysed")},
                                                 {"kept", counted("kept")},
                                                 {"rejected", counted("rejected")},
                                                 {"delivered", counted("delivered")},
                                                 {"lost", static_cast<std::int64_t>(lost)},
                                                 {"waiting", static_cast<std::int64_t>(waiting)},
                                                 {"in_transit", transfers_.size()},
                                                 {"rejected_commands", counted(std::string(CommandRejected::kType))},
                                                 {"functions", std::move(functions)}})},
                       {"data", std::move(newest_data)},
                       {"transfers", std::move(transfers)},
                       {"faults", std::move(faults)},
                       {"events", std::move(newest_events)},
                       {"event_total", event_total_}});
}

}  // namespace aerodt::solutions::satellite::verification
