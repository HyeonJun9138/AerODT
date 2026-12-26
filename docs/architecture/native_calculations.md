# C++ 계산

AerODT의 계산은 C++에 있다. 비행체 운용, 다수 운항, 경로와 스케줄, 최적화, 제어, 센서, 위성, 드론이 모두 해당한다.
Python은 웹 서버와 계정, 설정과 DB, 외부 서비스 연결, 학습과 추론(PyTorch, ONNX), 자산 제작 도구를 맡는다.
결정과 이유는 [2026-12-24 결정](../adr/20261224_native_calculations.md)에, 모듈별로 옮긴 기록은
[LEDGER.md](../migration/native_core/LEDGER.md)에 있다.

## 1. 한 계산은 어떻게 놓이는가

계산은 그것을 쓰는 Python 파일이 있던 폴더 안에 둔다. Python 파일은 이름을 넘겨주는 몇 줄로 남는다. 그래서 부르는 쪽은
계산이 어느 언어로 쓰였는지 몰라도 된다. 새 계산도 같은 모양이다. 폴더는 [공동 개발 규칙](../../CONTRIBUTING.md) 2절의 순서로 고른다.

```text
engine/simulation/
  arrival_sequence.py                                          이름을 넘겨주는 몇 줄
  include/aerodt/engine/simulation/arrival_sequence.hpp        공개 선언
  src/arrival_sequence.cpp                                     계산. 길면 src/arrival_sequence_<부분>.cpp로 나눈다
  bindings/arrival_sequence.cpp                                Python에 내보내기
tests/native_parity/cases/arrival_sequence.py                  비교 입력
tests/native_parity/records/arrival_sequence.json.gz           남겨 둔 답. compare.py --record가 쓴다
tests/web_live/test_psu_sequencing.py                          시험
```

- `src/`와 `include/`에는 pybind11도 `Python.h`도 없다. Python과 만나는 곳은 `bindings/` 하나다.
- include 경로는 이름공간과 같다. `aerodt/solutions/aam/mission/traffic_awareness.hpp`는 `aerodt::solutions::aam::mission`이다.
- 바인딩 파일의 이름이 모듈 이름이다. 저장소 안에 같은 이름이 둘이면 앞에 폴더 이름을 붙인다(`simulation_uam_energy`).
- 빌드는 소스를 이름으로 찾는다. `<이름>.hpp`에 선언한 것은 `<이름>.cpp`나 `<이름>_<부분>.cpp`에 둔다. 다른 이름이면
  컴파일되지 않아 링크 오류(LNK2019)로 끝난다. CMake나 다른 목록에 파일을 더 적을 일은 없다.
- 한 이름공간에 같은 이름의 타입이나 `inline` 함수를 둘 두지 않는다. 서로 다른 파일에 있으면 컴파일러가 알리지 않고, 계산이 맞아도
  메모리가 깨질 수 있다. `tests/foundation/test_native_names.py`가 찾아낸다.
- 타입과 함수는 `PascalCase`, 변수와 필드는 단위 접미사를 붙인 `lower_snake_case`(`_m`, `_s`, `_mps`, `_deg`), private 필드는
  뒤에 `_`, 상수는 `kName`이다. 한 줄은 128자까지, 들여쓰기 2칸, 줄 끝은 LF다.
- C++20만 쓰고 바깥 라이브러리를 더하지 않는다. MSVC와 GCC에서 모두 컴파일돼야 한다. 서버 이미지의 GCC 12에는 `<format>`이
  없으니 글은 `std::to_string`과 `numeric::FixedText`로 만든다. 저장소에 들어 있는 바깥 코드는 Python과 잇는
  `third_party/pybind11` 하나다.
- 새 파일(Python, `include/`, `src/`, `bindings/`)은 다른 파일과 마찬가지로 `platform/modules/<id>.module.json` 한 곳의
  `owns`에 적는다. 그 폴더가 이미 적혀 있으면 더 적지 않는다. 빠뜨려도 시험은 알리지 않는다.

## 2. 빌드

Windows에는 Visual Studio 2022(Build Tools도 된다)의 "C++를 사용한 데스크톱 개발"이 필요하다. CMake와 Ninja는 거기에 들어 있다.
Linux에는 g++, cmake, ninja가 필요하다.

| 명령 | 하는 일 |
|---|---|
| `python main.py` | 서버를 켜기 전에 C++ 소스가 지난 빌드와 같은지 보고, 다르면 다시 빌드한다 |
| `python tools/build_calculation.py --all --jobs 12` | 프로그램이 불러오는 계산 전체. 바뀐 것만 컴파일한다 |
| `python tools/build_calculation.py arrival_sequence --run python -m pytest -q tests/web_live/test_psu_sequencing.py` | 한 계산만 빌드해 그것으로 명령을 돌린다. 나머지는 전체 빌드에서 온다 |
| `python tools/build_calculation.py --all --portable` | 아무것도 만들지 않고, GCC가 거절할 곳을 clang으로 찾는다 |
| `python tools/build_calculation.py --all --sanitize --run python tests/native_parity/compare.py 이름 --reference .` | 메모리 밖을 읽거나 쓰는 첫 순간에 멈추는 느린 빌드로 비교한다. 다른 시험이 못 보는 잘못이 여기서 드러난다. C++를 고친 뒤 한 번 돌린다 |
| `python tools/build_native.py` | CMake로 비행 모델, 확장 모듈, C++ 시험까지 전부. 프로그램은 비행 모델을 `bin/vehicle_models` 한 곳에서만 읽고, 이 명령이 그 폴더를 채운다 |
| `python tools/build_native.py --debug --test` | 실행 중 검사를 넣은 디버그 빌드를 따로 만들고 C++ 시험을 돌린다 |

소스가 달라진 것을 알고 스스로 빌드하는 것은 서버를 켤 때뿐이다. pytest와 `compare.py`는 마지막 전체 빌드를 그대로 쓰고,
소스와 다르면 그렇다고 알린다. C++를 고쳤으면 먼저 `--all`로 빌드하거나 위처럼 `--run`을 붙인다.

결과는 `data/workspace/build/aerodt`에 생기고 저장소에는 들어가지 않는다. 확장 모듈 옆의 `.sources`에 무엇으로 만든 빌드인지
남는다. 거기에 들어간 파일이 달라졌거나 빌드가 중간에 끊겼으면 다음 시작 때 다시 빌드한다. 컴파일러 옵션은
`communication/python/native_module/compiler_options.json`에 있다. 서버가 켜져 있을 때 빌드해도 된다.
쓰고 있는 파일은 이름을 바꿔 두고 새 파일을 쓰며, 서버를 다시 켜면 새 계산이 된다.
폴더 이름을 바꾸거나 옮겨도 계산은 다시 컴파일하지 않는다. 비행 모델은 다음 `build_native.py` 때 CMake가 처음부터 다시 만든다.

## 3. 고치거나 더할 때

1. 동작을 바꾸지 않는 정리는 앞의 버전과 비교해 다른 결과가 0건이어야 한다. 앞의 버전을 다른 폴더에 꺼내 두고 비교한다.
   ```powershell
   git worktree add C:\AerODT_before HEAD
   $env:AERODT_REFERENCE = 'C:\AerODT_before'
   python tools/build_calculation.py arrival_sequence --run python tests/native_parity/compare.py arrival_sequence --count 5000
   ```
   앞의 버전도 C++라면 그 폴더에서 먼저 `python tools/build_calculation.py --all`을 돌린다. 고친 것을 이미 커밋했으면 `HEAD` 대신
   고치기 전의 커밋을 적는다. 그러지 않으면 고친 버전끼리 비교해 늘 0건이 나온다.
2. 동작을 바꾸는 수정은 무엇이 어떻게 달라져야 하는지 시험을 먼저 쓰고, 비교에서 달라진 것이 뜻한 것뿐인지 본다. 달라진
   입력은 8개만 보여 준다. 모두 보려면 `--show 5000`을 붙인다. 그다음 전체를 빌드하고
   `python tests/native_parity/compare.py <이름> --record --reference .`로 남겨 둔 답을 새로 적는다. 앞의 버전과 다르면
   적지 않으므로 `--reference .`로 고친 버전을 기준으로 삼는다. 빌드가 소스보다 오래되었으면 적지 않고 멈춘다.
3. 새 계산은 `cases/<이름>.py`부터 쓴다. 쓰는 법은 `compare.py` 맨 위에 있다. 실제 값의 범위와 경계(빈 입력, 같은 값, 빠진 필드,
   오류가 나는 입력)를 고루 만든다. 견줄 앞의 버전이 없으므로, 손으로 구한 값과 맞는지는 `tests/web_live/test_<이름>.py`가 보고
   답은 2번처럼 남긴다.
4. 하루 운항에 닿는 수정은 `tests/native_parity/day.py`로 하루를 통째로 비교한다.

## 4. Python과 같은 답을 내는 산술

옮길 때 마지막 비트까지 같은 답을 내도록 맞췄다. 같은 계산이 Python에도 남아 있거나 기록과 비교하는 곳에서는 계속 지킨다.
`aerodt/foundation/numeric/exact_math.hpp`, `random/mersenne_twister.hpp`, `records/json.hpp`, `records/ordered_map.hpp`를 쓴다.

| Python | C++ |
|---|---|
| `a + b * c` | 같은 순서, 같은 괄호. 항을 묶거나 공통 인수를 빼지 않는다 |
| `x**2`, `x**n`, `x**.5`, `pow` | `Power(x, 2)`. **`x * x`와 다르다**(0.05 %에서 마지막 비트). `x**.5`도 `sqrt`가 아니다 |
| `math.hypot`, `math.dist`, `abs(complex)` | `Hypot`, `Distance`. `std::hypot`은 다르다 |
| `math.sqrt`, `sin`, `cos`, `tan`, `atan2`, `exp`, `log` ... | `std::`의 같은 함수 |
| `math.radians`, `math.degrees` | `Radians`, `Degrees` |
| `a % b`, `a // b`, `divmod` | `FloorModulo`, `FloorDivide` |
| `round(x)`, `round(x, n)` | `RoundToInteger`, `RoundToDigits` |
| `sum(...)` | 실수는 `Sum`, `SumOf`, `CompensatedSum`(3.12는 오차를 보정한다). `for`로 더한 것은 그냥 `+=` |
| `math.fsum`, `statistics.mean`, `fmean` | `ExactSum`, `Mean`, `FastMean` |
| `min(a, b)`, `max(a, b)` | `MinOf(a, b)`, `MaxOf(a, b)`(같으면 앞의 것, NaN도 같게) |
| `min(items, key=...)`, `max`, `sorted`, `list.sort` | `std::min_element`, `std::max_element`, `std::stable_sort`. 같은 키에서 먼저 온 것이 이긴다 |
| `int(x)` | `static_cast<std::int64_t>(x)`(0 쪽으로) |
| `f'{x:.2f}'`, `str(x)`, `repr(x)` | `FixedText`, `ShortestText` |
| `random.Random(seed)` | `MersenneTwister`. 문자열 씨앗, `gauss`, `shuffle`, `sample`, `choices`까지 같은 순서 |
| `json.dumps` 뒤 `sha256` | `Json::Dump`, `Sha256Hex`. 이때는 `0`과 `0.0`도 구별해야 한다(`STRICT_NUMBERS`) |
| dict의 순서 | 순서가 답에 닿으면 `OrderedMap`. `std::unordered_map`을 훑어 답을 만들지 않는다 |
| `set`의 순서 | 문자열 set을 훑는 순서는 실행마다 다르다. 답이 그 순서에 기대면 원래도 정해지지 않은 답이다. ledger에 적는다 |
| `a < b < c`, `x or y`, `x and y`, `if x` | 0, 빈 문자열, 빈 목록이 거짓인 것까지 따진다. `x or y`에서 `x`가 0이면 `y`다 |
| `.get(k)`, `.get(k, d)`, `[k]` | `RealIf`/`Find`, `RealOr`(null이면 오류), `At`(없으면 `MissingField` → KeyError) |
| 예외 | `std::invalid_argument` → ValueError, `MissingField` → KeyError, `std::domain_error`는 ValueError(그중 0으로 나눈 `numeric::ZeroDivision`은 ZeroDivisionError), `std::out_of_range` → IndexError, `MissingPart` → AttributeError, `std::runtime_error` → RuntimeError |
| numpy | 원소별 계산은 같은 식을 순서대로. `np.sum`, `mean`은 8개씩 묶어 더하는 방식(pairwise)이라 `for`와 다르다. `@`, `dot`, `linalg`는 BLAS라서 마지막 비트까지 같을 수 없다. 이때만 허용 오차를 정하고 이유를 적는다 |

- `/fp:precise`, FMA 없음. `std::accumulate`, `std::reduce`, `std::lerp`, `std::hypot`, `std::round`, `std::pow`를 실수에 쓰지 않는다.
- `float`(단정밀도)를 섞지 않는다. 정수 나눗셈 `a / b`는 Python에서 실수다.

사인, 지수 같은 함수의 마지막 비트는 윈도우 버전, 리눅스, numpy가 쓰는 명령어에 따라 다르다. 그래서 남겨 둔 답은
`tests/native_parity/records/arithmetic.json`에 적힌 것과 같은 컴퓨터에서만 비교하고, 다르면 건너뛴다. 같은 컴퓨터 안에서는
Python과 C++가 같은 라이브러리를 쓰므로 비트까지 같아야 한다.

## 5. Python에 내보내기

- `bindings/<이름>.cpp`는 `aerodt/communication/python/binding.hpp`를 넣고 `AERODT_PYTHON_BINDING(<이름>) { ... }` 하나를 둔다.
  사전과 구조체는 여기서만 바꾼다. 짧은 예는 `models/bindings/uam_alignment.cpp`다.
- 가벼운 변환은 `FromRecord(const Json&)`, `ToRecord()`로 C++ 쪽에 둔다. 튜플을 돌려주던 함수는 `std::tuple`을 돌려준다.
- C++ 예외는 4절 표의 "예외"대로 Python 예외가 된다. 숫자 자리에 글이 오면 `Json`에서 읽는 값은 ValueError, `double` 인자는
  TypeError다.
- 오래 도는 계산은 변환을 마친 뒤 `py::gil_scoped_release`로 잠금을 푼다. 그래야 여러 코어가 함께 일하고 화면이 끊기지 않는다.
- Python 객체를 불러야 하는 자리(시험의 가짜 객체, 연구용 정책)는 C++ 추상 클래스 하나와, 그것을 Python 호출로 잇는 어댑터로 만든다.
- 파일 경로, 설정, 캐시 폴더를 찾는 일은 Python에 남겨도 된다. 읽은 뒤의 해석과 계산은 C++가 한다.
- 반복해서 도는 계산 안에서 `Json`과 문자열 사전을 쓰지 않는다. 들어올 때 한 번 구조체로 바꾼다. 작은 함수를 자주 부르게 만들면
  변환 때문에 오히려 느려진다. 그때는 부르는 단위를 크게 한다.
- 전역 상태를 두지 않는다. 결과가 스레드 수에 따라 달라지면 안 된다.

기록(비행체, 허가, 대기 구역, 지상 이동 일감)은 C++ 구조체 하나뿐이고, Python은 그 구조체를 사전처럼 읽고 쓴다.

| Python에서 쓰던 모양 | C++와 바인딩 |
|---|---|
| `aircraft.ground['ready_s'] = 3`, `row.get('reason')`, `dict(row, x=1)`처럼 그 자리에서 읽고 쓰는 사전 | `aerodt/communication/python/record_view.hpp`의 `RecordClass<T>`. 여러 이름이 같은 기록을 가리키면 `std::shared_ptr<T>` |
| `queue.reservations['A']`처럼 기록을 담은 표 | `OrderedMap<std::string, std::shared_ptr<T>>`와 `BindTable<T>` |
| `route.phases`, `phase.points`처럼 기록 안의 목록 | `aerodt/communication/python/list_view.hpp`의 `BindList<Item>` |
| 값만 담은 표(자리를 맡은 비행, 이착륙장의 방위) | `aerodt/communication/python/map_view.hpp`의 `DefineMap` |
| 바뀌지 않는 부분을 늘 같은 객체로 돌려줘야 하는 자리 | `aerodt/communication/python/shared_face.hpp` |
| 파일, 서버의 답, 요약값으로 나가는 기록 | 나가기 전에 `foundation/plain.py`의 `plain(값)`으로 보통 사전과 목록이 된다 |
| 비어 있을 수 있는 부분(아직 없는 경로, 비행, 허가) | `aerodt/foundation/records/part_ptr.hpp`의 `PartPtr<T>`. 없는 부분을 읽으면 Python의 `None`처럼 AttributeError가 되고 서버는 계속 돈다. `std::shared_ptr`라면 서버가 그 자리에서 꺼진다 |
| 경로 열쇠(튜플), 위치(튜플) | `route_casters.hpp`, `geodesy_casters.hpp` |
| 시험이 한 객체의 메서드를 바꿔 끼우는 자리(`engine._remaining_native = ...`) | `aerodt/communication/python/replaceable.hpp`, `foundation/replaceable.py` |

## 6. 하루 운항 엔진

다수 운항의 하루는 `aerodt::engine::simulation::ScenarioEngine`이 돌린다. Python 파일 `engine/simulation/scenario_engine.py`에는 하루를
차리는 클래스와 다른 모듈이 불러 쓰는 이름만 있고, 프로그램의 하루는 한 틱 동안 Python에 아무것도 묻지 않는다
(`engine._python_parts()`가 비어 있다). 한 틱의 순서, 파일마다 정하는 것, 기록을 나눠 쓰는 규칙, Python에서 바꿔 끼우는 자리,
규칙을 고치는 순서는 [하루 운항 엔진](day_engine.md)에 있다. 엔진을 둘러싼 세션과 기록 장치와 스레드는
[재생 중인 하루](day_session.md)에 있다.

## 7. 비교와 시험

| 도구 | 하는 일 |
|---|---|
| `tests/native_parity/compare.py 이름` | 계산 하나를 같은 입력으로 앞의 버전과 비교. 앞의 버전이 Python이면 `--lines 옛_파일.py`가 입력이 지나지 않은 줄을 보여 준다 |
| `tests/native_parity/real_day.py --call 모듈:함수` | 실제 하루(107대, `AERODT_REAL_DAY` 폴더)를 날리며 그 Python 함수에 들어온 입력을 모은다. 비교 입력에서 `captured()`로 쓴다 |
| `tests/native_parity/day.py 이름 --minutes N` | 하루 운항을 앞의 버전과 나란히 날려 5초마다 모든 기록과 화면 값을 비교한다. 처음 달라진 틱을 찾아 준다 |
| `tests/native_parity/session_day.py` | 화면에서 돌리는 하루(세션, 기록 장치, 조작)를 같은 방법으로 비교한다 |
| `tests/native_parity/mutate.py` | Python으로 쓴 앞의 버전을 한 군데씩 일부러 틀리게 만들어, 비교 입력이 알아채는지 본다 |
| `tests/native_parity/odd_inputs.py 이름` | 비교 입력의 값을 하나에서 셋까지 망가뜨려(숫자가 아닌 값, 너무 큰 값, 다른 형, 빠진 항목) 넣는다. 오류로 끝나야 하고, 프로그램이 꺼지거나 멈추거나 메모리를 다 쓰면 안 된다 |
| `tests/native_parity/make_reference.py` | 옮기기 전 Python 프로그램으로 비교 기준을 만든다. 옮기기 전 폴더가 있는 PC에서 한 번 실행하면 위 도구가 그 기준을 쓴다 |
| `tests/native_parity/test_recorded*.py` | 남겨 둔 답과 비교. 앞의 버전이 없어도 돈다 |

앞의 버전은 `--reference` 또는 `AERODT_REFERENCE`로 알려 준다.
