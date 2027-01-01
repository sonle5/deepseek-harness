---
description: "用 git 工作树快照和文件工具编辑前后的整文件捕获汇总每个顶层轮次改动的文件，以 workspace/changes Session 事件宣告，并提供摘要和逐文件对比，Host 重启后依然可用；配置、仓库要求与覆盖规则。"
kind: "package-reference"
---

# @deepseek-ai/dsh-workspace-changes

[English](README.md) | 中文

## 概述

本插件汇总每个顶层轮次改动了哪些文件、每个文件的行数，并提供每个所列文件在轮次开始与结束时的内容对比。比较轮次开始和结束时的 git 工作树快照；文件工具编辑的每个文件在首次编辑之前和轮次结束时各复制一份整文件，以此覆盖 git 覆盖不到的文件。没有仓库或没有 git 时，只列文件工具的编辑。Session 日志只收到一条写明轮号的 `workspace/changes` 事件；摘要和对比保存在 harness home 下，Host 重启后仍可用。Web 的改动文件卡片渲染它们。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

正式提供的 Web bundle 挂载本插件。任何具备 `subprocess` 能力且 Host 上有 git 可执行文件的组合都可以挂载它：

```yaml
- name: '@deepseek-ai/dsh-workspace-changes'
  config:
    maxFiles: 500
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `timeoutMs` | `3000` | 单条 git 命令允许运行的毫秒数；快照命令超时则放弃本轮记录，审阅操作超时则失败 |
| `outputMaxBytes` | `8388608` | 每条命令保留的 git 输出字节数，diff 列表更大时放弃本轮记录 |
| `maxFiles` | `500` | 单份摘要携带的最大文件数；`total` 仍报告完整数量 |
| `maxFileBytes` | `2097152` | 文件在文件工具编辑前后被捕获、或从快照读出做对比所允许的最大字节数；更大的文件不提供对比，其中在文件工具编辑前后被捕获的也不带行数 |
| `diffTimeoutMs` | `100` | 逐行对比允许运行的毫秒数，超时后退化为整文件替换 |
| `dshHome` | 自动解析 | 显式 harness home；省略时依次跟随 `$DSH_HOME` 与 `~/.dsh`。记录存放在其 `state/workspace-changes/` 下 |
| `retentionDays` | `30` | Session 最后一次记录轮次之后保留其记录的天数；更早的记录在插件加载时删除 |

本插件需要 `subprocess` 与 `fs` 服务。有工作目录且不是子代理来源的 Session 都会被记录；子代理 Session 不记录。快照通过私有 index 写入 Session 目录（harness home 下的 `state/workspace-changes/<Session id 的哈希>/`）中的对象目录，仓库自己的对象库以只读 alternate 的方式挂接；仓库的 index、对象、工作树和 ref 保持不变，用户此前未提交的改动也不会进入摘要。该目录比 Session 存活得更久；插件加载时删除最后一次记录早于 `retentionDays` 的所有 Session 目录。工作目录内的嵌套仓库和 submodule 记录为 gitlink，其内部改动不会出现。不在任何 git 仓库内的工作目录不做快照。没有 git 时——或者 macOS 上只有 `/usr/bin/git` 的开发者工具桩程序时——同样定位不到仓库，插件记录一次日志。两种情况下摘要都只列下文所述的文件工具编辑，并以工作目录作为工作区；shell 的改动不会出现。

在 `write`、`edit`、`apply_patch` 或有修改作用的 `str_replace_editor` 调用解析目标并取得修改防护之后，记录器在实际修改前把该文件复制到 Session 的目录，每轮每个路径只复制第一次，轮次结束时再复制一次；副本按其字节的 SHA-1 命名，相同内容只存一份。这一步不需要 git。仓库定位与显示路径跟随该轮开始时的工作目录；即使 Session 切换目录，文件捕获仍跟随该操作已解析的目标。快照覆盖到的路径保留 git 的行数；其余路径由副本提供，也就是匹配忽略模式的文件、仓库之外的文件，以及没有快照时的每一次文件工具编辑，行数来自两份副本的逐行对比，因此同一文件的重复编辑只计一次，文件工具编辑之后的 shell 改动也包含在内。轮次结束时内容没有变化的路径不会列出。超过 `maxFileBytes` 的副本不会保存：该文件列出时带 `oversized`，没有行数；两侧都这么大的路径同样列出，因为没读过的内容永远不能认定为没有改动。只差一个末尾换行的路径对比为两侧相同，而 git 仍会把那一行计入行数。`/tmp` 与平台临时目录下的文件被排除，除非它们位于仓库内。快照覆盖范围之外只通过 shell 命令做出的改动不会被记录。

记录器跟随 Host 对 Session 目录的每次移动：Session 进入 worktree 之后开始的 turn 在该检出目录中拍快照，并以它为基准列出相对路径；已经开始的 turn 保留它开始时的目录。每个文件携带持久的 `path`——位于工作目录内时为相对路径，否则为绝对路径——以及用于排序和标签的 `display` 路径：相对路径，仓库内位于工作目录之上的文件为 `../` 路径，家目录下的文件为 `~` 路径，其余为绝对路径。文件按 `display` 的码元顺序排序，因此上级路径和绝对路径排在工作目录自身文件之前。`workspace/changes` 事件只携带轮号；`ctx.workspaceChanges.summary(sessionId, seq)` 解析为该序号的事件宣告的摘要：记录器存活时从内存读取，之后从 Session 的记录文件读取；本 Host 从未记录、记录已过期或记录文件不可读时解析为 undefined。`ctx.workspaceChanges.diff(sessionId, seq, index, signal)` 对比该下标所列的文件：从两棵快照树或两份副本得出带三行上下文的 hunk；git 报告为二进制或某一侧含 NUL 字节时返回 `binary`；某一侧超过 `maxFileBytes` 时返回 `oversized`。逐行对比运行超过 `diffTimeoutMs` 时退化为一个替换全部行的 hunk，并标记 `coarse`。因此 Host 重启后重新打开的对话，只要记录仍被保留，先前轮次显示同样的卡片和对比。

intent 监听器在策略准入后、提供方修改前捕获 `apply_patch` 的每个新增、更新、删除和移动目标；移动捕获两端。Review 将每个路径与首次基线比较并列出净变化，包括中止补丁已经完成的效果。绑定到非本地工具环境的调用不会被捕获，因为它们修改的是该环境中的文件，而不是 Session 目录。

### 审阅操作

`workspaceChanges` 服务还能对已送出摘要中的文件执行操作。`reviewState` 报告该轮是否有仓库，以及每个所列文件是否已暂存、能否暂存、本轮开始时的内容是否仍可用。`revert` 把文件在本轮开始时的内容写回工作区，或删除本轮新建的文件；快照覆盖的路径通过私有对象目录用 `git restore --source=<基线 tree> --worktree` 恢复，捕获的路径从捕获副本复制回去。给出改动块索引时，`revert` 将该对比改动块的反向补丁应用到当前文件，若之后的编辑改变了这些行则以 `conflict` 拒绝。还原不改动仓库的索引、对象和引用。`stage` 为快照覆盖的路径更新仓库自身的索引（重命名同时覆盖旧路径），取消暂存则把条目重置为 `HEAD`；`commit` 以仓库自身的配置、身份和钩子运行 `git commit`，并返回短提交号。没有仓库的摘要对所有操作都以 `not-git` 拒绝。同一 Session 的操作逐个运行，排在已排队的快照之后。Host 重启后，从记录文件读回的摘要仍可评审：`reviewState` 与各操作按记录中写明的仓库解析该记录所列的文件，因此只要记录和仓库仍在，那一轮的评审状态和操作都与重启前相同；记录中的仓库已不存在、或该轮本就在仓库外运行时，评审保持只读。重启后执行的还原只留在当前运行的 Host 中，由它在退出前报告为已还原；暂存和提交写入仓库自身的索引与引用，因而会保留。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

每个 Session 一个 `TurnRecorder`，串行化其 git 工作。`turn/start` 排入基线：`rev-parse` 每个 Session 只定位一次仓库并创建 Session 的对象目录，然后以仓库 index 为种子在临时 index 上执行 `add --all --ignore-errors` 与 `write-tree` 得到 tree id；不可读的文件被跳过并以 git 的退出码 1 报告，快照接受这个退出码。每轮持有自己的状态对象，因此被中断的轮次仍在运行的记录会在下一轮开始后保留自己那一轮的文件。每条命令都带 `GIT_OBJECT_DIRECTORY` 指向 Session 的对象目录、`GIT_ALTERNATE_OBJECT_DIRECTORIES` 指向仓库的 objects，因此已提交内容从仓库读取，新对象不会落进仓库。每次 `tools/pre-execute` 都等待该队列，因此没有修改能先于其基线发生；文件系统的 `fs/write-intent`、`fs/edit-intent` 与 `fs/delete-intent` waterfall 委托防护决策，然后排入并等待对已解析目标的捕获，确保副本先于修改，`tool/result` 事件只标记本轮有结果需要记录。`agent/turn-stopping` 在轮内记录：第二次快照、两棵树之间的 `diff-tree -r -M --numstat`、对工作树内已捕获路径的 `check-ignore`、对每个未覆盖路径的第二次复制与逐行对比、追加事件，以及按事件序号保存摘要和每个所列文件两侧的内容来源，即快照树中的路径或一份副本。随后同一份记录以原子方式写入 Session 目录下的 `records/<seq>.json`，记下仓库的根目录、git 目录和对象目录，每个快照一侧以 tree id 和路径表示，每份副本以其 SHA-1 表示，并把该目录的修改时间设为写入时间，供保留期清理使用。读回的记录文件会经过校验，因此副本名只能是哈希，不能指向目录之外的路径；无效文件会被报告，且不提供摘要。对比在被请求时计算：`ls-tree -l` 定位快照一侧并取其大小，`cat-file blob` 在 `maxFileBytes` 之内读出，副本从磁盘读取，两侧随后走同一个带超时的逐行对比。`turn/end` 仅在最后一次记录尝试之后仍有工具结果结束时再次记录，这覆盖了中止、失败和被转向的轮次，且不会重复一次失败的尝试；早先记录之后的空列表会取代它。仓库的 index 只读取。

git 通过 `subprocess` 能力运行，使用净化后的环境、`GIT_CONFIG_COUNT=0`（凭据清理会移除索引配置的键，因此不继承这些环境配置）、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、配置的超时与有界输出。任何步骤失败都会放弃本轮记录并给出警告；下一轮重新开始。Session 释放与插件释放会中止排队的工作并忘记内存中的记录；Session 的目录保留。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Web 产出物](../../client/ui-deliverables/README.zh.md)——读取所提供摘要并打开其文件的改动文件卡片。
- [子进程能力](../../subprocess/README.zh.md)——git 运行所经过的接缝。
- [历史本轮改动文件卡片决策](../../../.agents/notes/archived/feature/2026-09-11-turn-changed-files-card.md)——快照设计、覆盖规则、暂缓的影子仓库与被否决的备选方案。

<a id="model-experience"></a>
## 模型体验

无，因为记录器只追加一条仅写日志、只有客户端读取的 `workspace/changes` 事件，不注册任何面向模型的内容。

#### KV Cache 影响

这里的内容不会进入模型请求，因此不影响提供方缓存复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 记录、快照对象和捕获的副本只由插件加载时的保留期清理删除；删除 Session 不会更早删除其目录。
- 记录把仓库的对象目录记为 alternate，快照树从中读取已提交内容；轮次之后仓库被移动、删除或被垃圾回收时，该轮的对比会失败，摘要仍然保留。
- 启用 `core.splitIndex` 时，Git 仍可能在仓库里写入 `sharedindex.*`。快照命令会覆盖 `core.hooksPath` 并设置 `core.fsmonitor=false`。Git 2.35.1 及更早版本会把这个布尔值当作钩子路径。
- 快照命令会禁用仓库或工作树配置中声明的过滤器，包括这些配置引用的文件中声明的过滤器。只在系统或用户全局配置中声明的过滤器仍会运行。如果两处配置有同名过滤器，快照会禁用它。生成快照期间，配置仍可能变化。
- 插件先在临时索引中记录改动和删除，再用 `git add --renormalize` 重新读取使用被禁用过滤器的文件，避免复用之前经过过滤的内容。禁用 Git LFS 过滤器后，临时存储可能需要容纳完整文件。如果无法确定过滤器或重新读取文件失败，插件会发出警告，只汇总文件工具的改动。
- `rev-parse --absolute-git-dir` 需要 Git 2.13 或更高版本。Git 2.26 之前的版本不支持 `--show-scope`，仓库本地配置中有过滤器或 `extensions.worktreeConfig` 时，插件只汇总文件工具的改动。如果仓库格式不受支持或 Git 出现其他错误，插件会发出警告并放弃本轮记录，而不是把它当成普通目录。
- Session 的首次快照会把工作树里所有未跟踪且未被忽略的文件写进 Session 的目录；没有 `.gitignore` 却带着大体积构建产物的仓库，在保留期内会在 harness home 下占用同等的磁盘空间。
- 用户在轮次进行中自己做的编辑会被算到该轮。
- 不在任何 git 仓库内的工作目录只列文件工具的编辑，卡片里因此没有 shell 改动；Harness home 下的影子仓库暂缓，直到其排除规则能可靠地代替缺失的 `.gitignore`。
- 快照覆盖范围之外只捕获文件工具点名的路径：那里只被 shell 命令改动的文件不会出现，在首次文件工具调用之前被两者都改过的文件从该调用起开始对比。
- 每次文件工具编辑都会把整个文件复制一次，每轮每个路径一次，上限 `maxFileBytes`，即使快照也覆盖该路径；副本随 Session 的目录一起保留。
- 对比会把所列文件的完整文本送到客户端，包括被忽略的文件、工作目录之上的仓库文件和工作区外的文件；摘要路由只送路径、行数和该轮开始时所在的目录。必须把这类内容留在 Host 上的部署应把本插件组合出去。
- 退化为整文件替换的对比携带两侧的全部行，最多两倍 `maxFileBytes`。
- Windows 路径在 `path` 中保留原生分隔符；`display` 始终用斜杠分隔。
- 即使用户在该轮之后又编辑了文件，还原也会恢复本轮开始时的内容；只有改动块还原会检测之后的编辑，且只检测该改动块自身的行。还原本轮新建文件的唯一改动块会留下空文件；整文件还原则删除该文件。快照按 git 存储的形式保存文件，即经过换行符转换之后，因此快照覆盖路径的整文件还原写入的是仓库检出形式：在 `core.autocrlf` 或 `text`/`eol` 属性下，本轮开始时换行符与该形式不同的文件会以转换后的形式恢复。暂存只覆盖仓库工作区内未被忽略的路径；被捕获的忽略文件或仓库之外的文件可以还原，但不能暂存。
- 提交使用仓库自身的身份和钩子；未配置 `user.name` 和 `user.email`，或钩子拒绝时，以 git 的消息失败。`timeoutMs` 同时限制提交及其钩子：运行更久的钩子（例如运行 lint 或测试的钩子）会被终止，提交报告为失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
