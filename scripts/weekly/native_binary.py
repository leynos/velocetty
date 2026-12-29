"""Decode the machine fields and signatures of native weekly executables."""

import struct
from pathlib import Path


def architecture(path: Path, system: str) -> str:
    """Reject unknown machine codes and truncated headers consistently."""
    try:
        return decode_header(path, system)
    except (KeyError, struct.error) as error:
        raise ValueError(f"Invalid executable architecture: {path}") from error


def decode_header(path: Path, system: str) -> str:
    """Decode the machine field of a thin Electron, Bun or native PTY binary."""
    with path.open("rb") as stream:
        header = stream.read(64)
        if system == "linux" and header[:6] == b"\x7fELF\x02\x01":
            return {62: "x86_64", 183: "aarch64"}[
                struct.unpack_from("<H", header, 18)[0]
            ]
        if system == "macos" and header[:4] == b"\xcf\xfa\xed\xfe":
            return {0x1000007: "x86_64", 0x100000C: "aarch64"}[
                struct.unpack_from("<I", header, 4)[0]
            ]
        if system == "windows" and header[:2] == b"MZ":
            return windows_architecture(stream, header)
    raise ValueError(f"Invalid executable {path}")


def windows_architecture(stream, header: bytes) -> str:
    """Check the PE signature before interpreting its machine field."""
    stream.seek(struct.unpack_from("<I", header, 60)[0])
    if stream.read(4) != b"PE\0\0":
        raise ValueError("Missing PE header")
    return {0x8664: "x86_64", 0xAA64: "aarch64"}[
        int.from_bytes(stream.read(2), "little")
    ]


def has_native_header(path: Path, system: str) -> bool:
    """Identify a native executable or library by its platform file signature."""
    signature = {
        "linux": b"\x7fELF",
        "macos": b"\xcf\xfa\xed\xfe",
        "windows": b"MZ",
    }[system]
    with path.open("rb") as stream:
        return stream.read(len(signature)) == signature
