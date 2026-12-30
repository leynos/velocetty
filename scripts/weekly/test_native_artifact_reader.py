"""Check that native validators depend on the injected artefact reader."""

import hashlib
import unittest
from pathlib import Path

from native_artifact_reader import ArtifactMetadata
from native_binary import architecture
from native_payload import native_payloads, verify_blob


class MemoryArtifactReader:
    def __init__(self, files: dict[Path, bytes]) -> None:
        self.files = files
        self.reads: list[tuple[Path, int, int]] = []

    def entries(self, root: Path, pattern: str) -> tuple[Path, ...]:
        return tuple(
            path for path in self.files if path.parent == root or root in path.parents
        )

    def metadata(self, path: Path) -> ArtifactMetadata | None:
        contents = self.files.get(path)
        if contents is None:
            return None
        return ArtifactMetadata(True, False, len(contents))

    def exists(self, path: Path) -> bool:
        return path in self.files

    def is_accessible(self, path: Path, permission: int) -> bool:
        return path in self.files

    def read_bytes(self, path: Path) -> bytes:
        return self.files[path]

    def read_range(self, path: Path, offset: int, length: int) -> bytes:
        self.reads.append((path, offset, length))
        return self.files[path][offset : offset + length]

    def digest(self, path: Path) -> str:
        return hashlib.sha256(self.files[path]).hexdigest()


class NativeArtifactReaderTests(unittest.TestCase):
    def test_elf_architecture_uses_only_reader_bytes(self) -> None:
        path = Path("package/bin/helper")
        header = b"\x7fELF\x02\x01" + bytes(12) + (62).to_bytes(2, "little")
        reader = MemoryArtifactReader({path: header})

        self.assertEqual(architecture(path, "linux", reader), "x86_64")
        self.assertEqual(reader.reads, [(path, 0, 64)])

    def test_windows_architecture_reads_pe_header_through_reader(self) -> None:
        path = Path("package/Hyper.exe")
        header = (
            b"MZ" + bytes(58) + b"\x40\0\0\0PE\0\0" + (0xAA64).to_bytes(2, "little")
        )
        reader = MemoryArtifactReader({path: header})

        self.assertEqual(architecture(path, "windows", reader), "aarch64")
        self.assertEqual(reader.reads, [(path, 0, 64), (path, 64, 6)])

    def test_native_payload_scan_uses_reader_entries_and_metadata(self) -> None:
        root = Path("package")
        helper = root / "resources/bin/helper"
        inactive = root / "resources/app/prebuilds/other.node"
        elf = b"\x7fELF\x02\x01"
        reader = MemoryArtifactReader({helper: elf, inactive: elf})

        self.assertEqual(native_payloads(root, "linux", reader), [helper])
        self.assertEqual(reader.reads, [(helper, 0, 4)])

    def test_snapshot_comparison_uses_reader_metadata_and_digests(self) -> None:
        source = Path("cache/snapshot_blob.bin")
        installed = Path("app/snapshot_blob.bin")
        contents = b"snapshot"
        reader = MemoryArtifactReader({source: contents, installed: contents})

        verify_blob(source, installed, reader)


if __name__ == "__main__":
    unittest.main()
