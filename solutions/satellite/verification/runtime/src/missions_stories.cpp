// The four stories: what each has on board when it starts, when it is told, and its checks.
#include <algorithm>
#include <array>
#include <cstdio>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/satellite/verification/missions.hpp"

namespace aerodt::solutions::satellite::verification {
namespace {

using foundation::numeric::MinOf;

constexpr std::size_t kCopiesWanted = 2;
constexpr std::size_t kWaitingData = 3;  // n2

const std::string kA{mission_simulation::ClusterFunctions::kImaging};
const std::string kB{mission_simulation::ClusterFunctions::kRelay};
const std::string kC{"SAT-C"};
const std::string kD{mission_simulation::ClusterFunctions::kDownlink};
const std::string kCutLink = kA + "|" + kB;

[[nodiscard]] std::string Seconds(double seconds) {
  std::array<char, 32> text{};
  const int length = std::snprintf(text.data(), text.size(), "%g s", seconds);
  return std::string(text.data(), static_cast<std::size_t>(length));
}

[[nodiscard]] std::string Count(std::int64_t count, std::string_view unit) { return std::to_string(count).append(unit); }

// 1 to 3 as "1~3번째", what is not in a row as "1, 3번째". Not of an empty list.
[[nodiscard]] std::string Ranks(const std::vector<std::size_t>& ranks) {
  bool in_a_row = ranks.size() > 1;
  for (std::size_t at = 1; at < ranks.size(); ++at) in_a_row = in_a_row && ranks[at] == ranks[at - 1] + 1;
  std::string text;
  if (in_a_row) {
    text = std::to_string(ranks.front()) + "~" + std::to_string(ranks.back());
  } else {
    for (const std::size_t rank : ranks) text += (text.empty() ? "" : ", ") + std::to_string(rank);
  }
  return text + "번째";
}

[[nodiscard]] bool Held(const Datum& datum, const std::string& satellite) {
  return std::find(datum.holders.begin(), datum.holders.end(), satellite) != datum.holders.end();
}

struct Landing {
  double time_s{};
  const DataDelivered* told{};
};

// The first time a datum reached the ground, nothing when it has not.
[[nodiscard]] std::optional<Landing> LandingOf(const Run& run, const Datum* datum) {
  if (!datum) return std::nullopt;
  for (const Event& event : run.Events()) {
    const auto* const delivered = std::get_if<DataDelivered>(&event.detail);
    if (delivered && delivered->data == datum->id) return Landing{event.time_s, delivered};
  }
  return std::nullopt;
}

[[nodiscard]] MissionCheck HashCheck(const std::optional<Landing>& landing, const Datum* datum) {
  if (!landing) return {"해시 일치", false, "지상 미전달", std::nullopt};
  const bool match = landing->told->hash_match;
  return {"해시 일치", match, "sha256 " + datum->hash.substr(0, 8) + (match ? " 일치" : " 불일치"), std::nullopt};
}

[[nodiscard]] std::optional<double> AgeWhenDelivered(const Datum* datum) {
  if (!datum || !datum->delivered_s) return std::nullopt;
  return *datum->delivered_s - datum->created_s;
}

class BasicFlow final : public Mission {
 public:
  using Mission::Mission;

  [[nodiscard]] MissionJudgement Judge() const override {
    const Datum* const image = Image();
    const auto landing = LandingOf(Shown(), image);
    std::string arrived = image ? "미도착" : "영상 없음";
    if (landing) arrived = StationName(landing->told->station) + " 수신";
    const std::vector<std::string> copies = image ? CopiesOf(*image) : std::vector<std::string>();
    MissionJudgement judged;
    judged.checks = {{"결과가 지상국에 도착", landing.has_value(), arrived, std::nullopt},
                     {"사본 2개 이상 유지", copies.size() >= kCopiesWanted,
                      "사본 " + Count(std::ssize(copies), "개") + (copies.empty() ? "" : ", " + Named(copies)), std::nullopt},
                     HashCheck(landing, image)};
    judged.duration_s = AgeWhenDelivered(image);
    return judged;
  }

 protected:
  [[nodiscard]] bool Follow() override {
    const Datum* const image = Image();
    return image && image->delivered_s && CopiesOf(*image).size() >= kCopiesWanted;
  }

 private:
  [[nodiscard]] const Datum* Image() const {
    for (const auto& datum : Shown().Data()) {
      if (datum->origin == kA && datum->target_id == Area() && datum->scene) return datum.get();
    }
    return nullptr;
  }
  [[nodiscard]] std::string StationName(const std::string& id) const {
    for (const auto& station : Shown().Configured().stations) {
      if (station.id == id) return station.name;
    }
    return id;
  }
};

class UrgentFirst final : public Mission {
 public:
  using Mission::Mission;

  [[nodiscard]] MissionJudgement Judge() const override {
    const Run& run = Shown();
    const Datum* const alert = Alert();
    // What of the alert and the waiting data came down, in that order.
    std::optional<std::size_t> alert_rank;
    std::vector<std::pair<std::string, std::size_t>> landed;
    std::size_t rank = 0;
    for (const Event& event : run.Events()) {
      const auto* const delivered = std::get_if<DataDelivered>(&event.detail);
      if (!delivered) continue;
      if (alert && delivered->data == alert->id) {
        alert_rank = ++rank;
      } else if (std::find(waiting_.begin(), waiting_.end(), delivered->data) != waiting_.end()) {
        landed.emplace_back(delivered->data, ++rank);
      }
    }
    std::vector<std::size_t> ranks;  // in the order the data were put on board
    for (const std::string& id : waiting_) {
      for (const auto& [data, at] : landed) {
        if (data == id) ranks.push_back(at);
      }
    }
    std::string said = "경보 미전달";
    if (alert_rank) {
      said = "경보 " + std::to_string(*alert_rank) + "번째";
      if (!ranks.empty()) said += ", 일반 " + Ranks(ranks);
      if (ranks.size() < waiting_.size()) said += ", 일반 " + std::to_string(waiting_.size() - ranks.size()) + "건 미전달";
    }
    const bool first = alert_rank && std::all_of(ranks.begin(), ranks.end(), [&](std::size_t at) { return *alert_rank < at; });
    const Datum* const image = alert ? run.FindDatum(alert->source) : nullptr;
    const bool kept = image && Held(*image, kA) && !run.IsDead(kA);
    std::string where = "영상 없음";
    if (image) where = "원본 " + run.NameOf(kA) + (kept ? " 보관" : "에 없음");
    MissionJudgement judged;
    judged.checks = {{"경보가 일반 데이터보다 먼저 도착", first, said, std::nullopt},
                     {"영상 원본은 궤도에 보관", kept, where, std::nullopt}};
    judged.duration_s = AgeWhenDelivered(alert);
    return judged;
  }

 protected:
  void Seed() override {
    for (std::size_t count = 0; count < kWaitingData; ++count) waiting_.push_back(SeedDatum({kD}, "SEEDED", false, kA));
  }
  [[nodiscard]] bool Follow() override {
    const Datum* const alert = Alert();
    return alert && alert->delivered_s && std::all_of(waiting_.begin(), waiting_.end(), [&](const std::string& id) {
             return Shown().FindDatum(id)->delivered_s.has_value();
           });
  }

 private:
  [[nodiscard]] const Datum* Alert() const {
    for (const auto& datum : Shown().Data()) {
      if (!datum->source.empty()) return datum.get();
    }
    return nullptr;
  }

  std::vector<std::string> waiting_;
};

class LinkCut final : public Mission {
 public:
  using Mission::Mission;

  [[nodiscard]] MissionJudgement Judge() const override {
    const Run& run = Shown();
    const Datum& datum = *run.FindDatum(datum_);
    const std::optional<double> cut_s = Planned(FaultKind::kLink, kCutLink);
    const std::int64_t lost = LostData();
    const bool held = Held(datum, kA);
    std::optional<double> arrived_s;  // first of it on the satellite that talks to the ground
    const auto note = [&](double time_s, const std::string& data, const std::string& target) {
      if (data == datum_ && target == kD) arrived_s = arrived_s ? MinOf(*arrived_s, time_s) : time_s;
    };
    for (const Event& event : run.Events()) {
      if (const auto* const copied = std::get_if<DataReplicated>(&event.detail))
        note(event.time_s, copied->data, copied->target);
      if (const auto* const moved = std::get_if<DataForwarded>(&event.detail)) note(event.time_s, moved->data, moved->target);
    }
    const auto landing = LandingOf(run, &datum);
    MissionJudgement judged;
    if (cut_s && arrived_s) judged.recovery_s = *arrived_s - *cut_s;
    if (cut_s && landing) judged.duration_s = landing->time_s - *cut_s;
    judged.checks = {{"원본 손실 없음", held && lost == 0,
                      "원본 " + run.NameOf(kA) + (held ? " 보관, 손실 " : "에 없음, 손실 ") + Count(lost, "건"), std::nullopt},
                     {"우회 전송 30 s 이내 (목표)", judged.recovery_s && *judged.recovery_s <= kReroutedWithinS,
                      judged.recovery_s ? Seconds(*judged.recovery_s) : "미도착", "30 s 이내"},
                     HashCheck(landing, &datum)};
    return judged;
  }

 protected:
  void Seed() override {
    datum_ = SeedDatum({kA}, Area());
    PlanFault(kCutAfterS, FaultKind::kLink, kCutLink, kCutS);
  }
  [[nodiscard]] bool Follow() override { return Shown().FindDatum(datum_)->delivered_s.has_value(); }

 private:
  std::string datum_;
};

class NodeFailure final : public Mission {
 public:
  using Mission::Mission;

  [[nodiscard]] MissionJudgement Judge() const override {
    const Run& run = Shown();
    const double failed_s = Planned(FaultKind::kNode, kB).value();  // it fails where the story starts
    const std::vector<std::string> copies = CopiesOf(*run.FindDatum(original_));
    const std::int64_t lost = LostData();
    std::int64_t analysed = 0;
    std::int64_t landed = 0;
    for (const Event& event : run.Events()) {
      if (!(event.time_s > failed_s)) continue;
      if (std::holds_alternative<DataAnalysed>(event.detail)) ++analysed;
      if (std::holds_alternative<DataDelivered>(event.detail)) ++landed;
    }
    MissionJudgement judged;
    if (recovered_s_) judged.recovery_s = *recovered_s_ - failed_s;
    if (ToldS()) judged.duration_s = *ToldS() - failed_s;
    judged.checks = {
        {"사본 2개 회복", recovered_s_ && copies.size() >= kCopiesWanted,
         "사본 " + Count(std::ssize(copies), "개") + (copies.empty() ? "" : ", " + Named(copies)), std::nullopt},
        {"장애에서 재구성까지 60 s 이내 (목표)", judged.recovery_s && *judged.recovery_s <= kRestoredWithinS,
         judged.recovery_s ? Seconds(*judged.recovery_s) : "미회복", "60 s 이내"},
        {"작업 중단 없음", lost == 0 && analysed + landed > 0,
         "손실 " + Count(lost, "건") + ", 장애 뒤 분석 " + Count(analysed, "건") + ", 지상 전달 " + Count(landed, "건"),
         std::nullopt}};
    return judged;
  }

 protected:
  void Seed() override {
    original_ = SeedDatum({kA, kB, kC}, Area(), true);
    waiting_ = SeedDatum({kD}, "SEEDED", false, kA);
    PlanFault(0.0, FaultKind::kNode, kB, kDownS);
    PlanRestart(kRestartAfterS, kB, false);
  }
  [[nodiscard]] bool Follow() override {
    const Run& run = Shown();
    if (!recovered_s_ && CopiesOf(*run.FindDatum(original_)).size() >= kCopiesWanted) recovered_s_ = run.TimeS();
    return recovered_s_ && Planned(std::nullopt, kB) && run.FindDatum(waiting_)->delivered_s;
  }

 private:
  std::string original_;
  std::string waiting_;
  std::optional<double> recovered_s_;
};

}  // namespace

std::unique_ptr<Mission> Mission::Begin(Story story, std::shared_ptr<Run> run, double start_s, std::string area) {
  std::unique_ptr<Mission> mission;
  switch (story) {
    case Story::kBasicFlow:
      mission = std::make_unique<BasicFlow>(story, std::move(run), start_s, std::move(area));
      break;
    case Story::kUrgentFirst:
      mission = std::make_unique<UrgentFirst>(story, std::move(run), start_s, std::move(area));
      break;
    case Story::kLinkCut:
      mission = std::make_unique<LinkCut>(story, std::move(run), start_s, std::move(area));
      break;
    case Story::kNodeFailure:
      mission = std::make_unique<NodeFailure>(story, std::move(run), start_s, std::move(area));
      break;
  }
  mission->Seed();
  mission->Measure();
  mission->CarryOutPlan();
  return mission;
}

}  // namespace aerodt::solutions::satellite::verification
