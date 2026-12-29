"""Decode the machine fields and signatures of native weekly executables."""

import struct
from pathlib import Path
from typing import BinaryIO


def architecture(path: Path, system: str) -> str:
    """Read and normalize the machine architecture in a native executable.

    Parameters
    ----------
    path : Path
        Executable or shared library whose header should be inspected.
    system : str
        Target platform: ``linux``, ``macos`` or ``windows``.

    Returns
    -------
    str
        Canonical machine architecture, either ``x86_64`` or ``aarch64``.

    Raises
    ------
    ValueError
        If the file header is truncated, unsupported or does not match a
        supported machine architecture.
    OSError
        If the file cannot be opened or read.

    Examples
    --------
    For an x86_64 ELF, ``architecture(path, "linux")`` returns ``"x86_64"``.

    """
    try:
        return decode_header(path, system)
    except (KeyError, struct.error) as error:
        raise ValueError(f"Invalid executable architecture: {path}") from error


def decode_header(path: Path, system: str) -> str:
    """Decode a platform machine field from a thin native binary header.

    Parameters
    ----------
    path : Path
        Executable or shared library whose header should be inspected.
    system : str
        Target platform: ``linux``, ``macos`` or ``windows``.

    Returns
    -------
    str
        Canonical machine architecture, either ``x86_64`` or ``aarch64``.

    Raises
    ------
    ValueError
        If the file does not have a recognized executable signature.
    KeyError
        If the header contains an unsupported machine code.
    struct.error
        If a recognized header is too short to contain the machine field.
    OSError
        If the file cannot be opened or read.

    Examples
    --------
    For an ARM64 Mach-O header, ``decode_header(path, "macos")`` returns
    ``"aarch64"``.

    """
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


def windows_architecture(stream: BinaryIO, header: bytes) -> str:
    """Read the machine architecture from a Windows PE header.

    Parameters
    ----------
    stream : BinaryIO
        Open binary stream for the executable, positioned at its beginning.
    header : bytes
        Initial executable bytes containing the PE header offset.

    Returns
    -------
    str
        Canonical machine architecture, either ``x86_64`` or ``aarch64``.

    Raises
    ------
    ValueError
        If the PE signature is missing.
    KeyError
        If the PE machine code is not supported.
    struct.error
        If the DOS header is too short to contain the PE offset.
    OSError
        If reading the stream fails.

    Examples
    --------
    A PE machine field of ``0x8664`` returns ``"x86_64"``.

    """
    stream.seek(struct.unpack_from("<I", header, 60)[0])
    if stream.read(4) != b"PE\0\0":
        raise ValueError("Missing PE header")
    return {0x8664: "x86_64", 0xAA64: "aarch64"}[
        int.from_bytes(stream.read(2), "little")
    ]


def has_native_header(path: Path, system: str) -> bool:
    """Check whether a file starts with a supported platform signature.

    Parameters
    ----------
    path : Path
        File to inspect.
    system : str
        Target platform: ``linux``, ``macos`` or ``windows``.

    Returns
    -------
    bool
        ``True`` when the file starts with that platform's native signature.

    Raises
    ------
    KeyError
        If ``system`` is not a supported platform.
    OSError
        If the file cannot be opened or read.

    Examples
    --------
    ``has_native_header(path, "windows")`` returns ``True`` for an ``MZ`` file.

    """
    signature = {
        "linux": b"\x7fELF",
        "macos": b"\xcf\xfa\xed\xfe",
        "windows": b"MZ",
    }[system]
    with path.open("rb") as stream:
        return stream.read(len(signature)) == signature
