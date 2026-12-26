#include "aerodt/models/electric_lab/design.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/electric_lab/library_layout.hpp"

namespace aerodt::models::electric_lab {

using foundation::records::Json;
using foundation::records::MissingField;

namespace {

constexpr std::array kNumbers{
    DesignNumber{"fin_ratio", NumberFor::kWing, &ElectricDesign::fin_ratio},
    DesignNumber{"dihedral_deg", NumberFor::kWing, &ElectricDesign::dihedral_deg},
    DesignNumber{"seats", NumberFor::kEveryAircraft, nullptr},
    DesignNumber{"mtow_kg", NumberFor::kEveryAircraft, &ElectricDesign::mtow_kg},
    DesignNumber{"length_m", NumberFor::kEveryAircraft, &ElectricDesign::length_m},
    DesignNumber{"width_m", NumberFor::kEveryAircraft, &ElectricDesign::width_m},
    DesignNumber{"span_m", NumberFor::kEveryAircraft, &ElectricDesign::span_m},
    DesignNumber{"area_m2", NumberFor::kEveryAircraft, &ElectricDesign::area_m2},
    DesignNumber{"diameter_m", NumberFor::kEveryAircraft, &ElectricDesign::diameter_m},
    DesignNumber{"motor_kw", NumberFor::kEveryAircraft, &ElectricDesign::motor_kw},
    DesignNumber{"battery_kwh", NumberFor::kEveryAircraft, &ElectricDesign::battery_kwh},
    DesignNumber{"cruise_mps", NumberFor::kEveryAircraft, &ElectricDesign::cruise_mps},
    DesignNumber{"wing_pct", NumberFor::kEveryAircraft, &ElectricDesign::wing_pct},
    DesignNumber{"wing_height", NumberFor::kWing, &ElectricDesign::wing_height},
    DesignNumber{"sweep_deg", NumberFor::kEveryAircraft, &ElectricDesign::sweep_deg},
    DesignNumber{"tail_ratio", NumberFor::kWing, &ElectricDesign::tail_ratio},
    DesignNumber{"cg_pct", NumberFor::kEveryAircraft, &ElectricDesign::cg_pct},
    DesignNumber{"incidence_deg", NumberFor::kWing, &ElectricDesign::incidence_deg},
    DesignNumber{"response", NumberFor::kController, &ElectricDesign::response},
    DesignNumber{"damping", NumberFor::kController, &ElectricDesign::damping},
    DesignNumber{"velocity_gain", NumberFor::kController, &ElectricDesign::velocity_gain},
    DesignNumber{"tilt_rate", NumberFor::kController, &ElectricDesign::tilt_rate},
};

double ValueOf(const ElectricDesign& design, const DesignNumber& number) {
  return number.field ? design.*number.field : design.seats;
}

std::optional<std::string> Chosen(const std::string& part) { return part.empty() ? std::nullopt : std::optional(part); }

template <typename Parts>
std::string CheckedPart(const std::optional<std::string>& chosen, const Parts& available) {
  if (!chosen) return {};
  if (std::ranges::find(available, *chosen) == available.end()) throw std::invalid_argument("기체 부품을 확인하세요.");
  return *chosen;
}

}  // namespace

std::span<const DesignNumber> DesignNumbers() { return kNumbers; }

Json ElectricDesign::ToRecord() const {
  Json::Record record;
  record.Append("name", name);
  record.Append("airframe", airframe);
  record.Append("skin", skin);
  record.Append("accent", accent);
  for (const DesignNumber& number : kNumbers) {
    record.Append(std::string(number.name), number.field ? Json(this->*number.field) : Json(seats));
  }
  if (shell) record.Append("shell", NameOf(*shell));
  if (!body_style.empty()) record.Append("body_style", body_style);
  if (!blade_set.empty()) record.Append("blade_set", blade_set);
  return record;
}

DesignFamily::DesignFamily(const Json& record) {
  for (const auto& [airframe, row] : record.At("layouts").AsRecord().Members()) {
    layouts_.emplace_back(airframe, DriveLayout{.lift_count = static_cast<int>(row.At(std::size_t{0}).AsInteger()),
                                                .tilt_count = static_cast<int>(row.At(std::size_t{1}).AsInteger()),
                                                .pusher = row.At(std::size_t{2}).AsBool()});
  }
  for (const auto& [name, row] : record.At("limits").AsRecord().Members()) {
    const auto number = std::ranges::find(kNumbers, name, &DesignNumber::name);
    if (number == kNumbers.end()) throw MissingField(name);
    const Json &low = row.At(std::size_t{0}), &high = row.At(std::size_t{1});
    limits_.push_back({.number = static_cast<std::size_t>(number - kNumbers.begin()),
                       .low = low.AsReal(),
                       .high = high.AsReal(),
                       .refusal = name + ", " + low.Dump() + " ~ " + high.Dump()});
  }
}

const DriveLayout& DesignFamily::LayoutOf(std::string_view airframe) const {
  for (const auto& [name, layout] : layouts_) {
    if (name == airframe) return layout;
  }
  throw MissingField(std::string(airframe));
}

const DesignFamily::Limits& DesignFamily::LimitsOf(std::string_view number) const {
  for (const Limits& limits : limits_) {
    if (kNumbers[limits.number].name == number) return limits;
  }
  throw MissingField(std::string(number));
}

double DesignFamily::Limits::Checked(double value) const {
  const bool whole = kNumbers[number].field == nullptr;
  if (!(low <= value && value <= high) || (whole && std::trunc(value) != value)) throw std::invalid_argument(refusal);
  return whole ? value : foundation::numeric::RoundToDigits(value, 6);
}

ElectricDesign DesignFamily::Checked(const DrawnDesign& drawn) const {
  ElectricDesign design{.name = drawn.name, .airframe = drawn.airframe, .skin = drawn.skin, .accent = drawn.accent};
  for (const Limits& limits : limits_) {
    const double value = limits.Checked(drawn.numbers.at(limits.number));
    if (const auto field = kNumbers[limits.number].field) {
      design.*field = value;
    } else {
      design.seats = static_cast<int>(value);
    }
  }
  if (drawn.shell) {
    design.shell = ShellNamed(*drawn.shell);
    if (!design.shell || AirframeOf(*design.shell) != design.airframe) {
      throw std::invalid_argument("외형과 추진 배치가 맞지 않습니다.");
    }
  }
  design.body_style = CheckedPart(drawn.body_style, kBodyStyles);
  design.blade_set = CheckedPart(drawn.blade_set, kBladeSets);
  if (drawn.body_style && (design.shell || design.seats == 0)) {
    throw std::invalid_argument("객실 외형은 유인 맞춤형 기체에서 선택하세요.");
  }
  if (!design.airframe.starts_with("vtol-")) {
    design.area_m2 = 0.;
  } else if (design.area_m2 < .025) {
    throw std::invalid_argument("주익 면적을 입력하세요.");
  }
  design.drives = LayoutOf(design.airframe);
  return design;
}

ElectricDesign DesignFamily::Checked(const ElectricDesign& changed) const {
  DrawnDesign drawn{.name = changed.name, .airframe = changed.airframe, .skin = changed.skin, .accent = changed.accent};
  drawn.numbers.reserve(kNumbers.size());
  for (const DesignNumber& number : kNumbers) drawn.numbers.push_back(ValueOf(changed, number));
  if (changed.shell) drawn.shell = NameOf(*changed.shell);
  drawn.body_style = Chosen(changed.body_style);
  drawn.blade_set = Chosen(changed.blade_set);
  return Checked(drawn);
}

}  // namespace aerodt::models::electric_lab
