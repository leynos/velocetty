"""Run the Linux replay under Xvfb and reap detached Electron children.

The Linux fast lane launches run.ts through this supervisor. It owns Xvfb and reaps detached children on timeout.
"""

import ctypes
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

PR_SET_CHILD_SUBREAPER = 36


def adopt_orphans() -> None:
    """Keep detached descendants here when their parent exits, e.g. Playwright."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def kill_adopted(children: Path) -> None:
    """Stop one generation, including processes that started a new session."""
    # This single-threaded supervisor owns every child. An exited child
    # retains its PID until waitpid reaps it.
    for child in children.read_text().split():
        try:
            os.kill(int(child), signal.SIGKILL)
        except ProcessLookupError:
            pass


def drain_children() -> None:
    """Reap each generation, including grandchildren adopted during cleanup."""
    children = Path(f"/proc/self/task/{os.getpid()}/children")
    deadline = time.monotonic() + 2
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid:
            continue
        if time.monotonic() >= deadline:
            raise TimeoutError("Replay descendants did not exit")
        kill_adopted(children)
        time.sleep(0.01)


def run(seconds: float, command: list[str]) -> int:
    """For example, run(1, ['sleep', '30']) returns 124 after cleanup."""
    adopt_orphans()
    args = ["xvfb-run", "-a", "-s", "-screen 0 640x480x24", *command]
    with subprocess.Popen(args, start_new_session=True) as wrapper:
        try:
            return wrapper.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            os.killpg(wrapper.pid, signal.SIGTERM)
            try:
                wrapper.wait(timeout=1)
            except subprocess.TimeoutExpired:
                wrapper.kill()
                wrapper.wait()
            return 124
        finally:
            drain_children()


if __name__ == "__main__":
    sys.exit(run(float(sys.argv[1]), sys.argv[2:]))
