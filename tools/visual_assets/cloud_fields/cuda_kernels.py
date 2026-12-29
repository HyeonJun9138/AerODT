# CUDA C from Python with nothing but torch: its own runtime compiler and the driver, through ctypes.
import ctypes as ct, glob, os
import torch
torch.cuda.init(); torch.zeros(1, device='cuda')
_lib = os.path.join(os.path.dirname(torch.__file__), 'lib')
if os.name == 'nt':
    os.add_dll_directory(_lib)
    _rtc = ct.CDLL([p for p in glob.glob(os.path.join(_lib, 'nvrtc64*.dll')) if 'builtins' not in p][0])
    _cu = ct.WinDLL('nvcuda.dll')
def _ok(code, what):
    if code: raise RuntimeError(f'{what}: {code}')
def build(source, names, options=()):
    prog = ct.c_void_p()
    _ok(_rtc.nvrtcCreateProgram(ct.byref(prog), source.encode(), b'k.cu', 0, None, None), 'create')
    major, minor = torch.cuda.get_device_capability()
    opts = [f'--gpu-architecture=compute_{major}{minor}'.encode(), b'-use_fast_math', *[o.encode() for o in options]]
    code = _rtc.nvrtcCompileProgram(prog, len(opts), (ct.c_char_p * len(opts))(*opts))
    if code:
        size = ct.c_size_t(); _rtc.nvrtcGetProgramLogSize(prog, ct.byref(size))
        log = ct.create_string_buffer(size.value); _rtc.nvrtcGetProgramLog(prog, log)
        raise RuntimeError(log.value.decode(errors='replace')[:4000])
    size = ct.c_size_t(); _rtc.nvrtcGetPTXSize(prog, ct.byref(size))
    ptx = ct.create_string_buffer(size.value); _rtc.nvrtcGetPTX(prog, ptx)
    module = ct.c_void_p()
    _ok(_cu.cuModuleLoadData(ct.byref(module), ptx), 'load')
    made = {}
    for name in names:
        f = ct.c_void_p(); _ok(_cu.cuModuleGetFunction(ct.byref(f), module, name.encode()), name)
        made[name] = _call(f, name)
    return made
def _call(f, name):
    def run(shape, *args, block=(64, 1, 1)):
        held = [ct.c_void_p(a.data_ptr()) if isinstance(a, torch.Tensor) else ct.c_int(a) if isinstance(a, int) else ct.c_float(a) for a in args]
        table = (ct.c_void_p * len(held))(*[ct.cast(ct.pointer(h), ct.c_void_p) for h in held])
        x, y, z = shape
        _ok(_cu.cuLaunchKernel(f, -(-x // block[0]), -(-y // block[1]), -(-z // block[2]), *block, 0, None, table, None), name)
    return run
