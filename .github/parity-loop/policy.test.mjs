import assert from 'node:assert/strict'
import test from 'node:test'
import {
  autoMergeAction,
  autoMergeAlreadyEnabled,
  autoMergeBlockers,
  autoMergeNotNeeded,
  baseBranchError,
  changedPaths,
  ciGate,
  CLOSE_WINDOW_MS,
  EVIDENCE_HEADING,
  failingChecksComment,
  GATING_CHECKS,
  issuesToClose,
  loopMergeToDispatch,
  latestVerdicts,
  LOOP_MERGER,
  missingEvidenceWarning,
  needsReviewRequest,
  reviewedPullNumber,
  reviewerFor,
  REVIEWERS,
  TARGET_BASE,
  workflowRunPullNumbers,
} from './policy.mjs'
import { readFileSync } from 'node:fs'

const clean = {
  base: 'develop',
  isDraft: false,
  state: 'open',
  mergeable: true,
  protectedBranch: true,
  reviewDecision: 'REVIEW_REQUIRED',
  gate: { failing: [], pending: [] },
  changedFiles: ['.github/parity-loop/run.mjs'],
}

test('develop is the only pull-request base', () => {
  assert.equal(TARGET_BASE, 'develop')
  assert.equal(baseBranchError('develop'), null)
  // master mirrors upstream, so it is never a merge target here.
  assert.match(baseBranchError('master'), /must target `develop`/u)
})

const [PRIMARY, PEER] = REVIEWERS

test('the reviewer pool names each agent once', () => {
  assert.ok(REVIEWERS.length >= 2, 'peer routing needs at least two agents')
  assert.equal(new Set(REVIEWERS).size, REVIEWERS.length)
  assert.ok(Object.isFrozen(REVIEWERS))
})

test('a pull request from outside the pool goes to the primary reviewer', () => {
  assert.equal(reviewerFor('sonle5'), PRIMARY)
  assert.equal(reviewerFor(undefined), PRIMARY)
})

test('an agent-authored pull request goes to a peer, never to its author', () => {
  // GitHub rejects a review request to the author with 422, and an author
  // cannot approve their own pull request.
  assert.equal(reviewerFor(PRIMARY), PEER)
  assert.equal(reviewerFor(PEER), PRIMARY)
})

test('a third agent extends peer routing to the most senior non-author', () => {
  const pool = ['a', 'b', 'c']
  assert.equal(reviewerFor('a', pool), 'b')
  assert.equal(reviewerFor('b', pool), 'a')
  assert.equal(reviewerFor('c', pool), 'a')
  assert.equal(reviewerFor('human', pool), 'a')
})

test('a single-entry pool has no peer for its own pull requests', () => {
  assert.equal(reviewerFor('solo', ['solo']), null)
  assert.equal(reviewerFor('human', ['solo']), 'solo')
})

test('the routed reviewer is requested once, and again only after a dismissal', () => {
  const route = overrides => needsReviewRequest({
    reviewer: PEER, requested: [], reviewed: [], latestDismissed: false, ...overrides,
  })
  assert.equal(route({}), true)
  assert.equal(route({ requested: [PEER] }), false)
  assert.equal(route({ reviewed: [PEER] }), false)
  // Another account's request or verdict does not stand in for the routed reviewer's.
  assert.equal(route({ requested: [PRIMARY] }), true)
  assert.equal(route({ reviewed: [PRIMARY] }), true)
  // Code moved under a dismissed review, so ask again.
  assert.equal(route({ reviewed: [PEER], latestDismissed: true }), true)
})

test('a dismissal followed by an approval stops asking for review', () => {
  // The sequence dismiss → re-request → approve must settle. Counting any past
  // dismissal instead of the latest verdict re-requests an approved PR forever.
  for (const reviewer of [PRIMARY, PEER]) {
    const verdicts = latestVerdicts([
      { user: { login: reviewer }, state: 'DISMISSED' },
      { user: { login: reviewer }, state: 'APPROVED' },
    ], reviewer)
    assert.equal(verdicts.latestDismissed, false, reviewer)
    assert.equal(needsReviewRequest({
      reviewer, requested: [], reviewed: verdicts.reviewed, latestDismissed: verdicts.latestDismissed,
    }), false, reviewer)
  }
})

test('changes requested on an older head ask for review again', () => {
  const reviews = [{ user: { login: PEER }, state: 'CHANGES_REQUESTED', commit_id: 'old' }]
  const route = head => {
    const verdicts = latestVerdicts(reviews, PEER, head)
    return needsReviewRequest({
      reviewer: PEER, requested: [], reviewed: verdicts.reviewed, latestDismissed: verdicts.latestDismissed,
      staleChangesRequested: verdicts.staleChangesRequested,
    })
  }
  assert.equal(route('new'), true)
  // Nothing was pushed since the review, so there is nothing new to review.
  assert.equal(route('old'), false)
  // A request still outstanding is not repeated.
  assert.equal(needsReviewRequest({
    reviewer: PEER, requested: [PEER], reviewed: [PEER], latestDismissed: false, staleChangesRequested: true,
  }), false)
  // An approval, even on an older head, is not re-requested on push.
  const approved = latestVerdicts([{ user: { login: PEER }, state: 'APPROVED', commit_id: 'old' }], PEER, 'new')
  assert.equal(approved.staleChangesRequested, false)
})

test('only the routed reviewer’s dismissal asks for review again', () => {
  const reviews = [
    { user: { login: PRIMARY }, state: 'DISMISSED' },
    { user: { login: PEER }, state: 'APPROVED' },
  ]
  assert.equal(latestVerdicts(reviews, PEER).latestDismissed, false)
  assert.equal(latestVerdicts(reviews, PRIMARY).latestDismissed, true)
})

test('each reviewer’s latest verdict wins over their first', () => {
  const verdicts = latestVerdicts([
    { user: { login: PRIMARY }, state: 'CHANGES_REQUESTED' },
    { user: { login: 'someone' }, state: 'COMMENTED' },
    { user: { login: PRIMARY }, state: 'APPROVED' },
  ], PRIMARY)
  assert.deepEqual(verdicts.reviewed, [PRIMARY])
  assert.equal(verdicts.latestDismissed, false)
})

test('auto-merge is enabled only when GitHub can enforce the review', () => {
  assert.deepEqual(autoMergeBlockers(clean), [])

  assert.ok(autoMergeBlockers({ ...clean, base: 'master' }).includes(baseBranchError('master')))
  assert.ok(autoMergeBlockers({ ...clean, isDraft: true }).includes('Pull request is a draft.'))
  assert.ok(autoMergeBlockers({ ...clean, state: 'closed' }).includes('Pull request is closed.'))
})

test('unconfirmed mergeability blocks instead of passing', () => {
  // `null` is "GitHub has not computed it yet"; it is never evidence of a merge.
  for (const mergeable of [null, false]) {
    assert.ok(autoMergeBlockers({ ...clean, mergeable })
      .includes('GitHub has not confirmed the pull request is mergeable.'), String(mergeable))
  }
})

test('an unprotected base blocks auto-merge', () => {
  // Enabling auto-merge on an unprotected branch merges immediately, which is
  // the failure this gate exists to prevent.
  assert.ok(autoMergeBlockers({ ...clean, protectedBranch: false })
    .includes('`develop` is not protected; auto-merge would land unreviewed.'))
})

test('protected but without a review rule blocks as its own reason', () => {
  // The failure the admin-only protection read caused: `branchProtectionRule`
  // is null for every token without Administration, so a protected base looked
  // unprotected. The `protected` flag and `reviewDecision` are both readable
  // with a write token, and this case is the state they actually report —
  // protected, but no rule asks for review — which must not land unreviewed.
  const blockers = autoMergeBlockers({ ...clean, reviewDecision: null })
  assert.deepEqual(blockers, [
    '`develop` is protected but requires no approving review; auto-merge would land unreviewed.',
  ])
})

test('an unreadable protection flag is distinct from an unreadable rule', () => {
  // Two different failures, two different fixes: one is a token that cannot
  // see the branch, the other a branch setting. Neither may read as the other.
  assert.deepEqual(autoMergeBlockers({ ...clean, protectedBranch: null }), [
    'Cannot verify that `develop` is protected; the token cannot read the branch.',
  ])
  assert.deepEqual(autoMergeBlockers({ ...clean, protectedBranch: true, reviewDecision: null }), [
    '`develop` is protected but requires no approving review; auto-merge would land unreviewed.',
  ])
})

test('auto-merge is enabled only when both protection facts are known', () => {
  // The positive case: a protected base whose review decision says a review
  // rule applies. REVIEW_REQUIRED and CHANGES_REQUESTED both map to this, so
  // auto-merge waits for the approval instead of merging the head.
  assert.deepEqual(autoMergeBlockers(clean), [])
  // CHANGES_REQUESTED is the same fact as REVIEW_REQUIRED for this gate: a
  // review rule applies. Auto-merge may be enabled; GitHub still waits for the
  // approval and the required checks before it merges.
  assert.deepEqual(autoMergeBlockers({ ...clean, reviewDecision: 'CHANGES_REQUESTED' }), [])
  assert.deepEqual(autoMergeBlockers({ ...clean, reviewDecision: 'APPROVED' }), [])
})

test('an already-enabled auto-merge is told apart from a real failure', () => {
  // `synchronize` re-runs the mutation on every push, and GitHub refuses with
  // this message once it is on; every other failure must surface.
  assert.equal(autoMergeAlreadyEnabled(
    new Error('GraphQL: Pull request AutoMerge is already enabled (enablePullRequestAutoMerge)'),
  ), true)
  assert.equal(autoMergeAlreadyEnabled(
    new Error('GraphQL: Could not resolve to a node with the global id of \'PR_bogus\' (enablePullRequestAutoMerge)'),
  ), false)
  assert.equal(autoMergeAlreadyEnabled(
    'Head branch was modified. Review and try the merge again.',
  ), false)
})

test('a pull request that can merge now is told apart from a real failure', () => {
  // GitHub refuses auto-merge when nothing is pending; only failing optional
  // checks leave the merge state `unstable`.
  assert.equal(autoMergeNotNeeded(
    new Error('GraphQL: Pull request Pull request is in unstable status (enablePullRequestAutoMerge)'),
  ), true)
  assert.equal(autoMergeNotNeeded(
    new Error('GraphQL: Pull request Pull request is in clean status (enablePullRequestAutoMerge)'),
  ), true)
  assert.equal(autoMergeNotNeeded(
    new Error('GraphQL: Pull request Pull request is in dirty status (enablePullRequestAutoMerge)'),
  ), false)
  assert.equal(autoMergeNotNeeded(
    new Error('GraphQL: Pull request AutoMerge is already enabled (enablePullRequestAutoMerge)'),
  ), false)
})

const HEAD = 'c4086e28aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
let runId = 0
const run = (name, status, conclusion, slug = 'github-actions') => ({
  id: ++runId,
  name,
  status,
  conclusion,
  html_url: `https://github.test/runs/${runId}`,
  app: { slug },
})
const allPassed = () => GATING_CHECKS.map(name => run(name, 'completed', 'success'))

test('every gating check must succeed on the head commit', () => {
  assert.deepEqual(ciGate(allPassed()), { failing: [], pending: [] })
  assert.deepEqual(ciGate([]), { failing: [], pending: [...GATING_CHECKS] })
  const runs = allPassed()
  runs[1] = run(GATING_CHECKS[1], 'completed', 'cancelled')
  runs[2] = run(GATING_CHECKS[2], 'in_progress', null)
  const gate = ciGate(runs)
  assert.deepEqual(gate.failing.map(check => [check.name, check.conclusion]), [[GATING_CHECKS[1], 'cancelled']])
  assert.deepEqual(gate.pending, [GATING_CHECKS[2]])
})

test('the latest run of a gating check replaces the one it re-runs', () => {
  const failed = run(GATING_CHECKS[0], 'completed', 'failure')
  const rerun = run(GATING_CHECKS[0], 'in_progress', null)
  const rest = allPassed().slice(1)
  assert.deepEqual(ciGate([rerun, failed, ...rest]), { failing: [], pending: [GATING_CHECKS[0]] })
  const passed = run(GATING_CHECKS[0], 'completed', 'success')
  assert.deepEqual(ciGate([passed, failed, ...rest]), { failing: [], pending: [] })
})

test('a same-named check from another app does not count', () => {
  const runs = [run(GATING_CHECKS[0], 'completed', 'success', 'some-other-app'), ...allPassed().slice(1)]
  assert.deepEqual(ciGate(runs).pending, [GATING_CHECKS[0]])
})

test('gating checks a draft skipped are pending, never failing, so a draft gets no failing-checks comment', () => {
  // Replay of draft #52 at 7570d5cafd: all four gating jobs skip on a draft.
  const gate = ciGate(GATING_CHECKS.map(name => run(name, 'completed', 'skipped')))
  assert.deepEqual(gate, { failing: [], pending: [...GATING_CHECKS] })
  const blockers = autoMergeBlockers({ ...clean, isDraft: true, reviewDecision: 'APPROVED', gate })
  assert.ok(blockers.includes('Pull request is a draft.'))
  assert.equal(blockers.some(reason => reason.startsWith('Gating checks failed')), false)
  // An auto-merge left on from before the pull request went back to draft is still turned off.
  assert.equal(autoMergeAction({ blockers, gate, autoMergeEnabled: true }), 'disable')
  // Once marked ready the jobs run for real, and their run replaces the skip.
  const ready = ciGate([...GATING_CHECKS.map(name => run(name, 'completed', 'skipped')), ...allPassed()])
  assert.deepEqual(ready, { failing: [], pending: [] })
})

test('a skip created after a real run of the same check does not hide that run’s verdict', () => {
  // Replay of #96: a force-push and "ready for review" two seconds
  // apart started two runs of the preview workflow. The run that still saw a draft
  // skipped its job but got the higher check-run id.
  const rest = allPassed().slice(0, -1)
  const passed = run(GATING_CHECKS[3], 'completed', 'success')
  const skipped = run(GATING_CHECKS[3], 'completed', 'skipped')
  assert.deepEqual(ciGate([...rest, passed, skipped]), { failing: [], pending: [] })
  const failed = run(GATING_CHECKS[3], 'completed', 'failure')
  const skippedAfterFailure = run(GATING_CHECKS[3], 'completed', 'skipped')
  assert.deepEqual(ciGate([...rest, failed, skippedAfterFailure]).failing.map(check => check.name), [GATING_CHECKS[3]])
  const running = run(GATING_CHECKS[3], 'in_progress', null)
  const skippedWhileRunning = run(GATING_CHECKS[3], 'completed', 'skipped')
  assert.deepEqual(ciGate([...rest, running, skippedWhileRunning]).pending, [GATING_CHECKS[3]])
})

test('the issue sweep runs after the loop, so it sees a merge the loop made directly', () => {
  const workflow = readFileSync(new URL('../workflows/parity-loop.yml', import.meta.url), 'utf8')
  const job = workflow.slice(workflow.indexOf('\n  close-issues:\n'))
  assert.match(job, /\n    needs: loop\n/u)
  // Without a status function, a failed or skipped `loop` would skip the sweep.
  assert.match(job, /\n    if: \$\{\{ !cancelled\(\) \}\}\n/u)
})

test('an approval with failing checks on the head does not merge, and the comment names them', () => {
  // Replay of #26: approved, auto-merge on, `all checks passed` red on the head.
  const runs = [run(GATING_CHECKS[0], 'completed', 'failure'), ...allPassed().slice(1)]
  const gate = ciGate(runs)
  const blockers = autoMergeBlockers({ ...clean, reviewDecision: 'APPROVED', gate })
  assert.deepEqual(blockers, [`Gating checks failed on the head commit: \`${GATING_CHECKS[0]}\`.`])
  assert.equal(autoMergeAction({ blockers, gate, autoMergeEnabled: true }), 'disable')
  const { marker, body } = failingChecksComment({ headSha: HEAD, failing: gate.failing })
  assert.ok(body.startsWith(marker))
  assert.ok(marker.includes(HEAD))
  assert.ok(body.includes(`[\`${GATING_CHECKS[0]}\`](${gate.failing[0].url}): failure`))
})

test('pending gating checks block auto-merge and turn an enabled one off', () => {
  const gate = ciGate(allPassed().slice(1))
  const blockers = autoMergeBlockers({ ...clean, reviewDecision: 'APPROVED', gate })
  assert.deepEqual(blockers, [`Gating checks have not finished on the head commit: \`${GATING_CHECKS[0]}\`.`])
  assert.equal(autoMergeAction({ blockers, gate, autoMergeEnabled: true }), 'disable')
  assert.equal(autoMergeAction({ blockers, gate, autoMergeEnabled: false }), 'wait')
})

test('a blocker other than the gating checks leaves auto-merge as it is', () => {
  const gate = { failing: [], pending: [] }
  const blockers = autoMergeBlockers({ ...clean, mergeable: null, gate })
  assert.equal(autoMergeAction({ blockers, gate, autoMergeEnabled: true }), 'wait')
  assert.equal(autoMergeAction({ blockers: [], gate, autoMergeEnabled: false }), 'enable')
})

test('a pull request that changes a workflow file is left for a person to merge', () => {
  // GitHub refuses auto-merge and merge by the workflow token for workflow
  // changes, so trying only fails the run.
  const gate = { failing: [], pending: [] }
  const changedFiles = ['.github/workflows/macos-package.yml', 'apps/desktop/package.json']
  const blockers = autoMergeBlockers({ ...clean, reviewDecision: 'APPROVED', gate, changedFiles })
  assert.deepEqual(blockers, [
    'Changes workflow files (`.github/workflows/macos-package.yml`), which the workflow token cannot merge; a person merges this pull request.',
  ])
  assert.equal(autoMergeAction({ blockers, gate, autoMergeEnabled: false }), 'wait')
})

test('a rename out of .github/workflows still blocks auto-merge', () => {
  // The files listing gives a rename's old path only in previous_filename.
  const changedFiles = changedPaths([
    { filename: 'ci/old-macos-package.yml', previous_filename: '.github/workflows/macos-package.yml' },
    { filename: 'apps/desktop/package.json' },
  ])
  assert.deepEqual(changedFiles, ['ci/old-macos-package.yml', '.github/workflows/macos-package.yml', 'apps/desktop/package.json'])
  assert.deepEqual(autoMergeBlockers({ ...clean, changedFiles }), [
    'Changes workflow files (`.github/workflows/macos-package.yml`), which the workflow token cannot merge; a person merges this pull request.',
  ])
})

test('other files under .github do not block auto-merge', () => {
  const changedFiles = ['.github/parity-loop/run.mjs', '.github/pull_request_template.md', 'docs/.github/workflows/x.yml']
  assert.deepEqual(autoMergeBlockers({ ...clean, changedFiles }), [])
})

test('a finished workflow re-evaluates only this repository’s pull requests into develop', () => {
  const pull = (number, ref = TARGET_BASE, id = 7) => ({ number, base: { ref, repo: { id } } })
  const event = {
    repository: { id: 7 },
    workflow_run: { pull_requests: [pull(3), pull(3), pull(4, 'master'), pull(5, TARGET_BASE, 8), pull(6)] },
  }
  assert.deepEqual(workflowRunPullNumbers(event), [3, 6])
  assert.deepEqual(workflowRunPullNumbers({ repository: { id: 7 }, workflow_run: { pull_requests: [] } }), [])
  assert.deepEqual(workflowRunPullNumbers({}), [])
})

test('the review checklist forbids approving while a gating check is red or pending', () => {
  const checklist = readFileSync(new URL('../PARITY-REVIEW.md', import.meta.url), 'utf8')
  for (const name of GATING_CHECKS) assert.ok(checklist.includes(`\`${name}\``), name)
  assert.match(checklist, /Do not approve while any gating check on the head commit is failing or pending/u)
})

const evidenceBody = section => `## Motivation\n\nFixes #33\n\n## Testing\n\n![unit](https://example.test/unit.png)\n\n${EVIDENCE_HEADING}\n\n${section}\n`

test('a desktop or client pull request with an image in its evidence section is not flagged', () => {
  for (const labels of [['area/desktop'], ['area/client'], ['kind/bug-fix', 'area/desktop', 'area/client']]) {
    assert.equal(missingEvidenceWarning({
      labels,
      body: evidenceBody('**Before / after**: ![Dock icon at abc1234](https://example.test/dock.png)'),
    }), null, labels.join(','))
  }
  assert.equal(missingEvidenceWarning({
    labels: ['area/client'],
    body: evidenceBody('<img alt="About panel at abc1234" src="https://example.test/about.png">'),
  }), null)
})

test('a desktop or client pull request without an evidence image is flagged', () => {
  // An image elsewhere in the body, or one inside the template's comments, is
  // not evidence.
  const noImage = missingEvidenceWarning({
    labels: ['area/desktop'],
    body: evidenceBody('<!-- ![placeholder](https://example.test/x.png) -->\n**Before / after**: see the unit tests'),
  })
  assert.match(noImage, /`area\/desktop` but has no image in its `## User-visible evidence` section/u)
  const noSection = missingEvidenceWarning({ labels: ['area/client', 'area/desktop'], body: '## Motivation\n\n![x](https://example.test/x.png)\n' })
  assert.match(noSection, /`area\/desktop` and `area\/client` but has no `## User-visible evidence` section/u)
  assert.match(missingEvidenceWarning({ labels: ['area/client'], body: null }), /has no `## User-visible evidence` section/u)
})

test('the stated N/A path and other areas are not flagged', () => {
  assert.equal(missingEvidenceWarning({
    labels: ['area/desktop'],
    body: evidenceBody('N/A — no user-visible change: the diff only renames a test helper.'),
  }), null)
  assert.equal(missingEvidenceWarning({ labels: ['kind/doc', 'area/ci'], body: '' }), null)
})

test('the pull request template carries the evidence heading the check reads', () => {
  const template = readFileSync(new URL('../pull_request_template.md', import.meta.url), 'utf8')
  assert.ok(template.split('\n').includes(EVIDENCE_HEADING))
  assert.match(template, /N\/A — no user-visible change: <reason>/u)
})

const REPOSITORY = 'sonle5/deepseek-harness'
const MERGED_AT = '2026-11-26T19:13:09Z'
const AFTER_MERGE = Date.parse(MERGED_AT) + 60_000
const openIssue = (number, overrides = {}) => ({
  number, repository: REPOSITORY, state: 'OPEN', lastStateChangeAt: null, ...overrides,
})
const close = (pull, now = AFTER_MERGE) => issuesToClose({
  repository: REPOSITORY,
  pull: { mergedBy: LOOP_MERGER, mergedAt: MERGED_AT, issues: [], ...pull },
  now,
})

test('a loop merge closes every open issue in its closing references', () => {
  assert.deepEqual(close({ issues: [openIssue(8), openIssue(9)] }), [8, 9])
})

test('only closing references are candidates, so a bare or Refs mention closes nothing', () => {
  // `Refs #N` and a bare `#N` never enter `closingIssuesReferences`; a pull
  // request whose body only mentions issues reaches the sweep with none.
  assert.deepEqual(close({ issues: [] }), [])
})

test('a merge GitHub already applied closing keywords to is left to GitHub', () => {
  // A person's merge closes its issues itself, as #21 closed #19.
  assert.deepEqual(close({ mergedBy: 'sonle5', issues: [openIssue(19)] }), [])
  assert.deepEqual(close({ mergedBy: null, issues: [openIssue(19)] }), [])
})

test('an issue already closed, by hand or by GitHub, is not touched again', () => {
  assert.deepEqual(close({
    issues: [openIssue(8, { state: 'CLOSED', lastStateChangeAt: '2026-11-26T19:16:17Z' })],
  }), [])
})

test('an issue reopened after the merge stays open on every later sweep', () => {
  assert.deepEqual(close({
    issues: [openIssue(8, { lastStateChangeAt: '2026-11-26T20:00:00Z' })],
  }), [])
  // A reopen from before the merge does not count: the merge still fixes it.
  assert.deepEqual(close({
    issues: [openIssue(8, { lastStateChangeAt: '2026-11-25T10:00:00Z' })],
  }), [8])
})

test('an issue in another repository is not closed with this token', () => {
  assert.deepEqual(close({
    issues: [openIssue(5, { repository: 'deepseek-ai/deepseek-harness' }), openIssue(8)],
  }), [8])
})

test('merges older than the sweep window are history and are left alone', () => {
  const issues = [openIssue(20)]
  assert.deepEqual(close({ issues }, Date.parse(MERGED_AT) + CLOSE_WINDOW_MS), [20])
  assert.deepEqual(close({ issues }, Date.parse(MERGED_AT) + CLOSE_WINDOW_MS + 1), [])
})

test('the reviewed pull request is read only from a review-event run name', () => {
  const run = displayTitle => ({ workflow_run: { display_title: displayTitle } })
  assert.equal(reviewedPullNumber(run('weighted-approval-review-event:26')), 26)
  assert.equal(reviewedPullNumber(run('weighted-approval')), null)
  assert.equal(reviewedPullNumber(run('weighted-approval-review-event:0')), null)
  assert.equal(reviewedPullNumber(run('weighted-approval-review-event:26 extra')), null)
  assert.equal(reviewedPullNumber({ pull_request: { number: 26 } }), null)
})

test('only a loop merge that is still the branch head gets one post-merge dispatch', () => {
  const pulls = [
    { number: 3, mergedBy: 'sonle5', mergeCommit: 'c3' },
    { number: 2, mergedBy: 'github-actions', mergeCommit: 'c2' },
  ]
  assert.equal(loopMergeToDispatch({ head: 'c2', pulls, dispatched: false }), 2)
  assert.equal(loopMergeToDispatch({ head: 'c2', pulls, dispatched: true }), null)
  // A person's merge pushes and starts its own workflows.
  assert.equal(loopMergeToDispatch({ head: 'c3', pulls, dispatched: false }), null)
  // A newer push replaced the loop merge as head.
  assert.equal(loopMergeToDispatch({ head: 'c4', pulls, dispatched: false }), null)
})
