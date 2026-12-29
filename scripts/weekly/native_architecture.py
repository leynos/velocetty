"""Normalize installer metadata and runner CPU names before package verification."""

ARCHITECTURE_ALIASES = {
    "x86_64": frozenset({"x86_64", "amd64", "x64", "intel64"}),
    "aarch64": frozenset({"aarch64", "arm64"}),
}
RUNNER_MACHINES = {"x86_64": {"amd64", "x86_64"}, "aarch64": {"arm64", "aarch64"}}


def canonical_architecture(value: str) -> str:
    """For example, normalize the installer label amd64 to x86_64."""
    label = value.strip().split(";", 1)[0].lower()
    for arch, aliases in ARCHITECTURE_ALIASES.items():
        if label in aliases:
            return arch
    raise ValueError(f"Unsupported installer architecture: {value}")
