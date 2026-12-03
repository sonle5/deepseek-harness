# 产出物

[English](deliverables.md) | 中文

记录一轮交给用户的东西，由 [deliverables 包组](../../packages/deliverables/README.zh.md)拥有：模型通过 `present` 工具声明的文件，记在一个只写日志的 Session 事件里；这一轮改动的文件，由轮开始和轮结束时的 git 工作树快照对比得出，git 覆盖不到的路径则由文件工具每次编辑前后的整文件捕获得出，用一个只写日志的事件宣告，并由 Host 服务（Host 重启后依然可用）连同每个所列文件在轮开始与轮结束时的对比一起提供。它们只由客户端读取，Web [产出物插件](../../packages/client/ui-deliverables/README.zh.md)在轮末渲染两者。工具行为、快照机制和配置见 [`tool-present`](../../packages/deliverables/tool-present/README.zh.md) 与 [`workspace-changes`](../../packages/deliverables/workspace-changes/README.zh.md) 的包 README。

源码：[`packages/deliverables/tool-present/src/types.ts`](../../packages/deliverables/tool-present/src/types.ts)、[`packages/deliverables/workspace-changes/src/types.ts`](../../packages/deliverables/workspace-changes/src/types.ts)

补丁调用使用相同的摘要与对比 API。对于 Git 覆盖之外的路径，移动形成源删除与目标新增；停止的提交只贡献实际文件净变化。[采集规则](../../packages/deliverables/workspace-changes/README.zh.md#use-this-package)定义路径选择与观察行为。

## `PresentedFile`：一条声明的交付

```ts type-equiv
/** A declared filesystem file whose current contents remain at its source path. */
interface PresentedFile {
  /** Original absolute path or path relative to the Session working directory. */
  path: string
  /** Optional description supplied by the model. */
  description?: string
}
```

## `WorkspaceChangedFile`：一个改动的文件

```ts type-equiv
/** One file changed during a turn, with line counts from git or from the whole-file captures around its file-tool edits. */
interface WorkspaceChangedFile {
  /** Path relative to the Session working directory, or an absolute Host path outside it. */
  path: string
  /**
   * Sort key and label: the relative path inside the working directory, a
   * `../` path for repository files above it, a `~` path under the home
   * directory, otherwise the absolute path. Always slash-separated.
   */
  display: string
  /** Lines added; zero for a binary or oversized file. */
  added: number
  /** Lines deleted; zero for a binary or oversized file. */
  deleted: number
  /** Present when git reported the file as binary, or when a captured side holds a NUL byte. */
  binary?: true
  /** Present when a captured side exceeded the plugin's `maxFileBytes`; the file is listed without counts or comparison. */
  oversized?: true
}
```

## `WorkspaceChangesSummary`：一轮的改动摘要

```ts type-equiv
/** Files changed during one top-level turn, kept on the Host until the plugin's retention period expires. */
interface WorkspaceChangesSummary {
  /** The turn whose file changes this summary describes. */
  turn: number
  /** The Session working directory `path` values are relative to, as it stood when the turn started. */
  cwd: string
  /** Changed files in `display` order, capped at the plugin's `maxFiles`. */
  files: WorkspaceChangedFile[]
  /** Complete changed-file count, including files omitted by the cap. */
  total: number
  /** Lines added over every changed file, including files omitted by the cap. */
  added: number
  /** Lines deleted over every changed file, including files omitted by the cap. */
  deleted: number
  /** Git tree ids of the turn-start and turn-end snapshots; absent when no snapshot was taken. */
  snapshot?: { before: string; after: string }
}
```

## `WorkspaceDiffHunk`：一个 unified diff hunk

```ts type-equiv
/** One unified-diff hunk with three context lines; every line keeps its `+`, `-`, or space prefix. */
interface WorkspaceDiffHunk {
  /** First line of the hunk in the turn-start content, 1-based; a side without lines starts at 1 with zero lines. */
  oldStart: number
  /** Lines of the hunk taken from the turn-start content. */
  oldLines: number
  /** First line of the hunk in the turn-end content, 1-based; a side without lines starts at 1 with zero lines. */
  newStart: number
  /** Lines of the hunk taken from the turn-end content. */
  newLines: number
  /** Hunk body in order, each line prefixed with `+`, `-`, or a space. */
  lines: string[]
}
```

## `WorkspaceFileDiff`：一个文件的对比

```ts type-equiv
/** The comparison of one listed file's turn-start and turn-end contents, computed when asked for. */
type WorkspaceFileDiff =
  | {
    kind: 'text'
    /** The listed file's `path`. */
    path: string
    /** The listed file's `display`. */
    display: string
    /** Whether the file existed at turn start. */
    before: boolean
    /** Whether the file existed at turn end. */
    after: boolean
    /** Hunks in file order; empty when both sides hold the same lines. */
    hunks: WorkspaceDiffHunk[]
    /** True when the line comparison exceeded the plugin's `diffTimeoutMs` and every line is shown as replaced. */
    coarse: boolean
  }
  /** A side git reported as binary or that holds a NUL byte; no lines are served. */
  | { kind: 'binary'; path: string; display: string }
  /** A side larger than the plugin's `maxFileBytes`; no lines are served. */
  | { kind: 'oversized'; path: string; display: string }
```

## `WorkspaceReviewFile`：审阅对一个文件可做的操作

```ts type-equiv
/** What a review may do with one listed file, index-aligned with the summary's `files`. */
interface WorkspaceReviewFile {
  /** Whether the file lies in the repository's work tree outside its ignore rules, so staging covers it. */
  stageable: boolean
  /** Whether the repository's index holds a change to the file, or to its old path after a rename. */
  staged: boolean
  /** Whether the file's turn-start content was kept, so a revert can restore it; false for a file captured over the byte cap. */
  revertible: boolean
  /** Whether a whole-file revert of this file succeeded. */
  reverted: boolean
  /** Indexes into the comparison's hunks whose revert succeeded. */
  revertedHunks: number[]
}
```

## `WorkspaceReviewState`：审阅所依据的仓库状态

```ts type-equiv
/** The repository facts a review of one summary acts on. */
type WorkspaceReviewState =
  /** The turn's directory is outside any repository, or the Host has no git; the review stays read-only. */
  | { git: false }
  | {
    git: true
    /** Whether the repository's index holds any change, which a commit would record. */
    hasStaged: boolean
    files: WorkspaceReviewFile[]
  }
```

## `WorkspaceActionResult`：一次审阅操作的结果

```ts type-equiv
/** The settled result of a revert, a stage, an unstage, or a commit. */
type WorkspaceActionResult =
  | { ok: true; /** The short id of the new commit; present on a commit only. */ commit?: string }
  | {
    ok: false
    /**
     * `not-git` for a summary without a repository; `conflict` when the hunk's lines no longer match the file;
     * `unavailable` when the turn-start content was not kept, the hunk does not exist, or the file exceeds the byte cap;
     * `empty` when a commit has no message or nothing is staged; `failed` when git or the filesystem refused.
     */
    reason: 'not-git' | 'conflict' | 'unavailable' | 'empty' | 'failed'
    /** The refusing command's output or the filesystem error, for `failed`. */
    detail?: string
  }
```

## `WorkspaceChanges`：提供摘要与对比并对其文件执行操作的 Host 服务

```ts type-equiv
/**
 * Serves the summaries and file comparisons the recorder keeps, for live Sessions and Sessions reopened after a Host
 * restart, and acts on the files of the turns those records describe, whether the running Host recorded them or read
 * them back.
 */
interface WorkspaceChanges {
  /**
   * The summary announced by one `workspace/changes` event.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @returns the summary, or undefined when this Host never recorded it, its record expired, or its record file is unreadable.
   */
  summary(sessionId: SessionId, seq: number): Promise<WorkspaceChangesSummary | undefined>
  /**
   * Compare one listed file's contents at turn start and turn end.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param signal - cancels the reads.
   * @returns the comparison, or undefined when this Host never recorded the summary, its record expired, or no file has that index.
   * @throws when the record file is unreadable or a content read fails.
   */
  diff(sessionId: SessionId, seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined>
  /**
   * Read what a review of one summary may do: whether it has a repository, and each listed file's staging and revert state.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param signal - cancels the index read.
   * @returns the state, or undefined when no record exists for it or its record file is unreadable; a turn whose
   * repository is gone reports every listed file as unavailable. A record read back after a restart reports the reverts
   * this Host performed on it, since reverts are not stored.
   * @throws when the record file is unreadable or git fails to read the repository's index.
   */
  reviewState(sessionId: SessionId, seq: number, signal: AbortSignal): Promise<WorkspaceReviewState | undefined>
  /**
   * Write turn-start content back to the work tree. Without a hunk the whole file returns to its turn-start
   * content, or is deleted when it did not exist; with a hunk only that hunk's lines are reverted in the current
   * file, which fails with `conflict` once later edits changed them. The repository's index and refs stay unchanged.
   * Actions on one Session run one at a time, after its queued snapshots.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param hunk - an index into the file's comparison hunks, or undefined for the whole file.
   * @param signal - cancels the action before it writes.
   * @returns the result, undefined when no file has that index, or `failed` when the record cannot be read.
   */
  revert(
    sessionId: SessionId, seq: number, index: number, hunk: number | undefined, signal: AbortSignal,
  ): Promise<WorkspaceActionResult | undefined>
  /**
   * Stage or unstage one listed file in the repository's own index; a rename covers its old path too.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param staged - true to stage the work-tree content, false to reset the index entry to `HEAD`.
   * @param signal - cancels the action.
   * @returns the result, undefined when no file has that index, or `failed` when the record cannot be read.
   */
  stage(sessionId: SessionId, seq: number, index: number, staged: boolean, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>
  /**
   * Commit everything staged in the summary's repository with the repository's own configuration and hooks.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param message - the commit message; blank refuses with `empty`.
   * @param signal - cancels the commit.
   * @returns the result with the new commit's short id, or `failed` when the record cannot be read.
   */
  commit(sessionId: SessionId, seq: number, message: string, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>
}
```

## 持久事件与提供的摘要

`tool-present` 通过声明合并把 `deliverables/presented: { turn; callId; files: PresentedFile[] }` 加入 `SessionEventMap`，每次 `present` 的最终结果成功时追加一条。`workspace-changes` 合并 `workspace/changes: { turn }`，在顶层轮停止时追加；该事件宣告的摘要不在日志里，而是由 `workspaceChanges.summary(sessionId, seq)` 按事件序号从 Host 的记录文件返回，因此 Host 重启后重新打开的对话，在插件保留期满之前，先前轮次仍保留改动文件卡片。`workspaceChanges.diff(sessionId, seq, index, signal)` 按同样的条件对比一个所列文件。在 git 工作区中，即使 Host 已重启，`reviewState`、`revert`、`stage` 与 `commit` 也会对同一摘要的文件执行操作：它们读取该轮的记录文件，并按记录中的仓库操作；还原把轮开始时的内容写回工作树，暂存与提交使用仓库自己的索引和配置。不在仓库中的摘要报告 `{ git: false }`；记录中的仓库已不存在、或该轮本就在仓库外运行时，评审保持只读。同一轮后来的事件替代先前的，客户端只保留最新一条。生成的[持久化目录](../persistence-catalog.zh.md#deliverablespresented--log-only)记录了两处声明位置。两个事件都不会进入模型请求。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkspacechanges--workspacechanges"></a>

### `ctx.workspaceChanges` — `WorkspaceChanges`

Serves the summaries and file comparisons the recorder keeps, for live Sessions and Sessions reopened after a Host restart, and acts on the files of the turns those records describe, whether the running Host recorded them or read them back.

```ts cordis-catalog
/**
 * The summary announced by one `workspace/changes` event.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @returns the summary, or undefined when this Host never recorded it, its record expired, or its record file is unreadable.
 */
summary(sessionId: SessionId, seq: number): Promise<WorkspaceChangesSummary | undefined>

/**
 * Compare one listed file's contents at turn start and turn end.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @param index - the file's index in the summary's `files`.
 * @param signal - cancels the reads.
 * @returns the comparison, or undefined when this Host never recorded the summary, its record expired, or no file has that index.
 * @throws when the record file is unreadable or a content read fails.
 */
diff(sessionId: SessionId, seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined>

/**
 * Read what a review of one summary may do: whether it has a repository, and each listed file's staging and revert state.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @param signal - cancels the index read.
 * @returns the state, or undefined when no record exists for it or its record file is unreadable; a turn whose
 * repository is gone reports every listed file as unavailable. A record read back after a restart reports the reverts
 * this Host performed on it, since reverts are not stored.
 * @throws when the record file is unreadable or git fails to read the repository's index.
 */
reviewState(sessionId: SessionId, seq: number, signal: AbortSignal): Promise<WorkspaceReviewState | undefined>

/**
 * Write turn-start content back to the work tree. Without a hunk the whole file returns to its turn-start
 * content, or is deleted when it did not exist; with a hunk only that hunk's lines are reverted in the current
 * file, which fails with `conflict` once later edits changed them. The repository's index and refs stay unchanged.
 * Actions on one Session run one at a time, after its queued snapshots.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @param index - the file's index in the summary's `files`.
 * @param hunk - an index into the file's comparison hunks, or undefined for the whole file.
 * @param signal - cancels the action before it writes.
 * @returns the result, undefined when no file has that index, or `failed` when the record cannot be read.
 */
revert( sessionId: SessionId, seq: number, index: number, hunk: number | undefined, signal: AbortSignal, ): Promise<WorkspaceActionResult | undefined>

/**
 * Stage or unstage one listed file in the repository's own index; a rename covers its old path too.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @param index - the file's index in the summary's `files`.
 * @param staged - true to stage the work-tree content, false to reset the index entry to `HEAD`.
 * @param signal - cancels the action.
 * @returns the result, undefined when no file has that index, or `failed` when the record cannot be read.
 */
stage(sessionId: SessionId, seq: number, index: number, staged: boolean, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>

/**
 * Commit everything staged in the summary's repository with the repository's own configuration and hooks.
 * @param sessionId - the Session that appended the event.
 * @param seq - the event's sequence number.
 * @param message - the commit message; blank refuses with `empty`.
 * @param signal - cancels the commit.
 * @returns the result with the new commit's short id, or `failed` when the record cannot be read.
 */
commit(sessionId: SessionId, seq: number, message: string, signal: AbortSignal): Promise<WorkspaceActionResult | undefined>
```

Types: [SessionId](core.zh.md)

Source: [`packages/deliverables/workspace-changes/src/types.ts`](../../packages/deliverables/workspace-changes/src/types.ts)
<!-- END GENERATED cordis-surface -->
