"""One name stands for one thing in the C++ program.

Two files that define a type under the same qualified name both compile, and the program links: one of the two definitions is then
used for both, and memory is read at the wrong places. The same holds for functions that may stand in several files (inline,
constexpr, template). Neither the compiler nor the linker says so, and the calculations may still give the right answers.
"""
import collections
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
FOLDERS = ('communication', 'data', 'engine', 'foundation', 'intelligence', 'models', 'platform', 'solutions', 'visualization')
TOKEN = re.compile(r'''R"\(.*?\)"|"(?:\\.|[^"\\\n])*"|\.?\d(?:[eE][+-]|[\w.]|'\w)*|'(?:\\.|[^'\\\n])*'|//[^\n]*|/\*.*?\*/'''
                   r'''|[A-Za-z_]\w*|::|\S''', re.S)
NAMESPACE = re.compile(r'(?:inline )?namespace ?(.*)')
TYPE = re.compile(r'(?:struct|class|union|enum|enum class|enum struct) ((?:\w+ :: )*\w+)(?: final)?(?: : .*)?')
FUNCTION = re.compile(r'(.*?)((?:\w+ :: )*(?:\w+|operator .{1,5}?)) \( (.*) \)(?: const)?(?: noexcept)?(?: -> .*)?')
IN_SEVERAL_FILES = re.compile(r'\b(?:inline|constexpr|consteval|template)\b')
BUILT_IN = ('int', 'double', 'bool', 'float', 'char')


def kinds(parameters):
    """The types of the parameters without their names and their default values."""
    depth, left_out, parts = 0, False, [[]]
    for token in parameters.split(' '):
        depth += (token in '([{<') - (token in ')]}>')
        if depth == 0 and token == ',':
            left_out = False
            parts.append([])
            continue
        left_out = left_out or (depth == 0 and token == '=')
        if not left_out:
            parts[-1].append(token)
    for part in parts:
        if len(part) > 1 and part[-1].isidentifier() and part[-2] != '::' and part[-1] not in BUILT_IN:
            part.pop()
    return ', '.join(' '.join(part) for part in parts)


def definitions(text):
    """The qualified names of the types and of the functions for several files that a file defines. Unnamed namespaces are its own."""
    text = re.sub(r'^[ \t]*#(?:[^\n]*\\\n)*[^\n]*', '', text, flags=re.M)
    scopes, head = [], []
    for token in TOKEN.findall(text):
        if token.startswith(('//', '/*')):
            continue
        if token == '{':
            line = re.sub(r'\[ \[ .*? \] \] ?', '', ' '.join(head))
            kind, label = 'block', ''
            if match := NAMESPACE.fullmatch(line):
                kind, label = 'namespace', match[1].replace(' ', '')
            elif match := TYPE.fullmatch(re.sub(r'^template < .* > (?=struct|class|union)', '', line)):
                kind, label = 'type', match[1].replace(' ', '')
            outer = '::'.join(name for _, name in scopes)
            if all(name for _, name in scopes) and all(kind != 'block' for kind, _ in scopes):
                if kind == 'type':
                    yield f'{outer}::{label}'
                elif (kind == 'block' and all(kind == 'namespace' for kind, _ in scopes) and (match := FUNCTION.fullmatch(line))
                      and IN_SEVERAL_FILES.search(match[1]) and not re.search(r'\bstatic\b', match[1])):
                    yield f"{outer}::{match[2].replace(' ', '')}({kinds(match[3])})"
            scopes.append((kind, label))
        elif token == '}' and scopes:
            scopes.pop()
        if token in ('{', '}', ';'):
            head = []
        else:
            head.append(token)


def names_used_twice(files):
    where = collections.defaultdict(set)
    for name, text in files:
        for definition in definitions(text):
            where[definition].add(name)
    return where, {name: sorted(places) for name, places in where.items() if len(places) > 1}


def test_no_name_is_defined_in_two_files():
    sources = [path for folder in FOLDERS for path in (ROOT / folder).rglob('*.[hc]pp')
               if 'tests' not in path.parts and 'workspace' not in path.relative_to(ROOT).parts]
    where, twice = names_used_twice((path.relative_to(ROOT).as_posix(), path.read_text(encoding='utf-8-sig')) for path in sources)
    assert len(sources) > 1000 and len(where) > 2000  # the files are read and their definitions are found
    assert twice == {}


def test_a_name_that_two_files_define_is_noticed():
    first = '''
namespace aerodt::models {
struct LegEnergy { double kwh = 1'000.0; char unit = '{'; };
[[nodiscard]] inline double Clamped(double value, double top = 1.0) { return value < top ? value : top; }
namespace { struct Own { int a; }; }
}'''
    second = '''
#define NOT_READ {
namespace aerodt::models {  // another file { with the same names
struct LegEnergy { std::string text = "}"; };
[[nodiscard]] inline double Clamped(double x, double highest) { return x; }
[[nodiscard]] inline double Clamped(int x) { return x; }
namespace { struct Own { double b; }; }
}'''
    _, twice = names_used_twice([('first.hpp', first), ('second.hpp', second)])
    assert twice == {'aerodt::models::LegEnergy': ['first.hpp', 'second.hpp'],
                     'aerodt::models::Clamped(double, double)': ['first.hpp', 'second.hpp']}
