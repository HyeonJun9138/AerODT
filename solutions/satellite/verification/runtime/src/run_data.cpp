// The data of a run: making, holding and releasing them, their analyses and transfers, and the
// commands that ask for these.
#include <algorithm>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/satellite/verification/run.hpp"

namespace aerodt::solutions::satellite::verification {
namespace {

using foundation::numeric::CompensatedSum;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::Number;

[[nodiscard]] bool Contains(const std::vector<std::string>& names, const std::string& name) {
  return std::find(names.begin(), names.end(), name) != names.end();
}

}  // namespace

// ---- data and storage

std::string Datum::Digest() const {
  const Json content = Json::Object({{"origin", origin},
                                     {"target_id", target_id},
                                     {"created_s", created_s},
                                     {"size_mb", size_mb},
                                     {"scene", scene ? scene->ToRecord() : Json()},
                                     {"source", source.empty() ? Json() : Json(source)}});
  return foundation::hash::Sha256Hex(content.Dump({.sort_keys = true, .compact = true}));
}

bool Run::Holds(std::size_t satellite, const Datum& datum) const {
  const auto& holdings = satellites_[satellite].holdings;
  return std::find(holdings.begin(), holdings.end(), &datum) != holdings.end();
}

Number Run::UsedMb(std::size_t satellite) const {
  // The reference's sum: whole numbers stay whole until the first that is none.
  std::int64_t whole = 0;
  bool real = false;
  CompensatedSum total;
  for (const Datum* const datum : satellites_[satellite].holdings) {
    const Number& size_mb = datum->size_mb;
    if (!real && size_mb.IsWhole()) {
      whole += size_mb.Whole();
    } else if (!real) {
      real = true;
      total.Add(static_cast<double>(whole) + size_mb);
    } else if (size_mb.IsWhole()) {
      total.AddInteger(size_mb.Whole());
    } else {
      total.Add(size_mb);
    }
  }
  return real ? Number(total.Value()) : Number(whole);
}

Number Run::UsedMb(const std::string& satellite) const { return UsedMb(IndexOf(satellite)); }

Number Run::FreeMb(std::size_t satellite) const {
  const Number capacity_mb = models_.resource->CapacityOf(order_[satellite]).storage_mb;
  const Number used_mb = UsedMb(satellite);
  if (capacity_mb.IsWhole() && used_mb.IsWhole()) return capacity_mb.Whole() - used_mb.Whole();
  return capacity_mb.Real() - used_mb.Real();
}

const Datum* Run::FindDatum(const std::string& id) const {
  const auto found = datum_by_id_.find(id);
  return found == datum_by_id_.end() ? nullptr : found->second;
}

Datum& Run::NewDatum(const std::string& origin, const std::string& target_id, Number size_mb,
                     std::optional<seats::SceneDescription> scene, double created_s, seats::Priority priority,
                     const std::string& source) {
  auto datum = std::make_unique<Datum>();
  std::string number = std::to_string(data_.size() + 1);
  if (number.size() < 5) number.insert(0, 5 - number.size(), '0');
  datum->id = "D-" + number;
  datum->origin = origin;
  datum->target_id = target_id;
  datum->created_s = created_s;
  datum->size_mb = size_mb;
  datum->scene = std::move(scene);
  datum->priority = priority;
  datum->source = source;
  datum->hash = datum->Digest();
  datum_by_id_.emplace(datum->id, datum.get());
  data_.push_back(std::move(datum));
  return *data_.back();
}

void Run::Capture(const seats::Scene& scene) {
  const std::size_t satellite = IndexOf(scene.satellite_id);
  Datum& datum =
      NewDatum(scene.satellite_id, scene.target_id, scene.size_mb, scene.description, scene.time_s, seats::Priority::kNormal);
  Count("captured");
  if (FreeMb(satellite) < datum.size_mb) {
    datum.lost = true;
    ++samples_.overflows;
    Record(StorageOverflow{scene.satellite_id, datum.id, "capture"});
    return;
  }
  Hold(satellite, datum);
  Record(DataCaptured{scene.satellite_id, datum.id, scene.target_id});
}

std::string Run::Seed(const std::vector<std::string>& holders, std::optional<double> size_mb, const std::string& target_id,
                      std::string_view priority_word, bool delivered, std::optional<std::string> origin) {
  if (!origin && !holders.empty()) origin = holders.front();
  const std::set<std::string> distinct(holders.begin(), holders.end());
  if (holders.empty() || distinct.size() != holders.size() || !IsSatellite(*origin) ||
      !std::all_of(holders.begin(), holders.end(), [&](const std::string& holder) { return IsSatellite(holder); })) {
    throw std::invalid_argument("데이터를 둘 위성이 올바르지 않습니다.");
  }
  if (!size_mb || !(*size_mb > 0 && *size_mb <= 1e6)) throw std::invalid_argument("데이터 크기: 0보다 큰 MB여야 합니다.");
  const auto priority = seats::Meaning<seats::Priority>(priority_word);
  if (!priority) throw std::invalid_argument("우선순위: urgent 또는 normal이어야 합니다.");
  for (const std::string& holder : holders) {
    if (FreeMb(IndexOf(holder)) < *size_mb) throw std::invalid_argument("저장 공간이 모자랍니다.");
  }
  Datum& datum = NewDatum(*origin, target_id, *size_mb, std::nullopt, time_s_, *priority);
  datum.analysed_s = time_s_;
  datum.analysed_by = *origin;
  datum.keep = true;
  if (delivered) datum.delivered_s = time_s_;
  for (const std::string& holder : holders) Hold(IndexOf(holder), datum);
  Record(DataSeeded{datum.id, holders, datum.size_mb, *priority, delivered});
  return datum.id;
}

void Run::RaiseAlert(std::size_t satellite, const Datum& scene, seats::Priority priority) {
  // An event found in a scene: a small datum of its own, held where the scene was analysed.
  const std::string& name = order_[satellite];
  Datum& datum = NewDatum(name, scene.target_id, kAlertMb, std::nullopt, time_s_, priority, scene.id);
  datum.analysed_s = time_s_;
  datum.analysed_by = name;
  datum.keep = true;
  if (FreeMb(satellite) < datum.size_mb) {
    datum.lost = true;
    ++samples_.overflows;
    Record(StorageOverflow{name, datum.id, "alert"});
    return;
  }
  Hold(satellite, datum);
  Record(DataAlert{name, datum.id, scene.id, priority});
}

void Run::Hold(std::size_t satellite, Datum& datum) {
  satellites_[satellite].holdings.push_back(&datum);
  datum.holders.push_back(order_[satellite]);
}

void Run::Release(std::size_t satellite, Datum& datum) {
  auto& holdings = satellites_[satellite].holdings;
  if (const auto held = std::find(holdings.begin(), holdings.end(), &datum); held != holdings.end()) {
    holdings.erase(held);
    datum.holders.erase(std::find(datum.holders.begin(), datum.holders.end(), order_[satellite]));
  }
  const bool worthless = datum.analysed_s && !datum.keep;
  if (!datum.holders.empty() || datum.delivered_s || worthless || datum.lost) return;
  datum.lost = true;
  Record(DataLost{order_[satellite], datum.id});
}

// ---- analyses and transfers

const Run::Analysis* Run::AnalysisOn(std::size_t satellite) const {
  const auto found =
      std::find_if(analyses_.begin(), analyses_.end(), [&](const Analysis& job) { return job.satellite == satellite; });
  return found == analyses_.end() ? nullptr : &*found;
}

void Run::FinishAnalysis(std::size_t satellite, Datum& datum, const seats::Verdict& verdict, seats::Source source) {
  datum.analysed_s = time_s_;
  datum.analysed_by = order_[satellite];
  datum.keep = verdict.keep;
  datum.verdict = Datum::Analysed{verdict.cloud_fraction, verdict.objects, source};
  Count("analysed");
  Count(datum.keep ? "kept" : "rejected");
  Record(DataAnalysed{order_[satellite], datum.id, datum.keep, source});
  if (verdict.alert) RaiseAlert(satellite, datum, *verdict.alert);
}

void Run::AdvanceAnalyses(const std::vector<bool>& dead) {
  for (std::size_t at = 0; at < analyses_.size();) {
    Analysis& job = analyses_[at];
    if (dead[job.satellite] || satellites_[job.satellite].battery_soc < kLowBattery) {
      ++at;
      continue;
    }
    const bool held = Holds(job.satellite, *job.datum);
    if (held) job.remaining_s -= step_s_;
    if (held && !(job.remaining_s <= 0)) {
      ++at;
      continue;
    }
    const Analysis over = std::move(job);
    analyses_.erase(analyses_.begin() + static_cast<std::ptrdiff_t>(at));
    if (held) FinishAnalysis(over.satellite, *over.datum, *over.command.verdict, seats::Source::kSimulation);
  }
}

void Run::AdvanceTransfers() {
  const double timeout_s = configuration_.parameters.mission.transfer_timeout_s;
  std::vector<Transfer> under_way = std::move(transfers_);
  transfers_.clear();
  std::vector<std::pair<std::string, std::string>> busy;
  // Urgent data first; the sort is stable, so otherwise in the order asked.
  std::stable_sort(under_way.begin(), under_way.end(),
                   [](const Transfer& a, const Transfer& b) { return a.datum->priority < b.datum->priority; });
  for (Transfer& transfer : under_way) {
    transfer.active = false;
    const std::size_t source = IndexOf(transfer.from);
    if (!Holds(source, *transfer.datum)) continue;  // released while under way
    const seats::LinkState* const link = LinkBetween(source, transfer.to);
    if (!link || !link->available) {
      transfer.waited_s += step_s_;
      // A link cut by a fault does not come back as the orbit turns: the sender hears at
      // once, still holding what it sent, and may go round it.
      if (transfer.waited_s > timeout_s || (link && link->fault)) {
        Record(TransferAborted{transfer.datum->id, transfer.from, transfer.to});
        TellAborted(source, transfer);
        continue;
      }
      transfers_.push_back(std::move(transfer));
      continue;
    }
    std::pair<std::string, std::string> pair = std::minmax(transfer.from, transfer.to);
    if (std::find(busy.begin(), busy.end(), pair) != busy.end()) {
      transfers_.push_back(std::move(transfer));  // one transfer at a time on a link
      continue;
    }
    busy.push_back(std::move(pair));
    transfer.active = true;
    transfer.waited_s = 0.0;
    const double carried_mb = models_.mission_execution->TransferMegabytes(*link, step_s_);
    carried_mb_[static_cast<std::size_t>(link->kind)] += MinOf(carried_mb, MaxOf(0.0, transfer.remaining_mb));
    transfer.remaining_mb = transfer.remaining_mb - carried_mb;
    if (transfer.remaining_mb > 0) {
      transfers_.push_back(std::move(transfer));
      continue;
    }
    Arrive(transfer);
  }
}

void Run::Arrive(const Transfer& transfer) {
  const std::size_t source = IndexOf(transfer.from);
  Datum& datum = *transfer.datum;
  if (IsStation(transfer.to)) {
    if (!datum.delivered_s) {
      datum.delivered_s = time_s_;
      datum.station = transfer.to;
      Count("delivered");
      Record(DataDelivered{datum.id, transfer.to, transfer.from, RoundToDigits(time_s_ - datum.created_s, 1),
                           datum.Digest() == datum.hash});
    } else {
      Record(DataDuplicate{datum.id, transfer.to, transfer.from});
    }
    Release(source, datum);
    return;
  }
  if (Contains(datum.holders, transfer.to)) {
    if (transfer.kind == Transfer::Kind::kMove) Release(source, datum);
    return;
  }
  const std::size_t target = IndexOf(transfer.to);
  if (FreeMb(target) < datum.size_mb) {
    ++samples_.overflows;
    Record(StorageOverflow{transfer.to, datum.id, "transfer"});
    TellAborted(source, transfer);
    return;
  }
  Hold(target, datum);
  if (transfer.kind == Transfer::Kind::kMove) {
    // Custody passes on: the receiver holds it before the sender lets go.
    Release(source, datum);
    Record(DataForwarded{datum.id, transfer.from, transfer.to});
  } else {
    Record(DataReplicated{datum.id, transfer.from, transfer.to});
  }
}

// ---- commands

CommandOutcome Run::Apply(const std::string& satellite, const Delivery& delivery) {
  if (!delivery.source || !delivery.commands) return {.readable = false, .accepted = {}, .rejected = {}};
  if (delivery.commands->empty()) return {};
  return Apply(IndexOf(satellite), *delivery.commands, *delivery.source);
}

CommandOutcome Run::Apply(std::size_t satellite, const std::vector<seats::Command>& commands, seats::Source source) {
  CommandOutcome outcome;
  for (std::size_t index = 0; index < std::min(commands.size(), kCommandsAtOnce); ++index) {
    const seats::Command& command = commands[index];
    if (const auto refusal = CarryOut(satellite, command, source)) {
      // What was written in Python by hand has a name of its own; a command made here is called by its kind.
      const Json name = command.defect || !command.name.IsNull() ? command.name : Json(seats::WordOf(command.kind));
      outcome.rejected.push_back({index, name, *refusal});
      Record(CommandRejected{order_[satellite], source, *refusal, name});
      continue;
    }
    outcome.accepted.push_back(index);
    Count("function." + std::string(command.function ? seats::WordOf(*command.function) : "unattributed"));
  }
  return outcome;
}

std::optional<Refusal> Run::CarryOut(std::size_t satellite, const seats::Command& command, seats::Source source) {
  if (command.defect) {
    return *command.defect == seats::Command::Defect::kUnknownCommand ? Refusal::kUnknownCommand : Refusal::kMissingField;
  }
  const auto found = datum_by_id_.find(command.data_id);
  if (found == datum_by_id_.end() || !Holds(satellite, *found->second)) return Refusal::kNotHeld;
  Datum& datum = *found->second;
  switch (command.kind) {
    case seats::CommandKind::kAnalyse:
      return BeginAnalysis(satellite, datum, command, source);
    case seats::CommandKind::kDrop:
      Drop(satellite, datum);
      return std::nullopt;
    case seats::CommandKind::kReplicate:
    case seats::CommandKind::kSend:
      break;
  }
  return BeginTransfer(satellite, datum, command);
}

std::optional<Refusal> Run::BeginAnalysis(std::size_t satellite, Datum& datum, const seats::Command& command,
                                          seats::Source source) {
  if (datum.analysed_s ||
      std::any_of(analyses_.begin(), analyses_.end(), [&](const Analysis& job) { return job.datum == &datum; })) {
    return Refusal::kAlreadyAnalysed;
  }
  if (!command.verdict) return Refusal::kInvalidVerdict;
  if (source != seats::Source::kSimulation) {
    // The computing was done where the functions run; the verdict takes effect now.
    FinishAnalysis(satellite, datum, *command.verdict, source);
    return std::nullopt;
  }
  if (AnalysisOn(satellite)) return Refusal::kBusy;
  analyses_.push_back(
      {satellite, &datum, command, models_.mission_execution->AnalysisSeconds(order_[satellite], datum.size_mb)});
  return std::nullopt;
}

std::optional<Refusal> Run::BeginTransfer(std::size_t satellite, Datum& datum, const seats::Command& command) {
  const std::string& name = order_[satellite];
  const std::string& target = command.to;
  const bool copying = command.kind == seats::CommandKind::kReplicate;
  const auto on_the_way = [&](const auto& matches) {
    return std::any_of(transfers_.begin(), transfers_.end(), [&](const Transfer& transfer) {
      return transfer.datum == &datum && transfer.from == name && matches(transfer);
    });
  };
  if (on_the_way([](const Transfer& transfer) { return transfer.kind == Transfer::Kind::kMove; }))
    return Refusal::kAlreadyMoving;
  if (const Analysis* const job = AnalysisOn(satellite); job && job->datum == &datum) return Refusal::kAnalysing;
  const bool possible = IsSatellite(target) || (!copying && IsStation(target));
  if (!possible || target == name) return Refusal::kInvalidTarget;
  if (copying && Contains(datum.holders, target)) return Refusal::kAlreadyThere;
  const seats::LinkState* const link = LinkBetween(satellite, target);
  if (!link || !link->available) return Refusal::kNoLink;
  if (on_the_way([&](const Transfer& transfer) { return transfer.to == target; })) return Refusal::kAlreadyUnderWay;
  Transfer transfer;
  transfer.datum = &datum;
  transfer.from = name;
  transfer.to = target;
  transfer.remaining_mb = datum.size_mb;
  transfer.kind = copying ? Transfer::Kind::kCopy : Transfer::Kind::kMove;
  transfer.asked_s = time_s_;
  transfers_.push_back(std::move(transfer));
  return std::nullopt;
}

void Run::Drop(std::size_t satellite, Datum& datum) {
  std::erase_if(transfers_,
                [&](const Transfer& transfer) { return transfer.datum == &datum && transfer.from == order_[satellite]; });
  std::erase_if(analyses_, [&](const Analysis& job) { return job.satellite == satellite && job.datum == &datum; });
  Release(satellite, datum);
}

}  // namespace aerodt::solutions::satellite::verification
