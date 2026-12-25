# written.py <label> <cmd...>: runs cmd and reports what it did that does not depend on load, as macOS counts it for the process
import ctypes, subprocess, sys, time
lib = ctypes.CDLL('/usr/lib/libproc.dylib')
F = ['user','system','pkg_idle_wkups','interrupt_wkups','pageins','wired','resident','footprint','start','exit','cu','cs','cpi','cii','cpa','cel','diskread','diskwritten','q0','q1','q2','q3','q4','q5','q6','billed','serviced','logical_writes','lifetime_max','instructions','cycles','be','se','interval_max','runnable']
class R(ctypes.Structure): _fields_ = [('uuid', ctypes.c_uint8*16)] + [(f, ctypes.c_uint64) for f in F]
t = time.time(); p = subprocess.Popen(sys.argv[2:], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); last = None
while p.poll() is None:
    r = R()
    if lib.proc_pid_rusage(p.pid, 4, ctypes.byref(r)) == 0 and r.instructions: last = r
    time.sleep(0.05)
g = 1e9
print(f"{sys.argv[1]:<18} exit {p.returncode} {time.time()-t:6.1f} s  logical writes {last.logical_writes/g:6.2f} GB  disk written {last.diskwritten/g:6.2f} GB  read {last.diskread/g:5.2f} GB  {last.instructions/g:6.0f} G instr  {last.lifetime_max/1e6:5.0f} MB", flush=True)
