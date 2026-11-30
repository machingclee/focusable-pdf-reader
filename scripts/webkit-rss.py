#!/usr/bin/env python3
"""What a WKWebView is holding, per process, without `ps`.

A Tauri window on macOS is not one process: the page runs in `WebContent.xpc`, the
canvas backing stores may live in `GPU.xpc`, and the networking stack has its own
process. Canvas memory in particular moved into the GPU process with WebKit's
"canvas in the GPU process" work, so measuring WebContent alone can miss exactly the
thing this investigation is about.

    python3 scripts/webkit-rss.py            # one reading
    watch -n2 python3 scripts/webkit-rss.py  # while scrolling

Development tooling: not imported by the app, not part of the build.
"""

import ctypes
import struct

PROC_ALL_PIDS = 1
PROC_PIDTASKINFO = 4

WANTED = ("WebContent.xpc", "GPU.xpc", "Networking.xpc")


def main() -> None:
    lib = ctypes.CDLL("libproc.dylib", use_errno=True)
    lib.proc_listpids.restype = ctypes.c_int
    lib.proc_pidinfo.restype = ctypes.c_int
    lib.proc_pidinfo.argtypes = [
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint64,
        ctypes.c_void_p,
        ctypes.c_int,
    ]

    pids = (ctypes.c_int * 4096)()
    count = lib.proc_listpids(PROC_ALL_PIDS, 0, ctypes.byref(pids), ctypes.sizeof(pids))
    path = ctypes.create_string_buffer(4096)

    rows = []
    for index in range(count // ctypes.sizeof(ctypes.c_int)):
        pid = pids[index]
        if lib.proc_pidpath(pid, path, 4096) <= 0:
            continue
        full = path.value.decode(errors="replace")
        kind = next((name for name in WANTED if name in full), None)
        if kind is None:
            continue
        info = ctypes.create_string_buffer(256)
        if lib.proc_pidinfo(pid, PROC_PIDTASKINFO, 0, info, ctypes.sizeof(info)) <= 0:
            continue
        resident = struct.unpack_from("2q", info.raw, 0)[1]
        rows.append((resident, pid, kind))

    total = 0.0
    for resident, pid, kind in sorted(rows, reverse=True):
        mb = resident / 1e6
        total += mb
        print(f"{kind:<16} pid {pid:>7}  {mb:8.1f} MB")
    print(f"{'total':<16} {'':>11}  {total:8.1f} MB")


if __name__ == "__main__":
    main()
