#pragma once

// A JSON value for records that cross a boundary: saved files, HTTP bodies, rows whose
// extra fields must survive untouched. Code that computes uses typed structures and
// converts here once.
//
// The value keeps what Python's dictionaries keep: whole numbers
// and doubles stay apart, objects remember insertion order, and text is written exactly
// as Python's json module writes it, so stored hashes and files do not change.

#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/foundation/records/number.hpp"

namespace aerodt::foundation::records {

// A record does not have the shape the reader expects. `what()` names the field.
class RecordError : public std::invalid_argument {
 public:
  using std::invalid_argument::invalid_argument;
};

// A field that has to be there is not. Python sees it as a KeyError.
class MissingField : public RecordError {
 public:
  explicit MissingField(std::string name) : RecordError("missing field '" + name + "'"), name_(std::move(name)) {}
  [[nodiscard]] const std::string& Name() const { return name_; }

 private:
  std::string name_;
};

class Json;

// How Dump() writes. The defaults are those of Python's json.dumps(value).
struct DumpStyle {
  bool ascii_only{true};    // non-ASCII letters as \uXXXX (ensure_ascii)
  bool sort_keys{false};
  bool compact{false};      // separators=(",", ":") instead of (", ", ": ")
  int indent{-1};           // -1 writes one line
  bool allow_nan{true};     // false throws for NaN and infinities
};

class Json {
 public:
  using List = std::vector<Json>;
  using Member = std::pair<std::string, Json>;

  // An object: members in insertion order.
  class Record {
   public:
    Record();
    Record(std::initializer_list<Member> members);
    Record(const Record& other);
    Record(Record&& other) noexcept;
    Record& operator=(const Record& other);
    Record& operator=(Record&& other) noexcept;
    ~Record();

    [[nodiscard]] std::size_t Size() const;
    [[nodiscard]] bool Empty() const { return Size() == 0; }
    [[nodiscard]] const Json* Find(std::string_view key) const;
    [[nodiscard]] Json* Find(std::string_view key);
    [[nodiscard]] bool Contains(std::string_view key) const { return Find(key) != nullptr; }
    // Throws MissingField when the key is not there.
    [[nodiscard]] const Json& At(std::string_view key) const;
    [[nodiscard]] Json& At(std::string_view key);
    // An existing key keeps its place, a new one goes to the end.
    Json& Set(std::string key, Json value);
    Json& operator[](std::string_view key);
    // Adds a member without looking for the key first: only for a key known to be new.
    void Append(std::string key, Json value);
    bool Erase(std::string_view key);
    [[nodiscard]] const std::vector<Member>& Members() const;
    [[nodiscard]] std::vector<Member>& Members();

   private:
    std::vector<Member> members_;
    // Position by key, built only once an object grows large.
    struct Index;
    std::unique_ptr<Index> index_;
    [[nodiscard]] std::size_t Locate(std::string_view key) const;
  };

  enum class Kind { kNull, kBool, kInteger, kReal, kText, kList, kRecord };

  Json();
  Json(std::nullptr_t);
  Json(bool value);
  Json(int value);
  Json(unsigned value);
  Json(std::int64_t value);
  Json(std::size_t value);
  Json(double value);
  Json(const Number& value);  // whole or double, whichever it is
  Json(const char* value);
  Json(std::string_view value);
  Json(std::string value);
  Json(List value);
  Json(Record value);
  Json(const Json& other);
  Json(Json&& other) noexcept;
  Json& operator=(const Json& other);
  Json& operator=(Json&& other) noexcept;
  ~Json();

  [[nodiscard]] static Json Object() { return Json(Record()); }
  // Json::Object({{"id", id}, {"path", std::move(path)}}): the members move into it. Those of Record{...} are copied, because
  // what stands in a std::initializer_list cannot be moved.
  template <std::size_t kCount>
  [[nodiscard]] static Json Object(Member (&&members)[kCount]) {
    return FromMembers(members);
  }
  [[nodiscard]] static Json Array(std::initializer_list<Json> items = {}) { return Json(List(items)); }

  [[nodiscard]] Kind kind() const;
  [[nodiscard]] bool IsNull() const { return kind() == Kind::kNull; }
  [[nodiscard]] bool IsBool() const { return kind() == Kind::kBool; }
  [[nodiscard]] bool IsInteger() const { return kind() == Kind::kInteger; }
  [[nodiscard]] bool IsReal() const { return kind() == Kind::kReal; }
  // Whole number or double; a bool is not counted, unlike Python's isinstance(True, int).
  [[nodiscard]] bool IsNumber() const { return IsInteger() || IsReal(); }
  [[nodiscard]] bool IsText() const { return kind() == Kind::kText; }
  [[nodiscard]] bool IsList() const { return kind() == Kind::kList; }
  [[nodiscard]] bool IsRecord() const { return kind() == Kind::kRecord; }
  // Python's truth: null, false, 0, "", [] and {} are false.
  [[nodiscard]] bool Truthy() const;

  // Checked access. A mismatch throws RecordError.
  [[nodiscard]] bool AsBool() const;
  [[nodiscard]] std::int64_t AsInteger() const;  // a bool counts as 0 or 1; a double is refused
  [[nodiscard]] double AsReal() const;           // whole numbers and bools convert
  [[nodiscard]] Number AsNumber() const;         // whole or double, whichever it is; a bool is refused
  [[nodiscard]] const std::string& AsText() const;
  [[nodiscard]] const List& AsList() const;
  [[nodiscard]] List& AsList();
  [[nodiscard]] const Record& AsRecord() const;
  [[nodiscard]] Record& AsRecord();

  // Object members. `At` throws when missing, `Find` answers nullptr also when this is
  // not an object, `Get` answers the fallback when missing (null stays null).
  [[nodiscard]] const Json& At(std::string_view key) const { return AsRecord().At(key); }
  [[nodiscard]] Json& At(std::string_view key) { return AsRecord().At(key); }
  [[nodiscard]] const Json* Find(std::string_view key) const;
  [[nodiscard]] Json* Find(std::string_view key);
  [[nodiscard]] bool Contains(std::string_view key) const { return Find(key) != nullptr; }
  [[nodiscard]] Json Get(std::string_view key, Json fallback = Json()) const;
  [[nodiscard]] double RealOr(std::string_view key, double fallback) const;
  [[nodiscard]] std::int64_t IntegerOr(std::string_view key, std::int64_t fallback) const;
  [[nodiscard]] bool BoolOr(std::string_view key, bool fallback) const;
  [[nodiscard]] std::string TextOr(std::string_view key, std::string fallback) const;
  // Nothing when the member is missing or null: `record.get(key)` followed by a test for None.
  [[nodiscard]] std::optional<double> RealIf(std::string_view key) const;
  [[nodiscard]] std::optional<std::int64_t> IntegerIf(std::string_view key) const;
  [[nodiscard]] std::optional<std::string> TextIf(std::string_view key) const;
  // `bool(record.get(key))`: false when missing, null, zero or empty.
  [[nodiscard]] bool Flag(std::string_view key) const;
  Json& Set(std::string key, Json value);
  Json& operator[](std::string_view key);  // creates the member, and an object out of null

  // List items.
  [[nodiscard]] const Json& At(std::size_t index) const;
  [[nodiscard]] Json& At(std::size_t index);
  [[nodiscard]] std::size_t Size() const;  // of a list, an object or a text (bytes); otherwise throws
  void Append(Json value);                 // makes a list out of null

  // Python's ==: 1 == 1.0 == True, objects ignore member order, NaN differs from itself.
  friend bool operator==(const Json& a, const Json& b);

  [[nodiscard]] std::string Dump(const DumpStyle& style = {}) const;
  // Reads what Python's json.loads reads (NaN, Infinity and -Infinity included). Whole
  // numbers that do not fit 64 bits become doubles. Throws RecordError with the offset.
  [[nodiscard]] static Json Parse(std::string_view text);

 private:
  [[nodiscard]] static Json FromMembers(std::span<Member> members);  // moves them

  using Storage = std::variant<std::monostate, bool, std::int64_t, double, std::string, List, std::unique_ptr<Record>>;
  Storage value_;
};

// The value, null when there is none.
template <typename Value>
[[nodiscard]] Json OrNull(const std::optional<Value>& value) {
  return value ? Json(*value) : Json();
}
// A list of values as a JSON list.
template <typename Values>
[[nodiscard]] Json ListOf(const Values& values) {
  return Json(Json::List(values.begin(), values.end()));
}
// A list of the records of the items, each asked with ToRecord().
template <typename Items>
[[nodiscard]] Json RecordsOf(const Items& items) {
  Json::List records;
  records.reserve(items.size());
  for (const auto& item : items) records.push_back(item.ToRecord());
  return Json(std::move(records));
}
// The text a record has under this key; empty when it has none or something that is no text.
[[nodiscard]] inline std::string TextOrNothing(const Json& record, std::string_view key) {
  const Json* const value = record.Find(key);
  return value && value->IsText() ? value->AsText() : std::string();
}
// The text, null when it is empty.
[[nodiscard]] inline Json TextOrNull(std::string_view text) { return text.empty() ? Json() : Json(text); }

// Appends the text as a JSON string, in quotes, as Python's json module writes it.
void AppendQuotedText(std::string& text, std::string_view value, bool ascii_only);

}  // namespace aerodt::foundation::records
