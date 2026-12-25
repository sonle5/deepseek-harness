<!-- Fill this description as .agents/skills/dsh-pr-description/SKILL.md describes. -->

## Motivation

<!-- Reference a same-repository Issue: Fixes #N or Refs #N. -->

## Changes

<!-- Four items: Interface changes, Behavior changes, Module responsibilities and dependencies, and Public-facing impact; write None for an item with nothing to report. -->

## Testing

<!-- One or two visible sentences on what the tests verified and what remains unverified. -->

<details>
<summary>Test design and entries</summary>

<!-- Test design -->

- <!-- Test entry -->

  <details>
  <summary>Proof</summary>

  </details>

</details>

## User-visible evidence

<!--
Required when this PR carries `area/desktop` or `area/client`, or fixes a `parity` Issue. Evidence comes from the build users get: a `pnpm run package:desktop:mac:arm64:unsigned` build, or the build named explicitly for a surface that build does not ship. A dev build or a DOM read from `dev:desktop` does not verify a packaged surface. The reviewer requests changes when this section is missing, comes from a dev build where a criterion names a packaged surface, or leaves an acceptance criterion unchecked (.github/PARITY-REVIEW.md, Reviewing a PR).

The only alternative is one line, with a reason: N/A — no user-visible change: <reason>
-->

**Build**: <!-- Packaging command and the commit it was built from. -->

**Before / after**: <!-- Screenshots from the packaged build, each captioned with the commit it was built from. -->

**Acceptance criteria**:

- [ ] <!-- One entry per criterion in the linked Issue: the criterion, how it was checked, and the output or screenshot. -->
