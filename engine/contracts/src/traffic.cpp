#include "aerodt/engine/contracts/traffic.hpp"

#include <array>
#include <stdexcept>
#include <utility>

namespace aerodt::engine::contracts {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::TextOrNull;

constexpr std::array<std::pair<TrafficAction, std::string_view>, 6> kActionNames{{
    {TrafficAction::kMonitor, "monitor"},
    {TrafficAction::kYield, "yield"},
    {TrafficAction::kWaitClear, "wait_clear"},
    {TrafficAction::kAvoidRight, "avoid_right"},
    {TrafficAction::kSlow, "slow"},
    {TrafficAction::kRecover, "recover"},
}};

}  // namespace

std::string_view NameOf(ArrivalSequencePolicy policy) {
  switch (policy) {
    case ArrivalSequencePolicy::kBalanced: return "balanced";
    case ArrivalSequencePolicy::kReserve: return "reserve";
    case ArrivalSequencePolicy::kEta: return "eta";
  }
  return "";
}

ArrivalSequencePolicy ArrivalSequencePolicyOf(std::string_view name) {
  for (const auto policy : {ArrivalSequencePolicy::kBalanced, ArrivalSequencePolicy::kReserve, ArrivalSequencePolicy::kEta}) {
    if (NameOf(policy) == name) return policy;
  }
  throw std::invalid_argument("unsupported arrival_sequence_policy: " + std::string(name));
}

std::string_view NameOf(GroupWarning warning) {
  switch (warning) {
    case GroupWarning::kNone: return "";
    case GroupWarning::kReserve: return "reserve";
    case GroupWarning::kCritical: return "critical";
  }
  return "";
}

std::string_view TextOf(GroupWarning warning) {
  switch (warning) {
    case GroupWarning::kNone: return "";
    case GroupWarning::kReserve: return "현재 가능한 모든 순서에서 한 편 이상 예비 잔량 미달 예상";
    case GroupWarning::kCritical: return "현재 가능한 모든 순서에서 한 편 이상 위험 잔량 미달 예상";
  }
  return "";
}

Json ArrivalForecast::ToRecord() const {
  return Json::Object({{"policy", NameOf(policy)},
                       {"order", order},
                       {"expected_wait_s", expected_wait_s},
                       {"group_warning", TextOrNull(TextOf(group_warning))},
                       {"group_warning_level", TextOrNull(NameOf(group_warning))},
                       {"touchdown_soc_pct", OrNull(touchdown_soc_pct)},
                       {"direct_touchdown_soc_pct", OrNull(direct_touchdown_soc_pct)},
                       {"touchdown_shortfall_pct", OrNull(touchdown_shortfall_pct)},
                       {"reserve_soc_pct", OrNull(reserve_soc_pct)},
                       {"critical_soc_pct", OrNull(critical_soc_pct)},
                       {"expected_touchdown_s", expected_touchdown_s},
                       {"pad_vacate_s", pad_vacate_s},
                       {"reason", reason}});
}

std::string_view NameOf(TrafficAction action) {
  for (const auto& [known, name] : kActionNames) {
    if (known == action) return name;
  }
  return "";
}

TrafficAction TrafficActionOf(std::string_view name) {
  for (const auto& [action, known] : kActionNames) {
    if (known == name) return action;
  }
  throw std::invalid_argument("unknown traffic action '" + std::string(name) + "'");
}

TrafficOrder TrafficOrder::FromRecord(const Json& record) {
  return {.fato = record.At("fato").AsText(),
          .own_order = record.At("own_order").AsInteger(),
          .other_order = record.At("other_order").AsInteger()};
}

Json TrafficOrder::ToRecord() const {
  return Json::Object({{"fato", fato}, {"own_order", own_order}, {"other_order", other_order}});
}

TrafficCommand TrafficCommand::FromRecord(const Json& record) {
  TrafficCommand command;
  command.action = TrafficActionOf(record.At("action").AsText());
  command.right_m = record.RealIf("right_m");
  command.speed_factor = record.RealIf("speed_factor");
  command.traffic_id = record.TextIf("traffic_id");
  command.cpa_s = record.RealIf("cpa_s");
  command.miss_m = record.RealIf("miss_m");
  command.observed_s = record.At("observed_s").AsReal();
  command.reason = record.TextIf("reason");
  if (const Json* const order = record.Find("traffic_order"); order && !order->IsNull()) {
    command.traffic_order = TrafficOrder::FromRecord(*order);
  }
  return command;
}

Json TrafficCommand::ToRecord() const {
  Json record = Json::Object({{"action", NameOf(action)}});
  if (right_m) record.Set("right_m", *right_m);
  if (speed_factor) record.Set("speed_factor", *speed_factor);
  if (traffic_id) record.Set("traffic_id", *traffic_id);
  if (cpa_s) record.Set("cpa_s", *cpa_s);
  if (miss_m) record.Set("miss_m", *miss_m);
  record.Set("observed_s", observed_s);
  if (reason) record.Set("reason", *reason);
  if (traffic_order) record.Set("traffic_order", traffic_order->ToRecord());
  return record;
}

std::string_view NameOf(ArrivalEnergyLevel level) {
  switch (level) {
    case ArrivalEnergyLevel::kNormal: return "normal";
    case ArrivalEnergyLevel::kReserve: return "reserve";
    case ArrivalEnergyLevel::kCritical: return "critical";
  }
  return "";
}

ArrivalReadback ArrivalReadback::FromRecord(const Json& record) {
  ArrivalReadback readback;
  readback.fato = record.TextIf("fato").value_or("");
  readback.order = record.IntegerIf("order").value_or(0);
  readback.reported_s = record.RealIf("reported_s").value_or(0.0);
  readback.expected_wait_s = record.RealIf("expected_wait_s");
  readback.touchdown_soc_pct = record.RealIf("touchdown_soc_pct");
  readback.reserve_soc_pct = record.RealIf("reserve_soc_pct");
  readback.critical_soc_pct = record.RealIf("critical_soc_pct");
  if (const auto name = record.TextIf("level")) {
    readback.level = ArrivalEnergyLevel::kNormal;
    for (const ArrivalEnergyLevel level : {ArrivalEnergyLevel::kReserve, ArrivalEnergyLevel::kCritical}) {
      if (NameOf(level) == *name) readback.level = level;
    }
  }
  readback.reason = record.TextIf("reason").value_or("");
  readback.reserve_hold_budget_s = record.RealIf("reserve_hold_budget_s");
  readback.critical_hold_budget_s = record.RealIf("critical_hold_budget_s");
  return readback;
}

Json ArrivalReadback::ToRecord() const {
  return Json::Object({{"fato", TextOrNull(fato)},
                       {"order", order},
                       {"reported_s", reported_s},
                       {"expected_wait_s", OrNull(expected_wait_s)},
                       {"touchdown_soc_pct", OrNull(touchdown_soc_pct)},
                       {"reserve_soc_pct", OrNull(reserve_soc_pct)},
                       {"critical_soc_pct", OrNull(critical_soc_pct)},
                       {"level", level ? Json(NameOf(*level)) : Json(nullptr)},
                       {"reason", reason},
                       {"reserve_hold_budget_s", OrNull(reserve_hold_budget_s)},
                       {"critical_hold_budget_s", OrNull(critical_hold_budget_s)}});
}

Json PilotInstruction::ToRecord() const {
  Json record = traffic ? traffic->ToRecord() : Json::Object();
  if (arrival_readback) record.Set("arrival_readback", arrival_readback->ToRecord());
  return record;
}

Json DepartureBlocker::ToRecord() const {
  return Json::Object({{"flight_id", flight_id}, {"aircraft_id", aircraft_id}, {"operation", operation}, {"reason", reason}});
}

}  // namespace aerodt::engine::contracts
