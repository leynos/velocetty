"""Decode machine fields and signatures returned by the artefact reader."""

import struct
from pathlib import Path

from native_artifact_reader import FILESYSTEM_ARTIFACT_READER, ArtifactReader


def architecture(
    path: Path,
    system: str,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> str:
    """Read and normalize one executable's machine architecture.

    Parameters
    ----------
    path : Path
        Executable or shared library whose header should be inspected.
    system : str
        Target platform: ``linux``, ``macos`` or ``windows``.
    reader : ArtifactReader
        Port that returns the binary header bytes.

    Returns
    -------
    str
        Canonical machine architecture, either ``x86_64`` or ``aarch64``.

    Raises
    ------
    ValueError
        If the file header is truncated, unsupported or has an unsupported
        machine field.
    OSError
        If the reader cannot open or read the file.

    Examples
    --------
    For an x86_64 ELF, ``architecture(path, "linux")`` returns ``"x86_64"``.
    """
    try:
        header = reader.read_range(path, 0, 64)
        pe_header = b""
        if system == "windows" and header[:2] == b"MZ":
            pe_offset = struct.unpack_from("<I", header, 60)[0]
            pe_header = reader.read_range(path, pe_offset, 6)
        return decode_header(path, system, header, pe_header)
    except (KeyError, struct.error) as error:
        raise ValueError(f"Invalid executable architecture: {path}") from error


def decode_header(
    path: Path, system: str, header: bytes, pe_header: bytes = b""
) -> str:
    """Decode a platform machine field from bytes returned by the reader.

    Parameters
    ----------
    path : Path
        Source path used only to preserve diagnostic messages.
    system : str
        Target platform: ``linux``, ``macos`` or ``windows``.
    header : bytes
        First 64 bytes of the executable.
    pe_header : bytes, default=b""
        Six bytes at the PE offset when the Windows DOS signature is present.

    Returns
    -------
    str
        Canonical machine architecture, either ``x86_64`` or ``aarch64``.

    Raises
    ------
    ValueError
        If the file does not have a recognized executable signature or has a
        missing PE signature.
    KeyError, struct.error
        If a machine code is unsupported or a recognized header is truncated.

    Examples
    --------
    For an ARM64 Mach-O header, ``decode_header(path, "macos", header)`` returns
    ``"aarch64"``.
    """
    if system == "linux" and header[:6] == b"\x7fELF\x02\x01":
        return {62: "x86_64", 183: "aarch64"}[struct.unpack_from("<H", header, 18)[0]]
    if system == "macos" and header[:4] == b"\xcf\xfa\xed\xfe":
        return {0x1000007: "x86_64", 0x100000C: "aarch64"}[
            struct.unpack_from("<I", header, 4)[0]
        ]
    if system == "windows" and header[:2] == b"MZ":
        return windows_architecture(pe_header)
    raise ValueError(f"Invalid executable {path}")


def windows_architecture(pe_header: bytes) -> str:
    """Decode the machine architecture from a PE signature and machine field.

    Parameters
    ----------
    pe_header : bytes
        Bytes read at the DOS header's PE offset.

    Returns
    -------
    str
        Canonical machine architecture, either ``x86_64`` or ``aarch64``.

    Raises
    ------
    ValueError
        If the PE signature is missing.
    KeyError
        If the PE machine code is unsupported.

    Examples
    --------
    A PE machine field of ``0x8664`` returns ``"x86_64"``.
    """
    if pe_header[:4] != b"PE\0\0":
        raise ValueError("Missing PE header")
    machine = int.from_bytes(pe_header[4:6], "little")
    return {0x8664: "x86_64", 0xAA64: "aarch64"}[machine]


def has_native_header(
    path: Path,
    system: str,
    reader: ArtifactReader = FILESYSTEM_ARTIFACT_READER,
) -> bool:
    """Check whether a file starts with a supported platform signature.

    Parameters
    ----------
    path : Path
        File to inspect.
    system : str
        Target platform: ``linux``, ``macos`` or ``windows``.
    reader : ArtifactReader
        Port that returns the signature bytes.

    Returns
    -------
    bool
        ``True`` when the file starts with that platform's native signature.

    Raises
    ------
    KeyError
        If ``system`` is not a supported platform.
    OSError
        If the reader cannot open or read the file.

    Examples
    --------
    ``has_native_header(path, "windows")`` returns ``True`` for an ``MZ`` file.
    """
    signature = {
        "linux": b"\x7fELF",
        "macos": b"\xcf\xfa\xed\xfe",
        "windows": b"MZ",
    }[system]
    return reader.read_range(path, 0, len(signature)) == signature
