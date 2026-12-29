"""Translate installer job inputs into runner facts at each platform boundary."""

from collections.abc import Mapping
from dataclasses import dataclass

from policy import require

HOST_SYSTEMS = {"linux": "Linux", "macos": "Darwin", "windows": "Windows"}
RUNNER_SYSTEMS = {"linux": "Linux", "macos": "macOS", "windows": "Windows"}


@dataclass(frozen=True)
class RunnerFacts:
    """Independent job claims required to permit an installer trial."""

    actions: bool
    hosted: bool
    runner_os: str
    install_trial_enabled: bool
    ci: bool
    run_identity_present: bool
    host_system: str
    uid: int | None


def hosted_runner_policy(system: str, facts: RunnerFacts) -> None:
    """Reject mismatched CI hosts or privileged Linux sandbox trials.

    Parameters
    ----------
    system : str
        Native operating system used to interpret the package.
    facts : RunnerFacts
        Observed runner identity and workflow flags.

    Raises
    ------
    ValueError
        The host is ineligible for a disposable install trial.
    """
    require(system in HOST_SYSTEMS, f"Unsupported installer platform: {system}")
    require(facts.host_system == HOST_SYSTEMS[system], "Wrong host operating system")
    require(facts.actions, "Requires GitHub Actions")
    require(facts.hosted, "Requires a disposable GitHub-hosted VM")
    require(facts.runner_os == RUNNER_SYSTEMS[system], "Wrong operating system")
    require(facts.install_trial_enabled, "Installer trial not enabled")
    require(facts.ci, "Requires a CI runner")
    require(facts.run_identity_present, "Missing hosted-runner identity")
    if system == "linux":
        require(
            facts.uid is not None and facts.uid != 0,
            "The sandbox qualification must run as an ordinary user",
        )


def runner_facts(
    environment: Mapping[str, str], host_system: str, uid: int | None
) -> RunnerFacts:
    """For example, an empty job environment provides no run identity.

    Parameters
    ----------
    environment : Mapping[str, str]
        Job variables supplied by the runner.
    host_system : str
        Operating system observed on the machine.
    uid : int | None
        Effective user identity, absent on Windows.

    Returns
    -------
    RunnerFacts
        Host facts for the disposable runner policy.
    """
    return RunnerFacts(
        actions=environment.get("GITHUB_ACTIONS", "").lower() == "true",
        hosted=environment.get("WEEKLY_RUNNER_ENVIRONMENT") == "github-hosted",
        runner_os=environment.get("RUNNER_OS", ""),
        install_trial_enabled=environment.get("WEEKLY_INSTALL_TRIAL", "").lower()
        == "true",
        ci=environment.get("CI", "").lower() == "true",
        run_identity_present=all(
            environment.get(key)
            for key in ("GITHUB_RUN_ID", "GITHUB_WORKSPACE", "RUNNER_TEMP")
        ),
        host_system=host_system,
        uid=uid,
    )
