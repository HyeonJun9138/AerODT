#pragma once

// A std::vector inside a C++ object, used from Python like a list.
//
//   BindList<Geodetic>(module, "PlaceList");                       // in every binding that has such a member
//   type.def_property("points", ReadList(&Phase::points), WriteList(&Phase::points));
//
// The list is live: `phase.points[0]` converts one entry, not the whole path, and
// `route.phases.insert(1, phase)` changes the route. The view keeps the object it belongs to alive.
// What Python gives as a plain list from a list stays one here: a slice, a sum, a copy. Iterating
// walks over the entries as they were when it began; `reversed(...)` converts one entry after the
// other, so that looking for the latest event does not make 20,000 of them.
//
// An entry is a value that is converted (a place, a number) or a std::shared_ptr of a record; records by value would arrive as
// copies and do not compile.
//
// Two things a list can and this cannot: `isinstance(x, list)` is False (`MutableSequence` is True),
// and json.dumps does not know it; `list(x)` first.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <algorithm>
#include <iterator>
#include <memory>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {

template <typename Item>
class ListView {
 public:
  ListView(std::shared_ptr<const void> owner, std::vector<Item>* items) : owner_(std::move(owner)), items_(items) {}
  [[nodiscard]] std::vector<Item>& Items() const { return *items_; }

 private:
  std::shared_ptr<const void> owner_;
  std::vector<Item>* items_;
};

template <typename Item>
[[nodiscard]] std::vector<Item> ItemsFrom(const pybind11::handle& given) {
  std::vector<Item> items;
  for (auto item : given) items.push_back(item.cast<Item>());
  return items;
}
template <typename Item>
[[nodiscard]] pybind11::list ToList(const std::vector<Item>& items) {
  pybind11::list all(items.size());
  for (std::size_t at = 0; at < items.size(); ++at) all[at] = detail::Give(items[at]);
  return all;
}

// The two halves of a property that is a list. The owner must be held by std::shared_ptr.
template <typename Owner, typename Item>
[[nodiscard]] auto ReadList(std::vector<Item> Owner::* member) {
  return [member](const std::shared_ptr<Owner>& self) { return ListView<Item>(self, &((*self).*member)); };
}
template <typename Owner, typename Item>
[[nodiscard]] auto WriteList(std::vector<Item> Owner::* member) {
  return [member](Owner& self, const pybind11::object& given) { self.*member = ItemsFrom<Item>(given); };
}

// A list that is an object of its own, `std::shared_ptr<std::vector<Item>>`. The view keeps the list alive and not its owner,
// and `kept = engine.events` is still the old list after `engine.events = [...]`. The lists of an engine are bound with this: a
// view that keeps the engine alive keeps the whole day.
template <typename Class, typename... Options, typename Owner, typename Item>
void DefineList(pybind11::class_<Class, Options...>& type, const char* name,
                std::shared_ptr<std::vector<Item>> Owner::* member) {
  type.def_property(
      name,
      [member](const Class& self) {
        detail::CheckThread(self);
        return ListView<Item>(self.*member, (self.*member).get());
      },
      [member](Class& self, const pybind11::object& given) {
        detail::CheckThread(self);
        self.*member = std::make_shared<std::vector<Item>>(ItemsFrom<Item>(given));
      });
}

namespace detail {

// `points[3]`, `len(points)` and `for p in points` are asked thousands of times in one tick, so they go straight into the type
// as in direct_mapping.hpp. A slice and everything else goes through the bound functions.
template <typename Item>
class DirectList {
 public:
  static void Install(PyObject* type) {
    auto* const heap = reinterpret_cast<PyHeapTypeObject*>(type);
    heap->as_mapping.mp_subscript = &Subscript;
    heap->as_mapping.mp_length = &Length;
    heap->as_sequence.sq_length = &Length;
    heap->as_sequence.sq_item = &At;
    heap->ht_type.tp_iter = &Walk;
    PyType_Modified(&heap->ht_type);
  }

 private:
  static std::vector<Item>& Items(PyObject* self) { return ObjectIn<ListView<Item>>(self).Items(); }
  static Py_ssize_t Length(PyObject* self) {
    return Guarded<Py_ssize_t>(-1, [&] { return static_cast<Py_ssize_t>(Items(self).size()); });
  }
  static PyObject* At(PyObject* self, Py_ssize_t at) {
    return Guarded<PyObject*>(nullptr, [&] {
      const auto& items = Items(self);
      if (at < 0 || at >= static_cast<Py_ssize_t>(items.size())) throw pybind11::index_error("list index out of range");
      return Give(items[static_cast<std::size_t>(at)]).release().ptr();
    });
  }
  static PyObject* Subscript(PyObject* self, PyObject* where) {
    if (!PyLong_CheckExact(where)) {
      PyObject* const general = PyObject_GetAttrString(reinterpret_cast<PyObject*>(Py_TYPE(self)), "__getitem__");
      if (!general) return nullptr;
      PyObject* const part = PyObject_CallFunctionObjArgs(general, self, where, nullptr);
      Py_DECREF(general);
      return part;
    }
    const Py_ssize_t at = PyLong_AsSsize_t(where);
    if (at == -1 && PyErr_Occurred()) return nullptr;
    return At(self, at < 0 ? at + Length(self) : at);
  }
  static PyObject* Walk(PyObject* self) {
    return Guarded<PyObject*>(nullptr, [&] { return PyObject_GetIter(ToList(Items(self)).ptr()); });
  }
};

}  // namespace detail

template <typename Item>
pybind11::class_<ListView<Item>> BindList(pybind11::handle scope, const char* name) {
  static_assert(!kPointsInside<Item>, "Python would get copies of the entries: make the list one of std::shared_ptr");
  namespace py = pybind11;
  using View = ListView<Item>;
  const auto place = [](const View& view, py::ssize_t at, const char* message) {
    const auto count = static_cast<py::ssize_t>(view.Items().size());
    if (at < 0) at += count;
    if (at < 0 || at >= count) throw py::index_error(message);
    return static_cast<std::size_t>(at);
  };
  // For the rare calls that a list has and a vector does not: done by a list, then taken over. What was in the list before is
  // not converted back but stays the entry it was: `del engine.events[:5000]` leaves the other events what they are.
  const auto by_list = [](const char* method) {
    return [method](const View& view, const py::args& args, const py::kwargs& named) {
      const py::list before = ToList(view.Items());
      std::unordered_map<const PyObject*, std::size_t> place_of;
      for (std::size_t at = 0; at < before.size(); ++at)
        place_of.emplace(PyList_GET_ITEM(before.ptr(), static_cast<py::ssize_t>(at)), at);
      py::list after = before.attr("copy")();
      py::object answer = after.attr(method)(*args, **named);
      std::vector<Item> items;
      items.reserve(after.size());
      for (const py::handle entry : after) {
        const auto known = place_of.find(entry.ptr());
        items.push_back(known != place_of.end() ? view.Items().at(known->second) : entry.cast<Item>());
      }
      view.Items() = std::move(items);
      return answer;
    };
  };
  const auto as_list = [](const py::object& other) -> py::object {
    return py::isinstance<View>(other) ? py::object(ToList(other.cast<const View&>().Items())) : other;
  };

  if (const py::handle known = py::detail::get_type_handle(typeid(View), false)) {  // lists of these are in use elsewhere too
    scope.attr(name) = known;
    return py::reinterpret_borrow<py::class_<View>>(known);
  }
  py::class_<View> type(scope, name);
  type.def("__len__", [](const View& view) { return view.Items().size(); })
      .def("__getitem__", [place](const View& view, py::ssize_t at) {
        return detail::Give(view.Items()[place(view, at, "list index out of range")]);
      })
      .def("__getitem__", [](const View& view, const py::slice& range) {
        py::ssize_t start = 0, stop = 0, step = 0, count = 0;
        if (!range.compute(static_cast<py::ssize_t>(view.Items().size()), &start, &stop, &step, &count))
          throw py::error_already_set();
        py::list part(static_cast<std::size_t>(count));
        for (py::ssize_t at = 0; at < count; ++at, start += step)
          part[static_cast<std::size_t>(at)] = detail::Give(view.Items()[static_cast<std::size_t>(start)]);
        return part;
      })
      .def("__setitem__", [place](const View& view, py::ssize_t at, const py::object& value) {
        auto item = value.cast<Item>();
        view.Items()[place(view, at, "list assignment index out of range")] = std::move(item);
      })
      .def("__setitem__", [by_list](const View& view, const py::slice& range, const py::object& values) {
        by_list("__setitem__")(view, py::make_tuple(range, values), py::dict());
      })
      .def("__delitem__", [by_list](const View& view, const py::slice& range) {  // `del engine.events[:5000]`
        auto& items = view.Items();
        py::ssize_t start = 0, stop = 0, step = 0, count = 0;
        if (!range.compute(static_cast<py::ssize_t>(items.size()), &start, &stop, &step, &count))
          throw py::error_already_set();
        if (step != 1) {
          by_list("__delitem__")(view, py::make_tuple(range), py::dict());
          return;
        }
        const auto first = items.begin() + start;
        // Let go of after the list is whole again: that can run Python code, and it may look at this list.
        const std::vector<Item> gone(std::make_move_iterator(first), std::make_move_iterator(first + count));
        items.erase(first, first + count);
      })
      .def("__delitem__", [by_list](const View& view, const py::object& where) {
        by_list("__delitem__")(view, py::make_tuple(where), py::dict());
      })
      .def("append", [](const View& view, const py::object& value) { view.Items().push_back(value.cast<Item>()); })
      .def("extend", [](const View& view, const py::object& values) {
        auto more = ItemsFrom<Item>(values);
        view.Items().insert(view.Items().end(), std::make_move_iterator(more.begin()), std::make_move_iterator(more.end()));
      })
      .def("insert", [](const View& view, py::ssize_t at, const py::object& value) {
        const auto count = static_cast<py::ssize_t>(view.Items().size());
        at = std::clamp<py::ssize_t>(at < 0 ? at + count : at, 0, count);
        view.Items().insert(view.Items().begin() + at, value.cast<Item>());
      })
      .def("pop", [place](const View& view, py::ssize_t at) {
        if (view.Items().empty()) throw py::index_error("pop from empty list");
        const auto index = place(view, at, "pop index out of range");
        py::object item = detail::Give(view.Items()[index]);
        view.Items().erase(view.Items().begin() + static_cast<std::ptrdiff_t>(index));
        return item;
      }, py::arg("index") = -1)
      .def("clear", [](const View& view) { view.Items().clear(); })
      .def("remove", by_list("remove"))
      .def("reverse", by_list("reverse"))
      .def("sort", by_list("sort"))
      .def("index", [](const View& view, const py::args& args) { return ToList(view.Items()).attr("index")(*args); })
      .def("count", [](const View& view, const py::object& value) { return ToList(view.Items()).attr("count")(value); })
      .def("copy", [](const View& view) { return ToList(view.Items()); })
      .def("__iter__", [](const View& view) { return py::iter(ToList(view.Items())); })
      .def("__contains__", [](const View& view, const py::object& value) { return ToList(view.Items()).contains(value); })
      .def("__add__", [as_list](const View& view, const py::object& other) {
        return ToList(view.Items()).attr("__add__")(as_list(other));
      }, py::is_operator())
      .def("__radd__", [](const View& view, const py::list& other) { return other.attr("__add__")(ToList(view.Items())); },
           py::is_operator())
      .def("__iadd__", [](const py::object& self, const py::object& values) {
        self.attr("extend")(values);
        return self;
      })
      .def("__mul__", [](const View& view, const py::object& times) { return ToList(view.Items()).attr("__mul__")(times); },
           py::is_operator())
      .def("__eq__", [as_list](const View& view, const py::object& other) {
        return py::reinterpret_borrow<py::object>(ToList(view.Items()).attr("__eq__")(as_list(other)));
      }, py::is_operator())
      .def("__repr__", [](const View& view) { return py::repr(ToList(view.Items())); })
      .def("__copy__", [](const View& view) { return ToList(view.Items()); })
      .def("__deepcopy__", [](const View& view, const py::object& memo) {
        return py::module_::import("copy").attr("deepcopy")(ToList(view.Items()), memo);
      })
      .def("__reduce__", [](const View& view) {
        return py::make_tuple(py::module_::import("builtins").attr("list"), py::make_tuple(ToList(view.Items())));
      });
  type.attr("__hash__") = py::none();
  py::module_::import("collections.abc").attr("MutableSequence").attr("register")(type);
  detail::DirectList<Item>::Install(type.ptr());
  return type;
}

}  // namespace aerodt::communication::python
