"""Translate installer job inputs into runner facts at each platform boundary."""

from collections.abc import Mapping

from policy import RunnerFacts


def runner_facts(
    environment: Mapping[str, str], host_system: str, uid: int | None
) -> RunnerFacts:
    """For example, an empty job environment provides no run identity."""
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
