#pragma once

// Python objects inside C++ objects: how C++ code calls them, and how the garbage collector gets to see them.
//
// Calls. `CallPython<double>("advance", seat.attr("advance"), aircraft, seconds)` works on any thread, with or without the
// interpreter lock. An error the calculations may survive arrives as a foundation::records::Problem (records/problem.hpp),
// every other Python error as pybind11::error_already_set; both become the same Python exception again at the border.
//
// References. A C++ object that keeps a Python object hides that reference from the garbage collector: an engine that holds a
// seat which knows its engine is never freed, and a day is hundreds of megabytes. A class that keeps Python objects derives
// from HoldsPython and is bound with `CollectsCycles<Class>()`:
//
//   py::class_<ReplaceableEngine>(module, "ScenarioEngine", CollectsCycles<ReplaceableEngine>())

#include <pybind11/pybind11.h>

#include <memory>
#include <string>
#include <type_traits>
#include <typeinfo>
#include <utility>

#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/foundation/records/problem.hpp"

namespace aerodt::communication::python {

// ---- errors ------------------------------------------------------------------------------------

// A Python error of a kind that C++ code may survive. If nobody does, it goes on as the same Python exception.
class PythonProblem final : public foundation::records::Problem {
 public:
  PythonProblem(foundation::records::ProblemKind kind, std::string text, pybind11::error_already_set original)
      : Problem(kind, std::move(text)), original_(std::move(original)) {}
  [[nodiscard]] const pybind11::error_already_set& Original() const { return original_; }
  // Any number of times: error_already_set::restore() may be called once only, for all copies of the error together.
  void Restore() const {
    PyErr_Restore(original_.type().inc_ref().ptr(), original_.value().inc_ref().ptr(), original_.trace().inc_ref().ptr());
  }

 private:
  pybind11::error_already_set original_;
};

// Throws what a Python call raised: a Problem if C++ code may survive it, the error itself otherwise. Under the lock.
[[noreturn]] void ThrowPythonError(pybind11::error_already_set error);

// ---- calls -------------------------------------------------------------------------------------

namespace detail {

template <typename Value>
concept KnowsItsOwner = requires(Value& value) { value.shared_from_this(); };

// An argument as Python has to see it: an object of the day is the object itself, never a copy.
template <typename Argument>
decltype(auto) Hand(Argument&& argument) {
  namespace py = pybind11;
  using Value = std::remove_cvref_t<Argument>;
  using Object = std::remove_cv_t<std::remove_pointer_t<Value>>;
  if constexpr (!std::is_class_v<Object> || std::is_base_of_v<py::arg, Object> || !kBoundClass<Object>) {
    return std::forward<Argument>(argument);
  } else if constexpr (std::is_pointer_v<Value> || std::is_lvalue_reference_v<Argument>) {
    static_assert(KnowsItsOwner<Object>,
                  "Python would get a copy of this object: hand over the std::shared_ptr, or derive the class from "
                  "std::enable_shared_from_this");
    if constexpr (std::is_pointer_v<Value>) {
      return py::cast(const_cast<Object*>(argument), py::return_value_policy::reference);
    } else {
      return py::cast(const_cast<Object*>(&argument), py::return_value_policy::reference);
    }
  } else {
    return py::cast(std::move(argument));  // a value made for this call: Python keeps it
  }
}

[[noreturn]] void RefuseAnswer(const char* asked, const pybind11::object& answer, const std::type_info& wanted);

template <typename Result>
Result Take(const char* asked, const pybind11::object& answer) {
  static_assert(!std::is_pointer_v<Result> && !std::is_reference_v<Result>,
                "the answer belongs to Python: take a value or a std::shared_ptr");
  if constexpr (std::is_same_v<Result, bool>) {
    // `if engine._clear(...)`: any object is true or false.
    const int truth = PyObject_IsTrue(answer.ptr());
    if (truth < 0) throw pybind11::error_already_set();
    return truth == 1;
  } else {
    // A dict becomes a record through a temporary object. It lives until the end of this function; without this line until the
    // bound function returns that began the run, and on a thread of our own the conversion would fail.
    const pybind11::detail::loader_life_support temporaries;
    try {
      return answer.template cast<Result>();
    } catch (const pybind11::cast_error&) {
      RefuseAnswer(asked, answer, typeid(Result));
    }
  }
}

}  // namespace detail

// `asked` names the function in an error text.
template <typename Result, typename... Arguments>
Result CallPython(const char* asked, const pybind11::handle& function, Arguments&&... arguments) {
  const pybind11::gil_scoped_acquire lock;
  try {
    const pybind11::object answer = function(detail::Hand(std::forward<Arguments>(arguments))...);
    if constexpr (!std::is_void_v<Result>) return detail::Take<Result>(asked, answer);
  } catch (pybind11::error_already_set& error) {
    ThrowPythonError(std::move(error));
  } catch (const pybind11::cast_error& problem) {
    // An argument Python cannot take is a mistake in the program, not one of the errors an engine survives (pybind11 makes it a
    // std::runtime_error).
    PyErr_Format(PyExc_TypeError, "%s: %s", asked, problem.what());
    throw pybind11::error_already_set();
  }
}

namespace detail {

// A value on its way into a member. One that does not fit is a TypeError that says where.
template <typename Value>
[[nodiscard]] Value MemberFrom(const char* name, const pybind11::object& value) {
  try {
    return value.cast<Value>();
  } catch (const pybind11::cast_error&) {
    PyErr_Format(PyExc_TypeError, "'%s' cannot be %R", name, value.ptr());
    throw pybind11::error_already_set();
  }
}

}  // namespace detail

// ---- the C++ object in a Python object, and back ------------------------------------------------

namespace detail {

// For what Python calls without pybind11 in between: a C++ exception becomes the Python error it stands for, and `failed` is
// the answer.
template <typename Answer, typename Body>
Answer Guarded(Answer failed, Body&& body) {
  try {
    return body();
  } catch (...) {
    pybind11::detail::try_translate_exceptions();
    return failed;
  }
}

// The C++ object inside `self`, which is an instance of `bound`, the Python class of `Class`, or of a class derived from it.
template <typename Class>
[[nodiscard]] Class& ObjectIn(PyObject* self, const PyTypeObject* bound) {
  auto* const instance = reinterpret_cast<pybind11::detail::instance*>(self);
  bool direct = instance->simple_layout;
  if (direct && Py_TYPE(self) != bound) {  // a Python class derived from it, or a C++ one, whose object may begin elsewhere
    const auto& bases = pybind11::detail::all_type_info(Py_TYPE(self));
    direct = bases.size() == 1 && bases.front()->type == bound;
  }
  if (!direct) return pybind11::handle(self).cast<Class&>();
  if (!instance->simple_value_holder[0]) throw pybind11::type_error("the constructor of this object was not called");
  return *static_cast<Class*>(instance->simple_value_holder[0]);
}
template <typename Class>
[[nodiscard]] Class& ObjectIn(PyObject* self) {
  static const PyTypeObject* const bound = pybind11::detail::get_type_info(typeid(Class))->type;
  return ObjectIn<Class>(self, bound);
}

// An engine that another thread flies at this moment answers no question of Python: its tables are changing. Such a class has a
// method CheckThread that throws. Every attribute, list, map and method bound with the headers of this folder asks it first.
template <typename Class>
void CheckThread(const Class& object) {
  if constexpr (requires { object.CheckThread(); }) object.CheckThread();
}

template <typename Value>
[[nodiscard]] pybind11::object Give(const Value& value) {
  return pybind11::cast(value);
}
// The object somebody in Python holds already, or a new one.
template <typename Value>
[[nodiscard]] pybind11::object Give(const std::shared_ptr<Value>& value) {
  using Plain = std::remove_const_t<Value>;
  if (!value) return pybind11::none();
  if constexpr (!kBoundClass<Plain>) {
    return pybind11::cast(value);  // a row of the log and its like, with a caster of their own
  } else {
    if constexpr (!std::is_polymorphic_v<Plain>) {
      static const PyTypeObject* known = nullptr;
      if (!known)
        if (const auto* const info = pybind11::detail::get_type_info(typeid(Plain))) known = info->type;
      const auto look = [&](pybind11::detail::instance_map& all) -> PyObject* {
        for (auto [at, end] = all.equal_range(value.get()); at != end; ++at) {
          auto* const candidate = reinterpret_cast<PyObject*>(at->second);
          if (Py_TYPE(candidate) == known) return Py_NewRef(candidate);
        }
        return nullptr;
      };
      if (PyObject* const held = pybind11::detail::with_instance_map(value.get(), look))
        return pybind11::reinterpret_steal<pybind11::object>(held);
    }
    return pybind11::cast(std::const_pointer_cast<Plain>(value));
  }
}
template <typename Value>
[[nodiscard]] pybind11::object Give(const foundation::records::PartPtr<Value>& value) {
  return Give(static_cast<const std::shared_ptr<Value>&>(value));
}

}  // namespace detail

// A Python object that a C++ object keeps, and that any thread may let go of, with the interpreter lock or without. Whoever uses
// the object holds the lock.
class HeldObject {
 public:
  explicit HeldObject(pybind11::object object) : object_(std::move(object)) {}
  ~HeldObject() {
    const pybind11::gil_scoped_acquire lock;
    object_ = pybind11::object();
  }
  HeldObject(const HeldObject&) = delete;
  HeldObject& operator=(const HeldObject&) = delete;

  [[nodiscard]] const pybind11::object& Get() const { return object_; }
  // One of its attributes, None when it does not have it.
  [[nodiscard]] pybind11::object Attribute(const char* name) const {
    return pybind11::getattr(object_, name, pybind11::none());
  }

 private:
  pybind11::object object_;
};

// ---- references --------------------------------------------------------------------------------

class HoldsPython {
 public:
  // Calls `visit` once for every Python reference this object owns (Py_VISIT). Runs inside the collector, with the interpreter
  // lock, while another thread may be flying this very engine without it: read only members that change under the lock, and
  // take no other lock.
  virtual int VisitPython(visitproc visit, void* arg) const = 0;
  // Lets go of them; the object was found to be garbage.
  virtual void ReleasePython() = 0;

 protected:
  ~HoldsPython() = default;
};

namespace detail {

// The C++ object inside a Python object; null while it is being made or taken apart.
template <typename Class>
[[nodiscard]] Class* InsideOf(PyObject* self) {
  namespace pd = pybind11::detail;
  auto* const instance = reinterpret_cast<pd::instance*>(self);
  if (!instance->simple_layout && !instance->nonsimple.values_and_holders) return nullptr;
  const auto held = instance->get_value_and_holder(pd::get_type_info(typeid(Class)), false);
  return held.inst && held.holder_constructed() ? held.template value_ptr<Class>() : nullptr;
}

}  // namespace detail

// For the class_ of a class that derives from HoldsPython. Not together with py::dynamic_attr(): a Python subclass has a
// __dict__ of its own.
template <typename Class>
[[nodiscard]] pybind11::custom_type_setup CollectsCycles() {
  static_assert(std::is_base_of_v<HoldsPython, Class>);
  return pybind11::custom_type_setup([](PyHeapTypeObject* heap_type) {
    PyTypeObject& type = heap_type->ht_type;
    if (type.tp_traverse) pybind11::pybind11_fail("CollectsCycles and dynamic_attr do not go together");
    type.tp_flags |= Py_TPFLAGS_HAVE_GC;
    type.tp_traverse = [](PyObject* self, visitproc visit, void* arg) -> int {
      Py_VISIT(Py_TYPE(self));
      const Class* const object = detail::InsideOf<Class>(self);
      return object ? object->VisitPython(visit, arg) : 0;
    };
    type.tp_clear = [](PyObject* self) -> int {
      if (Class* const object = detail::InsideOf<Class>(self)) object->ReleasePython();
      return 0;
    };
  });
}

}  // namespace aerodt::communication::python
