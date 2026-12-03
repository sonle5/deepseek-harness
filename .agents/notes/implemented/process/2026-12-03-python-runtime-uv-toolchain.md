# Agent Note: Python runtime builds provision CPython 3.10 with uv

Status: implemented

English | [中文](2026-12-03-python-runtime-uv-toolchain.zh.md)

## Problem

[build-exe-for-python-sdk.yml](../../../../.github/workflows/build-exe-for-python-sdk.yml) provisioned Python 3.10 with `actions/setup-python`. Its macOS branch rewrites `AGENT_TOOLSDIRECTORY` to `/Users/runner/hostedtoolcache` before reading any environment, so no workflow-level override can move it, and its tarball's `setup.sh` runs `sudo installer -pkg … -target /` (upstream closed the override request, [actions/setup-python#974](https://github.com/actions/setup-python/issues/974)). Since #196 routed the `node24-macos-arm64` leg to the self-hosted Mac under `DSH_CI_MACOS=selfhosted`, that leg failed in its first step with `mkdir: /Users/runner: Permission denied`: the runner owns no `/Users/runner`, `sudo -n` admits only `pmset`, and the hosted-toolcache layout documented upstream needs an admin action on the host.

## Decision

Both jobs of the builder install the toolchain with `astral-sh/setup-uv@v10.4.1`, pinned to `version: '0.11.23'` and `python-version: '3.10'`, Both jobs set `UV_PYTHON_INSTALL_DIR` to the private `runner.temp` directory `setup-python-<run>-<attempt>-<job>` for the action and run `uv python install 3.10 --no-bin` into it. The action exports only `UV_PYTHON`, so that step also appends the directory holding the interpreter's `python` to `GITHUB_PATH`, which puts the managed 3.10 ahead of any image interpreter for every later step; under bash on the Windows leg it uses `cygpath` to write a POSIX path. The `build` job also exports `UV_TOOL_DIR` and `UV_TOOL_BIN_DIR` into private `runner.temp` directories, matching its private pnpm and node destinations so a persistent host never shares one machine-wide binary between registrations; `sdk-wheel` runs on hosted Linux, where the action's default tool bin is the image's `/opt/hostedtoolcache/uv/…/bin`. The `sdk-wheel` job caches the managed interpreter (`cache-python: true`) because the download, not the wheel build, dominates its runtime, and the shared directory keeps that cache on the interpreter the job installs.

Later commands keep the plain `python` entrypoint instead of `uv run`, whose interpreter selection follows `UV_PYTHON` and would download another interpreter when that drifts. `pip install uv` and its unseeded pip cache are gone; the Python test lanes and release workflows keep `actions/setup-python` on hosted images.

## Alternatives considered

**Provision the host.** Upstream's documented answer, creating `/Users/runner/hostedtoolcache` for the runner user and granting `sudo installer`, is a one-time admin action the agent cannot perform and leaves the lane dependent on host state.

**Route the leg back to `macos-latest`.** Dropping the self-hosted branch restores hosted capacity, and partly reverses #196, which existed to stop the leg being cancelled before a runner picked it up.

**Keep `actions/setup-python` on hosted runners and branch on `runner.environment`.** Two toolchain branches would ship one of them unexercised on every run, and the branch itself would be the thing that breaks when routing changes.

## Consequences

The Python runtime builder no longer depends on a hosted toolcache path or an admin installer, so the self-hosted Mac leg provisions its own relocatable CPython under the runner's HOME and later runs reuse uv through the private tool directories. Toolchain verification moves from the pinned hosted image to the versioned uv download. `python/sdk` still declares `requires-python >= 3.10`, so the SDK stays installable on interpreters the builder does not provision.
