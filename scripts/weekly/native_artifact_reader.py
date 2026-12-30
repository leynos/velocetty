"""Provide the filesystem port used by native package validators."""

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from artifacts import digest


@dataclass(frozen=True)
class ArtifactMetadata:
    """Filesystem facts needed to validate one package path."""

    is_file: bool
    is_symlink: bool
    size: int

    @property
    def is_regular_file(self) -> bool:
        """Exclude links even when their targets are regular files."""
        return self.is_file and not self.is_symlink


class ArtifactReader(Protocol):
    """Read package entries and content without exposing filesystem calls."""

    def entries(self, root: Path, pattern: str) -> tuple[Path, ...]: ...

    def metadata(self, path: Path) -> ArtifactMetadata | None: ...

    def exists(self, path: Path) -> bool: ...

    def is_accessible(self, path: Path, permission: int) -> bool: ...

    def read_bytes(self, path: Path) -> bytes: ...

    def read_range(self, path: Path, offset: int, length: int) -> bytes: ...

    def digest(self, path: Path) -> str: ...


class FilesystemArtifactReader:
    """Read package data from the local filesystem at the composition edge."""

    def entries(self, root: Path, pattern: str) -> tuple[Path, ...]:
        return tuple(root.rglob(pattern))

    def metadata(self, path: Path) -> ArtifactMetadata | None:
        try:
            file_info = path.stat()
            is_symlink = path.is_symlink()
        except OSError:
            return None
        return ArtifactMetadata(path.is_file(), is_symlink, file_info.st_size)

    def exists(self, path: Path) -> bool:
        return path.exists()

    def is_accessible(self, path: Path, permission: int) -> bool:
        return os.access(path, permission)

    def read_bytes(self, path: Path) -> bytes:
        return path.read_bytes()

    def read_range(self, path: Path, offset: int, length: int) -> bytes:
        with path.open("rb") as stream:
            stream.seek(offset)
            return stream.read(length)

    def digest(self, path: Path) -> str:
        return digest(path)


FILESYSTEM_ARTIFACT_READER: ArtifactReader = FilesystemArtifactReader()
