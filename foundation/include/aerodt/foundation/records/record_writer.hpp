#pragma once

// A record while several hands write it.
//
// What a flight shows on its screen and leaves in its log is put together in turns: the aircraft writes what it measured, the
// flight adds its own values, a special flight corrects some of them. All of them write into the same RecordWriter. A name
// that is written again keeps its place and takes the new value, as in a Python dictionary.
//
// The same code fills a JSON record (JsonWriter) and a Python dictionary (communication/python/dict_writer.hpp).

#include <memory>
#include <optional>
#include <span>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::foundation::records {

class RecordWriter {
 public:
  virtual ~RecordWriter() = default;

  virtual void Set(std::string_view name, Json value) = 0;
  // Numbers that belong together, such as a velocity: a tuple in Python, a list in JSON.
  virtual void SetTuple(std::string_view name, std::span<const double> values) = 0;
  // The record under this name, to go on writing in it: the one that is there, or a new one when none is. Finish with it
  // before writing here again.
  [[nodiscard]] virtual std::unique_ptr<RecordWriter> Open(std::string_view name) = 0;
  // A new record at the end of the list under this name, or in a new list when none is there. Finish with it before writing
  // here again. Whoever writes the whole list begins with an empty one: `Set(name, Json::Array())`.
  [[nodiscard]] virtual std::unique_ptr<RecordWriter> Append(std::string_view name) = 0;

  void SetList(std::string_view name, std::span<const double> values);
  void SetOrNull(std::string_view name, std::optional<double> value) { Set(name, OrNull(value)); }
};

class JsonWriter final : public RecordWriter {
 public:
  // Writes into a record that outlives the writer.
  explicit JsonWriter(Json::Record& record) : record_(record) {}

  void Set(std::string_view name, Json value) override;
  void SetTuple(std::string_view name, std::span<const double> values) override;
  [[nodiscard]] std::unique_ptr<RecordWriter> Open(std::string_view name) override;
  [[nodiscard]] std::unique_ptr<RecordWriter> Append(std::string_view name) override;

 private:
  Json::Record& record_;
};

}  // namespace aerodt::foundation::records
