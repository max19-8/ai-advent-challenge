"""Снимки памяти macOS для одного прогона Ollama."""

import re
import subprocess
import time
from threading import Event, Thread

MIB = 1024 ** 2


def read_command(*args):
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=2).stdout
    except (OSError, subprocess.TimeoutExpired):
        return ""


def snapshot():
    runners = []
    processes = read_command("/bin/ps", "-ax", "-o", "pid=,rss=,command=")
    for line in processes.splitlines():
        fields = line.split(None, 2)
        if len(fields) == 3 and re.match(r"^(?:\S*/)?ollama runner(?:\s|$)", fields[2]):
            runners.append(int(fields[1]) * 1024)

    pressure = read_command("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level").strip()
    swap = read_command("/usr/sbin/sysctl", "-n", "vm.swapusage")
    used = re.search(r"used\s*=\s*([\d.]+)([KMG])", swap)
    swap_bytes = None
    if used:
        swap_bytes = round(float(used[1]) * {"K": 1024, "M": MIB, "G": MIB * 1024}[used[2]])
    if swap_bytes is None:
        vm = read_command("/usr/bin/vm_stat")
        page_size = re.search(r"page size of (\d+) bytes", vm)
        outs = re.search(r"^Swapouts:\s*(\d+)", vm, re.MULTILINE)
        swapouts = int(outs[1]) * int(page_size[1]) if outs and page_size else None
    else:
        swapouts = None
    return {
        "runner_rss_bytes": sum(runners) if runners else None,
        "pressure": pressure if pressure in {"0", "1", "2", "4"} else None,
        "swap_used_bytes": swap_bytes,
        "swapouts_bytes": swapouts,
    }


class Monitor:
    def __init__(self, baseline, abort, timeout):
        self.samples = []
        self.reason = None
        self.baseline = baseline
        self.abort = abort
        self.started = time.monotonic()
        self.timeout = timeout
        self.finished = Event()
        self.sampler = Thread(target=self.sample, daemon=True)
        self.timer = Thread(target=self.watch_deadline, daemon=True)

    def __enter__(self):
        self.sampler.start()
        self.timer.start()
        return self

    def __exit__(self, *_):
        self.finished.set()
        self.timer.join()
        self.sampler.join()

    def stop(self, reason):
        if not self.finished.is_set() and self.reason is None:
            self.reason = reason
            self.abort()

    def watch_deadline(self):
        if not self.finished.wait(self.timeout):
            self.stop("timeout")

    def sample(self):
        warnings = 0
        while not self.finished.is_set():
            row = snapshot()
            row["elapsed_s"] = round(time.monotonic() - self.started, 3)
            self.samples.append(row)
            warnings = warnings + 1 if row["pressure"] == "2" else 0
            if row["pressure"] == "4" or warnings >= 3:
                self.stop("memory_pressure")
            for key in ("swap_used_bytes", "swapouts_bytes"):
                start, current = self.baseline[key], row[key]
                if start is not None and current is not None and current - start >= 512 * MIB:
                    self.stop("swap_growth")
            if self.reason or self.finished.wait(0.5):
                return
