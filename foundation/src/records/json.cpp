#include "aerodt/foundation/records/json.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <limits>
#include <system_error>
#include <unordered_map>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::records {
namespace {

constexpr std::size_t kMissing = static_cast<std::size_t>(-1);
// Up to this many members an object is searched front to back: no slower than hashing the key, and a row that is only
// written (a flight of a day has about forty members) needs no index.
constexpr std::size_t kIndexFrom = 48;

const char* KindName(Json::Kind kind) {
  switch (kind) {
    case Json::Kind::kNull: return "null";
    case Json::Kind::kBool: return "bool";
    case Json::Kind::kInteger: return "integer";
    case Json::Kind::kReal: return "real";
    case Json::Kind::kText: return "text";
    case Json::Kind::kList: return "list";
    case Json::Kind::kRecord: return "object";
  }
  return "?";
}

[[noreturn]] void Mismatch(const char* expected, Json::Kind found) {
  throw RecordError(std::string("expected ") + expected + ", found " + KindName(found));
}

}  // namespace

struct Json::Record::Index {
  std::unordered_map<std::string, std::size_t> places;
};

Json::Record::Record() = default;
Json::Record::Record(std::initializer_list<Member> members) {
  members_.reserve(members.size());
  for (const Member& member : members) Set(member.first, member.second);
}
Json Json::FromMembers(std::span<Member> members) {
  Record record;
  record.Members().reserve(members.size());
  for (Member& member : members) record.Set(std::move(member.first), std::move(member.second));
  return Json(std::move(record));
}
Json::Record::Record(const Record& other) : members_(other.members_) {}
Json::Record::Record(Record&& other) noexcept = default;
Json::Record& Json::Record::operator=(const Record& other) {
  if (this != &other) {
    members_ = other.members_;
    index_.reset();
  }
  return *this;
}
Json::Record& Json::Record::operator=(Record&& other) noexcept = default;
Json::Record::~Record() = default;

std::size_t Json::Record::Size() const { return members_.size(); }
const std::vector<Json::Member>& Json::Record::Members() const { return members_; }
std::vector<Json::Member>& Json::Record::Members() {
  index_.reset();  // the caller may reorder or rename
  return members_;
}

std::size_t Json::Record::Locate(std::string_view key) const {
  if (index_) {
    const auto found = index_->places.find(std::string(key));
    return found == index_->places.end() ? kMissing : found->second;
  }
  for (std::size_t i = 0; i < members_.size(); ++i) {
    if (members_[i].first == key) return i;
  }
  return kMissing;
}

const Json* Json::Record::Find(std::string_view key) const {
  const std::size_t at = Locate(key);
  return at == kMissing ? nullptr : &members_[at].second;
}
Json* Json::Record::Find(std::string_view key) {
  const std::size_t at = Locate(key);
  return at == kMissing ? nullptr : &members_[at].second;
}
const Json& Json::Record::At(std::string_view key) const {
  if (const Json* value = Find(key)) return *value;
  throw MissingField(std::string(key));
}
Json& Json::Record::At(std::string_view key) {
  if (Json* value = Find(key)) return *value;
  throw MissingField(std::string(key));
}
Json& Json::Record::Set(std::string key, Json value) {
  if (Json* existing = Find(key)) {
    *existing = std::move(value);
    return *existing;
  }
  Append(std::move(key), std::move(value));
  return members_.back().second;
}
void Json::Record::Append(std::string key, Json value) {
  members_.emplace_back(std::move(key), std::move(value));
  if (index_) {
    index_->places.emplace(members_.back().first, members_.size() - 1);
  } else if (members_.size() > kIndexFrom) {
    index_ = std::make_unique<Index>();
    index_->places.reserve(members_.size() * 2);
    for (std::size_t i = 0; i < members_.size(); ++i) index_->places.emplace(members_[i].first, i);
  }
}
Json& Json::Record::operator[](std::string_view key) {
  if (Json* existing = Find(key)) return *existing;
  return Set(std::string(key), Json());
}
bool Json::Record::Erase(std::string_view key) {
  const std::size_t at = Locate(key);
  if (at == kMissing) return false;
  members_.erase(members_.begin() + static_cast<std::ptrdiff_t>(at));
  index_.reset();
  if (members_.size() > kIndexFrom) {
    index_ = std::make_unique<Index>();
    for (std::size_t i = 0; i < members_.size(); ++i) index_->places.emplace(members_[i].first, i);
  }
  return true;
}

Json::Json() = default;
Json::Json(std::nullptr_t) {}
Json::Json(bool value) : value_(value) {}
Json::Json(int value) : value_(static_cast<std::int64_t>(value)) {}
Json::Json(unsigned value) : value_(static_cast<std::int64_t>(value)) {}
Json::Json(std::int64_t value) : value_(value) {}
Json::Json(const Number& value) {
  if (value.IsWhole()) {
    value_ = value.Whole();
  } else {
    value_ = value.Real();
  }
}
Json::Json(std::size_t value) : value_(static_cast<std::int64_t>(value)) {}
Json::Json(double value) : value_(value) {}
Json::Json(const char* value) : value_(std::string(value)) {}
Json::Json(std::string_view value) : value_(std::string(value)) {}
Json::Json(std::string value) : value_(std::move(value)) {}
Json::Json(List value) : value_(std::move(value)) {}
Json::Json(Record value) : value_(std::make_unique<Record>(std::move(value))) {}
Json::Json(Json&& other) noexcept = default;
Json& Json::operator=(Json&& other) noexcept = default;
Json::~Json() = default;

Json::Json(const Json& other) {
  std::visit(
      [this](const auto& value) {
        using T = std::decay_t<decltype(value)>;
        if constexpr (std::is_same_v<T, std::unique_ptr<Record>>) {
          value_ = std::make_unique<Record>(*value);
        } else {
          value_ = value;
        }
      },
      other.value_);
}
Json& Json::operator=(const Json& other) {
  if (this != &other) {
    Json copy(other);
    value_ = std::move(copy.value_);
  }
  return *this;
}

Json::Kind Json::kind() const { return static_cast<Kind>(value_.index()); }

bool Json::Truthy() const {
  switch (kind()) {
    case Kind::kNull: return false;
    case Kind::kBool: return std::get<bool>(value_);
    case Kind::kInteger: return std::get<std::int64_t>(value_) != 0;
    case Kind::kReal: return std::get<double>(value_) != 0.0;
    case Kind::kText: return !std::get<std::string>(value_).empty();
    case Kind::kList: return !std::get<List>(value_).empty();
    case Kind::kRecord: return !std::get<std::unique_ptr<Record>>(value_)->Empty();
  }
  return false;
}

bool Json::AsBool() const {
  if (const bool* value = std::get_if<bool>(&value_)) return *value;
  Mismatch("bool", kind());
}
std::int64_t Json::AsInteger() const {
  if (const auto* value = std::get_if<std::int64_t>(&value_)) return *value;
  if (const bool* value = std::get_if<bool>(&value_)) return *value ? 1 : 0;
  Mismatch("integer", kind());
}
double Json::AsReal() const {
  if (const double* value = std::get_if<double>(&value_)) return *value;
  if (const auto* value = std::get_if<std::int64_t>(&value_)) return static_cast<double>(*value);
  if (const bool* value = std::get_if<bool>(&value_)) return *value ? 1.0 : 0.0;
  Mismatch("number", kind());
}
Number Json::AsNumber() const {
  if (const double* value = std::get_if<double>(&value_)) return *value;
  if (const auto* value = std::get_if<std::int64_t>(&value_)) return *value;
  Mismatch("number", kind());
}
const std::string& Json::AsText() const {
  if (const auto* value = std::get_if<std::string>(&value_)) return *value;
  Mismatch("text", kind());
}
const Json::List& Json::AsList() const {
  if (const auto* value = std::get_if<List>(&value_)) return *value;
  Mismatch("list", kind());
}
Json::List& Json::AsList() {
  if (auto* value = std::get_if<List>(&value_)) return *value;
  Mismatch("list", kind());
}
const Json::Record& Json::AsRecord() const {
  if (const auto* value = std::get_if<std::unique_ptr<Record>>(&value_)) return **value;
  Mismatch("object", kind());
}
Json::Record& Json::AsRecord() {
  if (auto* value = std::get_if<std::unique_ptr<Record>>(&value_)) return **value;
  Mismatch("object", kind());
}

const Json* Json::Find(std::string_view key) const {
  const auto* record = std::get_if<std::unique_ptr<Record>>(&value_);
  return record ? static_cast<const Record&>(**record).Find(key) : nullptr;
}
Json* Json::Find(std::string_view key) {
  auto* record = std::get_if<std::unique_ptr<Record>>(&value_);
  return record ? (*record)->Find(key) : nullptr;
}
Json Json::Get(std::string_view key, Json fallback) const {
  const Json* value = Find(key);
  return value ? *value : std::move(fallback);
}
double Json::RealOr(std::string_view key, double fallback) const {
  const Json* value = Find(key);
  return value ? value->AsReal() : fallback;
}
std::int64_t Json::IntegerOr(std::string_view key, std::int64_t fallback) const {
  const Json* value = Find(key);
  return value ? value->AsInteger() : fallback;
}
bool Json::BoolOr(std::string_view key, bool fallback) const {
  const Json* value = Find(key);
  return value ? value->Truthy() : fallback;
}
std::string Json::TextOr(std::string_view key, std::string fallback) const {
  const Json* value = Find(key);
  return value ? value->AsText() : std::move(fallback);
}
std::optional<double> Json::RealIf(std::string_view key) const {
  const Json* value = Find(key);
  return value && !value->IsNull() ? std::optional(value->AsReal()) : std::nullopt;
}
std::optional<std::int64_t> Json::IntegerIf(std::string_view key) const {
  const Json* value = Find(key);
  return value && !value->IsNull() ? std::optional(value->AsInteger()) : std::nullopt;
}
std::optional<std::string> Json::TextIf(std::string_view key) const {
  const Json* value = Find(key);
  return value && !value->IsNull() ? std::optional(value->AsText()) : std::nullopt;
}
bool Json::Flag(std::string_view key) const {
  const Json* value = Find(key);
  return value && value->Truthy();
}
Json& Json::Set(std::string key, Json value) {
  if (IsNull()) value_ = std::make_unique<Record>();
  return AsRecord().Set(std::move(key), std::move(value));
}
Json& Json::operator[](std::string_view key) {
  if (IsNull()) value_ = std::make_unique<Record>();
  return AsRecord()[key];
}
const Json& Json::At(std::size_t index) const {
  const List& list = AsList();
  if (index >= list.size()) throw RecordError("list index " + std::to_string(index) + " out of range");
  return list[index];
}
Json& Json::At(std::size_t index) {
  List& list = AsList();
  if (index >= list.size()) throw RecordError("list index " + std::to_string(index) + " out of range");
  return list[index];
}
std::size_t Json::Size() const {
  switch (kind()) {
    case Kind::kText: return std::get<std::string>(value_).size();
    case Kind::kList: return std::get<List>(value_).size();
    case Kind::kRecord: return std::get<std::unique_ptr<Record>>(value_)->Size();
    default: Mismatch("list, object or text", kind());
  }
}
void Json::Append(Json value) {
  if (IsNull()) value_ = List{};
  AsList().push_back(std::move(value));
}

bool operator==(const Json& a, const Json& b) {
  using Kind = Json::Kind;
  const Kind first = a.kind();
  const Kind second = b.kind();
  const auto numeric = [](Kind kind) { return kind == Kind::kBool || kind == Kind::kInteger || kind == Kind::kReal; };
  if (numeric(first) && numeric(second)) {
    if (first != Kind::kReal && second != Kind::kReal) return a.AsInteger() == b.AsInteger();
    return a.AsReal() == b.AsReal();
  }
  if (first != second) return false;
  switch (first) {
    case Kind::kNull: return true;
    case Kind::kText: return a.AsText() == b.AsText();
    case Kind::kList: return a.AsList() == b.AsList();
    case Kind::kRecord: {
      const Json::Record& left = a.AsRecord();
      const Json::Record& right = b.AsRecord();
      if (left.Size() != right.Size()) return false;
      return std::all_of(left.Members().begin(), left.Members().end(), [&](const Json::Member& member) {
        const Json* other = right.Find(member.first);
        return other && *other == member.second;
      });
    }
    default: return false;
  }
}

namespace {

// One UTF-16 unit as \uXXXX.
void AppendEscape(std::string& text, unsigned unit) {
  static constexpr char kDigits[] = "0123456789abcdef";
  text += "\\u";
  for (int shift = 12; shift >= 0; shift -= 4) text += kDigits[(unit >> shift) & 0xF];
}

}  // namespace

void AppendQuotedText(std::string& text, std::string_view value, bool ascii_only) {
  text += '"';
  std::size_t written = 0;  // everything before it is in `text`
  for (std::size_t i = 0; i < value.size();) {
    const auto byte = static_cast<unsigned char>(value[i]);
    const bool plain = byte >= 0x80 ? !ascii_only
                                    : byte >= 0x20 && byte != '"' && byte != '\\' && !(byte == 0x7f && ascii_only);
    if (plain) {
      ++i;
      continue;
    }
    text.append(value.substr(written, i - written));
    if (byte < 0x80) {
      switch (byte) {
        case '"': text += "\\\""; break;
        case '\\': text += "\\\\"; break;
        case '\n': text += "\\n"; break;
        case '\r': text += "\\r"; break;
        case '\t': text += "\\t"; break;
        case '\f': text += "\\f"; break;
        case '\b': text += "\\b"; break;
        default: AppendEscape(text, byte);
      }
      written = ++i;
      continue;
    }
    const std::size_t length = byte >= 0xF0 ? 4 : byte >= 0xE0 ? 3 : 2;
    unsigned point = byte & (length == 4 ? 0x07u : length == 3 ? 0x0Fu : 0x1Fu);
    for (std::size_t k = 1; k < length && i + k < value.size(); ++k)
      point = (point << 6) | (static_cast<unsigned char>(value[i + k]) & 0x3Fu);
    if (point >= 0x10000) {
      point -= 0x10000;
      AppendEscape(text, 0xD800 + (point >> 10));
      AppendEscape(text, 0xDC00 + (point & 0x3FF));
    } else {
      AppendEscape(text, point);
    }
    i = std::min(value.size(), i + length);
    written = i;
  }
  text.append(value.substr(written));
  text += '"';
}

namespace {

class Writer {
 public:
  explicit Writer(const DumpStyle& style) : style_(style) {}

  std::string Take() { return std::move(text_); }

  void Write(const Json& value, int depth) {
    switch (value.kind()) {
      case Json::Kind::kNull: text_ += "null"; return;
      case Json::Kind::kBool: text_ += value.AsBool() ? "true" : "false"; return;
      case Json::Kind::kInteger: text_ += std::to_string(value.AsInteger()); return;
      case Json::Kind::kReal: Number(value.AsReal()); return;
      case Json::Kind::kText: AppendQuotedText(text_, value.AsText(), style_.ascii_only); return;
      case Json::Kind::kList: {
        const auto& list = value.AsList();
        if (list.empty()) {
          text_ += "[]";
          return;
        }
        text_ += '[';
        for (std::size_t i = 0; i < list.size(); ++i) {
          Between(i, depth + 1);
          Write(list[i], depth + 1);
        }
        Close(depth);
        text_ += ']';
        return;
      }
      case Json::Kind::kRecord: {
        const auto& members = value.AsRecord().Members();
        if (members.empty()) {
          text_ += "{}";
          return;
        }
        std::vector<const Json::Member*> order;
        order.reserve(members.size());
        for (const auto& member : members) order.push_back(&member);
        if (style_.sort_keys) {
          std::stable_sort(order.begin(), order.end(),
                           [](const Json::Member* a, const Json::Member* b) { return a->first < b->first; });
        }
        text_ += '{';
        for (std::size_t i = 0; i < order.size(); ++i) {
          Between(i, depth + 1);
          AppendQuotedText(text_, order[i]->first, style_.ascii_only);
          text_ += style_.compact ? ":" : ": ";
          Write(order[i]->second, depth + 1);
        }
        Close(depth);
        text_ += '}';
        return;
      }
    }
  }

 private:
  void Between(std::size_t index, int depth) {
    if (style_.indent >= 0) {
      if (index) text_ += ',';
      Line(depth);
    } else if (index) {
      text_ += style_.compact ? "," : ", ";
    }
  }
  void Close(int depth) {
    if (style_.indent >= 0) Line(depth);
  }
  void Line(int depth) {
    text_ += '\n';
    text_.append(static_cast<std::size_t>(depth * style_.indent), ' ');
  }
  void Number(double value) {
    if (!std::isfinite(value)) {
      if (!style_.allow_nan)
        throw RecordError("Out of range float values are not JSON compliant: " + numeric::ShortestText(value));
      text_ += std::isnan(value) ? "NaN" : value < 0 ? "-Infinity" : "Infinity";
      return;
    }
    numeric::AppendShortestText(text_, value);
  }

  const DumpStyle& style_;
  std::string text_;
};

// Reads what Python's json module reads. A fault has the same words and names the same place, counted in characters: the
// text of an operator's file is shown with it.
class Reader {
 public:
  explicit Reader(std::string_view text) : text_(text) {
    if (text_.starts_with("\xEF\xBB\xBF")) text_.remove_prefix(3);
  }

  Json Document() {
    Space();
    Json value = Value(0);
    Space();
    if (at_ != text_.size()) Fail("Extra data", at_);
    return value;
  }

 private:
  [[noreturn]] void Fail(std::string_view reason, std::size_t byte) const {
    const auto characters = [](std::string_view part) {
      return std::count_if(part.begin(), part.end(),
                           [](char unit) { return (static_cast<unsigned char>(unit) & 0xC0) != 0x80; });
    };
    const std::string_view before = text_.substr(0, byte);
    const std::size_t line_start = before.rfind('\n') + 1;  // 0 when there is no line before it
    throw RecordError(std::string(reason) + ": line " + std::to_string(std::count(before.begin(), before.end(), '\n') + 1) +
                      " column " + std::to_string(characters(before.substr(line_start)) + 1) + " (char " +
                      std::to_string(characters(before)) + ")");
  }
  [[nodiscard]] bool Next(char letter) const { return at_ < text_.size() && text_[at_] == letter; }
  void Space() {
    while (at_ < text_.size() && (text_[at_] == ' ' || text_[at_] == '\n' || text_[at_] == '\r' || text_[at_] == '\t'))
      ++at_;
  }
  [[nodiscard]] bool Take(std::string_view word) {
    if (text_.substr(at_, word.size()) != word) return false;
    at_ += word.size();
    return true;
  }
  void Delimiter(char letter, std::string_view reason) {
    Space();
    if (!Next(letter)) Fail(reason, at_);
    ++at_;
    Space();
  }
  Json Value(int depth) {
    if (depth > 900) throw RecordError("JSON: nested too deeply");
    if (Next('{')) return Members(depth);
    if (Next('[')) return Items(depth);
    if (Next('"')) return Json(Text());
    if (Take("true")) return Json(true);
    if (Take("false")) return Json(false);
    if (Take("null")) return Json();
    if (Take("NaN")) return Json(std::numeric_limits<double>::quiet_NaN());
    if (Take("Infinity")) return Json(std::numeric_limits<double>::infinity());
    if (Take("-Infinity")) return Json(-std::numeric_limits<double>::infinity());
    return Number();
  }
  Json Members(int depth) {
    ++at_;
    Json::Record record;
    Space();
    if (Take("}")) return Json(std::move(record));
    for (;;) {
      if (!Next('"')) Fail("Expecting property name enclosed in double quotes", at_);
      std::string key = Text();
      Delimiter(':', "Expecting ':' delimiter");
      record.Set(std::move(key), Value(depth + 1));
      Space();
      if (Take("}")) return Json(std::move(record));
      Delimiter(',', "Expecting ',' delimiter");
    }
  }
  Json Items(int depth) {
    ++at_;
    Json::List list;
    Space();
    if (Take("]")) return Json(std::move(list));
    for (;;) {
      list.push_back(Value(depth + 1));
      Space();
      if (Take("]")) return Json(std::move(list));
      Delimiter(',', "Expecting ',' delimiter");
    }
  }
  Json Number() {
    const std::size_t start = at_;
    const auto digits = [&] {
      const std::size_t from = at_;
      while (at_ < text_.size() && text_[at_] >= '0' && text_[at_] <= '9') ++at_;
      return at_ - from;
    };
    if (Next('-')) ++at_;
    const std::size_t first = at_;
    std::size_t whole = digits();
    if (whole == 0) Fail("Expecting value", start);
    if (whole > 1 && text_[first] == '0') {  // the number is the 0, what comes after it is extra
      at_ = first + 1;
      whole = 1;
    }
    bool real = false;
    if (Next('.')) {
      const std::size_t before = at_;
      ++at_;
      if (digits() == 0) {
        at_ = before;
      } else {
        real = true;
      }
    }
    if (Next('e') || Next('E')) {
      const std::size_t before = at_;
      ++at_;
      if (Next('+') || Next('-')) ++at_;
      if (digits() == 0) {
        at_ = before;
      } else {
        real = true;
      }
    }
    const char* const from = text_.data() + start;
    const char* const to = text_.data() + at_;
    if (!real) {
      if (whole > 4300) {
        throw RecordError("Exceeds the limit (4300 digits) for integer string conversion: value has " + std::to_string(whole) +
                          " digits; use sys.set_int_max_str_digits() to increase the limit");
      }
      std::int64_t value = 0;
      const auto [end, code] = std::from_chars(from, to, value);
      if (code == std::errc{} && end == to) return Json(value);
    }
    double value = 0.0;
    const auto [end, code] = std::from_chars(from, to, value);
    (void)end;
    if (code == std::errc::result_out_of_range) {
      // Python reads an overflow as infinity and an underflow as zero.
      const std::string_view digits_text(from, static_cast<std::size_t>(to - from));
      const std::size_t mark = digits_text.find_first_of("eE");
      const bool small = mark != std::string_view::npos && digits_text.substr(mark + 1, 1) == "-";
      value = small ? 0.0 : std::numeric_limits<double>::infinity();
      if (*from == '-') value = -value;
    }
    return Json(value);
  }
  // The four digits of \uXXXX, `letter` being the place of the u.
  unsigned Unit(std::size_t letter) const {
    unsigned value = 0;
    const char* const from = text_.data() + letter + 1;
    if (letter + 5 >= text_.size()) Fail("Invalid \\uXXXX escape", letter);
    const auto [end, code] = std::from_chars(from, from + 4, value, 16);
    if (code != std::errc{} || end != from + 4) Fail("Invalid \\uXXXX escape", letter);
    return value;
  }
  static void Encode(std::string& out, unsigned point) {
    if (point < 0x80) {
      out += static_cast<char>(point);
    } else if (point < 0x800) {
      out += static_cast<char>(0xC0 | (point >> 6));
      out += static_cast<char>(0x80 | (point & 0x3F));
    } else if (point < 0x10000) {
      out += static_cast<char>(0xE0 | (point >> 12));
      out += static_cast<char>(0x80 | ((point >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (point & 0x3F));
    } else {
      out += static_cast<char>(0xF0 | (point >> 18));
      out += static_cast<char>(0x80 | ((point >> 12) & 0x3F));
      out += static_cast<char>(0x80 | ((point >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (point & 0x3F));
    }
  }
  std::string Text() {
    const std::size_t quote = at_++;
    std::string out;
    for (;;) {
      std::size_t plain = at_;
      while (plain < text_.size() && text_[plain] != '"' && text_[plain] != '\\') {
        if (static_cast<unsigned char>(text_[plain]) < 0x20) Fail("Invalid control character at", plain);
        ++plain;
      }
      out.append(text_.substr(at_, plain - at_));
      at_ = plain;
      if (Take("\"")) return out;
      if (at_ + 1 >= text_.size()) Fail("Unterminated string starting at", quote);  // also after a last backslash
      const char escape = text_[at_ + 1];
      at_ += 2;
      switch (escape) {
        case '"': out += '"'; break;
        case '\\': out += '\\'; break;
        case '/': out += '/'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'n': out += '\n'; break;
        case 'r': out += '\r'; break;
        case 't': out += '\t'; break;
        case 'u': {
          unsigned point = Unit(at_ - 1);
          at_ += 4;
          // Two halves of a character outside the first plane. A half on its own stays as it is.
          if (point >= 0xD800 && point < 0xDC00 && at_ + 6 < text_.size() && text_.substr(at_, 2) == "\\u") {
            const unsigned low = Unit(at_ + 1);
            if (low >= 0xDC00 && low < 0xE000) {
              point = 0x10000 + ((point - 0xD800) << 10) + (low - 0xDC00);
              at_ += 6;
            }
          }
          Encode(out, point);
          break;
        }
        default: Fail("Invalid \\escape", at_ - 2);
      }
    }
  }

  std::string_view text_;
  std::size_t at_{0};
};

}  // namespace

std::string Json::Dump(const DumpStyle& style) const {
  Writer writer(style);
  writer.Write(*this, 0);
  return writer.Take();
}

Json Json::Parse(std::string_view text) { return Reader(text).Document(); }

}  // namespace aerodt::foundation::records
