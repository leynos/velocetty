"""Capture a graphics player through a Linux PTY with its default line flags."""

import fcntl
import os
import pty
import struct
import sys
import termios


def main() -> int:
    """Capture the player output. Example: run after setting BAUD_BUN and BAUD_PLAY."""
    child, master = pty.fork()
    if child == 0:
        command = 'stty -a; exec "$BAUD_BUN" "$BAUD_PLAY" chafa --period-ms=50'
        os.execvpe("bash", ["bash", "--noprofile", "--norc", "-c", command], os.environ)

    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 22, 40, 0, 0))
    while True:
        try:
            output = os.read(master, 65536)
        except OSError:
            break
        if not output:
            break
        sys.stdout.buffer.write(output)
        sys.stdout.buffer.flush()
    _, status = os.waitpid(child, 0)
    return os.waitstatus_to_exitcode(status)


if __name__ == "__main__":
    raise SystemExit(main())
