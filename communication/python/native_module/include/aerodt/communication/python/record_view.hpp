#pragma once

// C++ structs that Python reads and writes like dicts, and C++ maps of
// shared records that Python uses like a dict of such records.
//
//   RecordClass<BayReservation>(module, "BayReservation")
//       .Field("owner", &BayReservation::owner)         // always there
//       .Optional("slot", &BayReservation::slot)        // std::optional: missing while it has no value
//       .Nullable("stand", &BayReservation::stand)      // std::optional: there, None while it has no value
//       .Flag("direct", &BayReservation::direct)        // bool: missing while false
//       .Shared("carrier", &BayReservation::carrier)    // std::shared_ptr: missing while null
//       .SharedOrNone("authority", &BayReservation::authority)  // std::shared_ptr: there, None while null
//       .List("messages", &BayReservation::messages)    // std::shared_ptr<std::vector<Item>>: missing while null
//       .Part("limits", &BayReservation::limits)        // a record by value that nobody ever replaces
//       .Others(&BayReservation::others);               // Json::Record: names C++ never reads
//   BindTable<BayReservation>(module, "BayTable");      // OrderedMap<std::string, std::shared_ptr<BayReservation>>
//
// Everything is live: `queue.reservations['A']['state'] = 'holding'` changes the C++ record.
// A plain dict is accepted wherever a record is expected (argument, attribute, table entry)
// and becomes a NEW record: `row = {...}; table['A'] = row; row['x'] = 1` does not reach the
// table, `row = table['A']` after the assignment does. A name the record does not know is a
// KeyError, unless the record keeps `Others`. The calculations never use any of this: they
// have the struct itself.
//
// A record inside a record, and every table, is a std::shared_ptr member. Python code keeps such
// parts: `hold = aircraft.hold` is still the old hold after `aircraft.hold = None`, and
// `aircraft.external is seat` tells one hand-flown leg from the next. A part held by value would
// be written over or destroyed under the Python object that shows it. `Field`, `Optional` and
// `Nullable` refuse to compile with one; `Part` is for the groups of a record that stay as long as
// the record does.
//
// A vector bound with `Field` and whatever `Others` gives back are copies: `row['nodes'].append(x)`
// and `row['extra']['n'] = 2` change the copy only. A list that somebody appends to is a `List`
// (BindList of list_view.hpp once per kind of entry), a dict somebody writes into a record.

#include <pybind11/functional.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <type_traits>
#include <typeinfo>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/direct_mapping.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {

namespace detail {

// A plain dict becomes `Class` wherever one is expected. pybind11's own implicitly_convertible hides what is wrong with a dict
// ("incompatible function arguments") and refuses a dict of the same kind inside another one.
template <typename Class>
void AcceptDict() {
  pybind11::detail::get_type_info(typeid(Class))
      ->implicit_conversions.push_back([](PyObject* given, PyTypeObject* type) -> PyObject* {
        if (!PyDict_Check(given)) return nullptr;
        PyObject* const made = PyObject_CallOneArg(reinterpret_cast<PyObject*>(type), given);
        if (!made) throw pybind11::error_already_set();
        return made;
      });
}

}  // namespace detail

template <typename Record>
class RecordClass {
 public:
  using Class = pybind11::class_<Record, std::shared_ptr<Record>>;

  RecordClass(pybind11::handle scope, const char* name) : type_(scope, name) {
    namespace py = pybind11;
    type_.def(py::init([](const py::object& given, const py::kwargs& named) {
           auto record = std::make_shared<Record>();
           if (!given.is_none()) Fill(*record, py::dict(given));
           Fill(*record, named);
           return record;
         }), py::arg("given") = py::none())
        .def("clear", [](const py::object& self) {
          for (const py::handle name : Mapping::Keys(self.ptr())) Mapping::Erase(self.ptr(), name.ptr());
        })
        .def("copy", [](const Record& record) { return std::make_shared<Record>(record); })
        .def("__copy__", [](const Record& record) { return std::make_shared<Record>(record); })
        .def("__deepcopy__", [](const py::object& self, const py::dict& memo) {
          auto copy = std::make_shared<Record>(self.cast<const Record&>());
          memo[py::int_(reinterpret_cast<std::size_t>(self.ptr()))] = py::cast(copy);
          for (const auto& row : Members().rows)
            if (row.access.deepen) row.access.deepen(*copy, memo);
          return copy;
        });
    detail::AddDictBehaviour<Mapping>(type_);
    detail::AcceptDict<Record>();
  }

  // A value that is always there. Deleting it puts the default value back.
  template <typename Value>
  RecordClass& Field(const char* name, Value Record::* member) {
    RefuseParts<Value>();
    return Add(name, {[](const Record&) { return true; },
                      [member](const Record& record) { return pybind11::cast(record.*member); },
                      [name, member](Record& record, const pybind11::object& value) {
                        record.*member = detail::MemberFrom<Value>(name, value);
                      },
                      [member](Record& record) { record.*member = Value{}; }});
  }
  // Missing while it has no value; None empties it.
  template <typename Value>
  RecordClass& Optional(const char* name, std::optional<Value> Record::* member) {
    RefuseParts<Value>();
    return Add(name, {[member](const Record& record) { return (record.*member).has_value(); },
                      [member](const Record& record) { return pybind11::cast(*(record.*member)); },
                      [name, member](Record& record, const pybind11::object& value) {
                        record.*member = detail::MemberFrom<std::optional<Value>>(name, value);
                      },
                      [member](Record& record) { (record.*member).reset(); }});
  }
  // Always there, None while it has no value.
  template <typename Value>
  RecordClass& Nullable(const char* name, std::optional<Value> Record::* member) {
    RefuseParts<Value>();
    return Add(name, {[](const Record&) { return true; },
                      [member](const Record& record) { return pybind11::cast(record.*member); },
                      [name, member](Record& record, const pybind11::object& value) {
                        record.*member = detail::MemberFrom<std::optional<Value>>(name, value);
                      },
                      [member](Record& record) { (record.*member).reset(); }});
  }
  // A mark that is only there while it is set.
  RecordClass& Flag(const char* name, bool Record::* member) {
    return Add(name, {[member](const Record& record) { return record.*member; },
                      [member](const Record& record) -> pybind11::object { return pybind11::bool_(record.*member); },
                      [member](Record& record, const pybind11::object& value) {
                        record.*member = Truthy(value);
                      },
                      [member](Record& record) { record.*member = false; }});
  }
  // A record of its own, an object others hold as well, or a table: Python gets the same one every time. Missing while null.
  // The member is a std::shared_ptr or a PartPtr.
  template <typename Pointer>
  RecordClass& Shared(const char* name, Pointer Record::* member) {
    return AddShared(name, member, [member](const Record& record) { return record.*member != nullptr; });
  }
  // The same, but always there: None while null.
  template <typename Pointer>
  RecordClass& SharedOrNone(const char* name, Pointer Record::* member) {
    return AddShared(name, member, [](const Record&) { return true; });
  }
  // A record that is one with this one: Python points at the place where it lies and keeps this record alive. Only for a part
  // that nobody replaces or takes out while somebody else may hold it (the groups of the rule values).
  template <typename Value>
  RecordClass& Part(const char* name, Value Record::* member) {
    static_assert(kBoundClass<Value>);
    return Add(name, {[](const Record&) { return true; },
                      [member](const Record& record) {
                        using pybind11::return_value_policy;
                        auto& owner = const_cast<Record&>(record);
                        const pybind11::object self = pybind11::cast(&owner, return_value_policy::reference);
                        return pybind11::cast(owner.*member, return_value_policy::reference_internal, self);
                      },
                      [name, member](Record& record, const pybind11::object& value) {
                        record.*member = detail::MemberFrom<Value>(name, value);
                      },
                      [member](Record& record) { record.*member = Value{}; }});
  }
  // A list that Python code changes in place: `record.setdefault('messages', []).append(entry)`. Missing while null.
  // `Pointer` is a std::shared_ptr or a PartPtr.
  template <typename Item, template <typename> typename Pointer>
  RecordClass& List(const char* name, Pointer<std::vector<Item>> Record::* member) {
    return Add(name, {[member](const Record& record) { return record.*member != nullptr; },
                      [member](const Record& record) {
                        return pybind11::cast(ListView<Item>(record.*member, (record.*member).get()));
                      },
                      [member](Record& record, const pybind11::object& value) {
                        record.*member = value.is_none() ? nullptr : NewList<Item>(value);
                      },
                      [member](Record& record) { (record.*member).reset(); },
                      [member](Record& copy, const pybind11::dict& memo) {
                        if (!(copy.*member)) return;
                        const pybind11::object deepcopy = pybind11::module_::import("copy").attr("deepcopy");
                        copy.*member = NewList<Item>(deepcopy(ToList(*(copy.*member)), memo));
                      }});
  }
  // A member that takes more than a conversion. `erase` empties it; `deepen` gives a copy its own part when the member is held
  // by pointer and can change (`copy.deepcopy`).
  RecordClass& Custom(const char* name, std::function<bool(const Record&)> has,
                      std::function<pybind11::object(const Record&)> get,
                      std::function<void(Record&, const pybind11::object&)> set, std::function<void(Record&)> erase,
                      std::function<void(Record&, const pybind11::dict&)> deepen = {}) {
    return Add(name, {std::move(has), std::move(get), std::move(set), std::move(erase), std::move(deepen)});
  }
  // Where names go that no C++ code reads.
  RecordClass& Others(foundation::records::Json::Record Record::* member) {
    Members().others = member;
    return *this;
  }
  // For methods and properties beside the members.
  [[nodiscard]] Class& Type() { return type_; }

 private:
  struct FieldAccess {
    std::function<bool(const Record&)> has;
    std::function<pybind11::object(const Record&)> get;
    std::function<void(Record&, const pybind11::object&)> set;
    std::function<void(Record&)> erase;
    std::function<void(Record&, const pybind11::dict&)> deepen{};  // copy.deepcopy of a part that is held by pointer
  };
  struct Row {
    PyObject* name;  // interned, and stays for good
    FieldAccess access;
  };
  struct Fields {
    std::vector<Row> rows;
    foundation::records::Json::Record Record::* others{nullptr};

    void Add(const char* name, FieldAccess access) {
      if (!by_text.emplace(name, rows.size()).second) pybind11::pybind11_fail(std::string(name) + " is bound twice");
      PyObject* const text = PyUnicode_InternFromString(name);
      if (!text) throw pybind11::error_already_set();
      rows.push_back({text, std::move(access)});
      if (places.size() < 3 * rows.size()) places.resize(2 * places.size());
      places.assign(places.size(), 0);
      for (std::size_t row = 0; row < rows.size(); ++row) {
        std::size_t at = Place(rows[row].name);
        while (places[at] != 0) at = Next(at);
        places[at] = static_cast<std::uint32_t>(row + 1);
      }
    }
    // A name written in a Python source is one object everywhere, so its address finds the member.
    [[nodiscard]] const FieldAccess* Find(PyObject* key) const {
      for (std::size_t at = Place(key); places[at] != 0; at = Next(at))
        if (rows[places[at] - 1].name == key) return &rows[places[at] - 1].access;
      if (!PyUnicode_Check(key)) return nullptr;
      const auto found = by_text.find(TextOf(key));
      return found == by_text.end() ? nullptr : &rows[found->second].access;
    }

   private:
    [[nodiscard]] std::size_t Place(const PyObject* name) const {
      return (reinterpret_cast<std::uintptr_t>(name) >> 4) * 0x9E3779B1u >> 7 & (places.size() - 1);
    }
    [[nodiscard]] std::size_t Next(std::size_t at) const { return (at + 1) & (places.size() - 1); }

    std::vector<std::uint32_t> places = std::vector<std::uint32_t>(16);  // by the address of a name: 1 + its row, 0: nothing
    std::unordered_map<std::string_view, std::size_t> by_text;           // the literals the binding was written with
  };
  // One for the one Python class this record has in the process. Never destroyed: Python may still ask at the very end.
  static Fields& Members() {
    static auto* const members = new Fields;
    return *members;
  }
  [[nodiscard]] static std::string_view TextOf(PyObject* text) {
    Py_ssize_t size = 0;
    const char* const letters = PyUnicode_AsUTF8AndSize(text, &size);
    if (!letters) throw pybind11::error_already_set();
    return {letters, static_cast<std::size_t>(size)};
  }

  // What direct_mapping.hpp asks.
  struct Mapping {
    static PyObject* Get(PyObject* self, PyObject* key) {
      const Fields& fields = Members();
      const Record& record = detail::ObjectIn<Record>(self);
      if (const FieldAccess* const access = fields.Find(key))
        return access->has(record) ? access->get(record).release().ptr() : nullptr;
      if (fields.others && PyUnicode_Check(key))
        if (const auto* const value = (record.*fields.others).Find(TextOf(key))) return FromJson(*value).release().ptr();
      return nullptr;
    }
    static bool Has(PyObject* self, PyObject* key) {
      const Fields& fields = Members();
      const Record& record = detail::ObjectIn<Record>(self);
      if (const FieldAccess* const access = fields.Find(key)) return access->has(record);
      return fields.others && PyUnicode_Check(key) && (record.*fields.others).Contains(TextOf(key));
    }
    static void Set(PyObject* self, PyObject* key, PyObject* value) { Put(detail::ObjectIn<Record>(self), key, value); }
    static bool Erase(PyObject* self, PyObject* key) {
      const Fields& fields = Members();
      Record& record = detail::ObjectIn<Record>(self);
      if (const FieldAccess* const access = fields.Find(key)) {
        if (!access->has(record)) return false;
        access->erase(record);
        return true;
      }
      return fields.others && PyUnicode_Check(key) && (record.*fields.others).Erase(TextOf(key));
    }
    static Py_ssize_t Size(PyObject* self) {
      const Fields& fields = Members();
      const Record& record = detail::ObjectIn<Record>(self);
      std::size_t count = fields.others ? (record.*fields.others).Size() : 0;
      for (const Row& row : fields.rows) count += row.access.has(record);
      return static_cast<Py_ssize_t>(count);
    }
    static pybind11::list Keys(PyObject* self) {
      return Collect(self, [](pybind11::object name, const auto&) { return name; });
    }
    static pybind11::list Values(PyObject* self) {
      return Collect(self, [](const pybind11::object&, const auto& read) { return read(); });
    }
    static pybind11::list Items(PyObject* self) {
      return Collect(self, [](const pybind11::object& name, const auto& read) { return pybind11::make_tuple(name, read()); });
    }

   private:
    // Every member that is there: its name, and a function that reads it.
    template <typename Choose>
    static pybind11::list Collect(PyObject* self, Choose&& choose) {
      const Fields& fields = Members();
      const Record& record = detail::ObjectIn<Record>(self);
      pybind11::list chosen;
      for (const Row& row : fields.rows) {
        if (!row.access.has(record)) continue;
        const auto name = pybind11::reinterpret_borrow<pybind11::object>(row.name);
        chosen.append(choose(name, [&] { return row.access.get(record); }));
      }
      if (fields.others)
        for (const auto& member : (record.*fields.others).Members())
          chosen.append(choose(pybind11::str(member.first), [&] { return FromJson(member.second); }));
      return chosen;
    }
  };

  static void Put(Record& record, PyObject* key, PyObject* given) {
    const Fields& fields = Members();
    const auto value = pybind11::reinterpret_borrow<pybind11::object>(given);
    if (const FieldAccess* const access = fields.Find(key)) {
      access->set(record, value);
    } else if (fields.others && PyUnicode_Check(key)) {
      (record.*fields.others).Set(std::string(TextOf(key)), ToJson(value));
    } else {
      detail::SetMissingKey(key);
      throw pybind11::error_already_set();
    }
  }
  static void Fill(Record& record, const pybind11::dict& values) {
    for (auto item : values) Put(record, item.first.ptr(), item.second.ptr());
  }

  template <typename Item>
  static std::shared_ptr<std::vector<Item>> NewList(const pybind11::object& given) {
    return std::make_shared<std::vector<Item>>(ItemsFrom<Item>(given));
  }
  template <typename Value>
  static void RefuseParts() {
    static_assert(!kPointsInside<Value>,
                  "a record or class inside a record is a std::shared_ptr member and is bound with Shared, or with Part if "
                  "nobody ever replaces it (see above)");
  }

  template <typename Pointer>
  RecordClass& AddShared(const char* name, Pointer Record::* member, std::function<bool(const Record&)> has) {
    using Value = typename Pointer::element_type;
    using Plain = std::remove_const_t<Value>;
    std::function<void(Record&, const pybind11::dict&)> deepen;
    if constexpr (!std::is_const_v<Value>) {
      // A constant part is shared by copies as well; one that can change is copied with its owner.
      deepen = [member](Record& copy, const pybind11::dict& memo) {
        auto& part = copy.*member;
        if (!part) return;
        const pybind11::object face = pybind11::cast(part);
        if (pybind11::hasattr(face, "__deepcopy__")) {
          part = pybind11::module_::import("copy").attr("deepcopy")(face, memo).template cast<std::shared_ptr<Value>>();
        } else if constexpr (std::is_copy_constructible_v<Value>) {
          part = std::make_shared<Value>(*part);
        }
      };
    }
    // A constant row of plain values (std::shared_ptr<const Json>) has a caster of its own, a class is held without the const.
    using Held = std::conditional_t<kBoundClass<Plain>, Plain, Value>;
    return Add(name, {std::move(has), [member](const Record& record) { return detail::Give(record.*member); },
                      [name, member](Record& record, const pybind11::object& value) {
                        record.*member = value.is_none() ? nullptr : detail::MemberFrom<std::shared_ptr<Held>>(name, value);
                      },
                      [member](Record& record) { (record.*member).reset(); }, std::move(deepen)});
  }

  RecordClass& Add(const char* name, FieldAccess access) {
    Members().Add(name, std::move(access));
    return *this;
  }

  Class type_;
};

// A map in insertion order whose entries are shared with the calculations. Its owner holds it by std::shared_ptr as well:
//   std::shared_ptr<AircraftTable> aircraft = std::make_shared<AircraftTable>();
//   type.def_readwrite("aircraft", &Engine::aircraft)
template <typename Value, typename Key = std::string>
using Table = foundation::records::OrderedMap<Key, std::shared_ptr<Value>>;

template <typename Value, typename Key = std::string>
pybind11::class_<Table<Value, Key>, std::shared_ptr<Table<Value, Key>>> BindTable(pybind11::handle scope, const char* name) {
  namespace py = pybind11;
  using Map = Table<Value, Key>;
  struct Place {
    static Map& Of(PyObject* self) { return detail::ObjectIn<Map>(self); }
  };
  py::class_<Map, std::shared_ptr<Map>> type(scope, name);
  type.def(py::init([](const py::object& given) {
        auto table = std::make_shared<Map>();
        if (!given.is_none()) detail::FillFrom(*table, given);
        return table;
      }), py::arg("given") = py::none())
      .def("clear", [](Map& table) { table.Clear(); })
      .def("copy", [](const Map& table) { return std::make_shared<Map>(table); })
      .def("__copy__", [](const Map& table) { return std::make_shared<Map>(table); })
      // The records are copied too, as copy.deepcopy did with a dict of dicts.
      .def("__deepcopy__", [](const Map& table, const py::dict& memo) {
        auto copy = std::make_shared<Map>();
        const py::object deepcopy = py::module_::import("copy").attr("deepcopy");
        for (const auto& entry : table) {
          const py::object face = py::cast(entry.second);
          if (py::hasattr(face, "__deepcopy__")) {
            copy->Set(entry.first, deepcopy(face, memo).template cast<std::shared_ptr<Value>>());
          } else if constexpr (std::is_copy_constructible_v<Value>) {
            copy->Set(entry.first, entry.second ? std::make_shared<Value>(*entry.second) : nullptr);
          } else {
            throw py::type_error("the entries of this table cannot be copied");
          }
        }
        return copy;
      });
  detail::AddDictBehaviour<detail::MapMapping<Map, Place>>(type);
  detail::AcceptDict<Map>();
  return type;
}

}  // namespace aerodt::communication::python
