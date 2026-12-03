# Agent Note: Python runtime 构建使用 uv 提供 CPython 3.10

Status: implemented

[English](2026-12-03-python-runtime-uv-toolchain.md) | 中文

## 问题

[build-exe-for-python-sdk.yml](../../../../.github/workflows/build-exe-for-python-sdk.yml) 通过 `actions/setup-python` 提供 Python 3.10。它在 macOS 上会在读取任何环境变量之前把 `AGENT_TOOLSDIRECTORY` 改写为 `/Users/runner/hostedtoolcache`，因此工作流层面的任何覆盖都无效；其 tarball 的 `setup.sh` 还会执行 `sudo installer -pkg … -target /`（上游已关闭覆盖请求，[actions/setup-python#974](https://github.com/actions/setup-python/issues/974)）。自 #196 在 `DSH_CI_MACOS=selfhosted` 下把 `node24-macos-arm64` 通道路由到自托管 Mac 后，该通道在第一步就以 `mkdir: /Users/runner: Permission denied` 失败：运行器没有 `/Users/runner`，`sudo -n` 只批准 `pmset`，而上游文档所述托管工具缓存布局需要主机上的管理员操作。

## 决策

构建器的两个作业都改用 `astral-sh/setup-uv@v10.4.1`，固定 `version: '0.11.23'` 与 `python-version: '3.10'`，两个作业都为该动作设置指向 `runner.temp` 下私有目录 `setup-python-<run>-<attempt>-<job>` 的 `UV_PYTHON_INSTALL_DIR`，并以 `uv python install 3.10 --no-bin` 安装到其中。该动作只导出 `UV_PYTHON`，因此该步骤还把解释器所在目录（含 `python`）追加到 `GITHUB_PATH`，使受管的 3.10 在后续所有步骤中先于镜像自带解释器；在 Windows 通道的 bash 下，它通过 `cygpath` 写入 POSIX 路径。`build` 作业还把 `UV_TOOL_DIR` 与 `UV_TOOL_BIN_DIR` 导出到 `runner.temp` 下的私有目录，与该作业私有的 pnpm 与 node 目标一致，使持久主机上的多个注册实例不会共用同一个全机二进制；`sdk-wheel` 运行在托管 Linux 上，使用该动作默认的工具 bin，即镜像的 `/opt/hostedtoolcache/uv/…/bin`。`sdk-wheel` 作业缓存受管解释器（`cache-python: true`），因为其运行耗时主要来自下载而非 wheel 构建；共用同一目录使该缓存覆盖作业实际安装的解释器。

后续命令保留普通的 `python` 入口，而不使用 `uv run`：后者的解释器选择跟随 `UV_PYTHON`，该值一旦漂移就会另行下载解释器。`pip install uv` 及其未预热的 pip 缓存一并移除；Python 测试通道与发布工作流仍在托管镜像上保留 `actions/setup-python`。

## 已考虑的替代方案

**准备主机。** 上游文档所述的答案是在主机上为运行器用户创建 `/Users/runner/hostedtoolcache` 并授予 `sudo installer`；这是代理无法执行的一次性管理员操作，且使该通道依赖主机状态。

**把该通道移回 `macos-latest`。** 去掉自托管分支可恢复托管容量，却部分逆转了 #196——后者正是为了让该通道不再在运行器接手前被取消。

**在托管运行器上保留 `actions/setup-python` 并按 `runner.environment` 分支。** 两条工具链分支意味着每次运行都有一条未被实际执行，而这条分支本身正是路由变化时最先失效的部分。

## 后果

Python runtime 构建器不再依赖托管工具缓存路径或管理员安装器，因此自托管 Mac 通道在运行器 HOME 下自备可重定位的 CPython，后续运行通过私有工具目录复用 uv。工具链验证从固定的托管镜像转移到带版本的 uv 下载。`python/sdk` 仍声明 `requires-python >= 3.10`，因此 SDK 依旧可安装到构建器未提供的解释器上。
