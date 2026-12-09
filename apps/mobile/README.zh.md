---
description: "手机应用在 WebView 中运行内置的 Web 客户端，经 Superagent 网关显示某个部署的 Session。"
---

# Nexus Superharness 移动端

[English](README.md) | 中文

## 概述

手机应用在 `react-native-webview` 的 WebView 中运行与 Web 端和桌面端相同的 Web 客户端，经 Superagent 网关连接到一个部署。它从本仓库的 `apps/web` 构建该客户端，因此每个发版都固定了自己的客户端副本，并让网关凭据不进入页面。Phase 0 的范围由 [sonle5/deepseek-harness#259](https://github.com/sonle5/deepseek-harness/issues/259) 决定；本页记录已构建的应用。

## 目录

- [页面如何到达部署](#how-the-page-reaches-a-deployment)
- [凭据归属](#credential-ownership)
- [WebView 认证决策](#webview-authentication-decision)
- [Metro 与 pnpm 工作区](#metro-and-the-pnpm-workspace)
- [开发](#develop)
- [证据](#evidence)
- [已知限制](#known-limitations)

<a id="how-the-page-reaches-a-deployment"></a>

## 页面如何到达部署

客户端以文档基址解析每条路由：`apps/web` 在站点根下提供它，[桌面端应用](../../apps/desktop/README.zh.md)把它转发给自有 Host。网关将每个部署发布在 `/gateway/native/<id>/` 之下，来自其他源的页面无法访问它：网关只接受同源 `Origin` 的 `/gateway/**` 请求，而 WebView 无法为 WebSocket 升级附加请求头。

因此页面直接运行在部署前缀上。`src/page-url.ts` 给出该前缀，`src/transport-source.ts` 将它安装为客户端的 `streamBaseUrl`，并经原生桥转发 Remote 流套接字；`src/relay.ts` 用应用内的客户端构建副本应答内置文件，其余页面路径携带所有者凭据交给网关，并隐藏 `set-cookie`。`src/bundle.ts` 解包由 `scripts/pack-bundle.ts` 写出的 `assets/web-bundle.tar.gz` 资源。

缺少的是页面文档。内置客户端依赖其 Host 的索引注入（`__DSH_BOOT__`、`__ModuleLoader__` 与就绪门）启动，而这些只由 Host 为页面渲染。因此 `src/document.ts` 拒绝渲染文档，而不是安装一个无法完成的门；`app/index.tsx` 报告该缺口，而不直接加载 WebView 无法携带所有者凭据访问的网关 URL。提供这些注入的 React Native 适配层另行合并。

<a id="credential-ownership"></a>

## 凭据归属

本手机的网关会话存放于 `expo-secure-store`：iOS 钥匙串（首次解锁后可访问，且不迁移到其他设备），或由 Android Keystore 支持的存储。外壳每次启动读取一次，只保存在进程内存中。Phase 1 会把该值替换为网关的设备流程，并在页面打开前加入 Face ID 或平台生物识别；Phase 0 读取为设备签发的会话。

本应用目前不会写入该值。全新安装会在“没有网关凭据”处停止，而不会到达适配层缺失状态；在 Phase 1 的登录落地之前，凭据需在应用之外预置（从开发构建或一次性脚本调用 `src/credential.ts` 中的 `writeCredential`）。

<a id="webview-authentication-decision"></a>

## WebView 认证决策

问题为页面给出三个选项，而承载层会转发客户端使用的全部三种载体，因此选择在于凭据存放的位置：

- **外壳转发，页面不持有凭据。** 这是选定方案。页面源提供内置文件，并转发 Session API、Remote 流套接字以及插件与资源路由；凭据只存在于原生代码中。
- **否决 WebView 存储中的 HttpOnly 网关 Cookie。** 页面脚本将因此持有会话，它以 `credentials: 'include'` 发出的每个请求都会携带它，这正是桌面端外壳避免的暴露。
- **否决原生代码桥接 Remote 流。** Remote 流是一条承载连接代所有流的 WebSocket；在原生代码中重新实现其分帧、续传与取消，等于重复 WebView 已经在运行的传输。

<a id="metro-and-the-pnpm-workspace"></a>

## Metro 与 pnpm 工作区

Metro 解析应用的 React Native 依赖，Expo 的版本检查（`expo install --check`）报告本 Expo SDK 期望的版本。Web 客户端不经过 Metro：它以 `apps/web` 的 Vite 构建形式进入 WebView。Metro 仍需为应用自身依赖解析 pnpm 布局，这些依赖从工作区存储链接；只有在后续阶段把工作区包引入 React Native 代码时，才需要自定义解析器。

<a id="develop"></a>

## 开发

1. 在仓库根目录运行 `pnpm install` 和 `pnpm run build:artifacts`，使客户端包拥有构建产物。
2. 将 `EXPO_PUBLIC_GATEWAY_URL` 设为网关源，`EXPO_PUBLIC_DEPLOYMENT_ID` 设为应用显示的部署。
3. 运行 `pnpm --filter @deepseek-ai/dsh-mobile run bundle:web`，构建客户端并打包为应用的 `assets/web-bundle.tar.gz`。
4. 运行 `pnpm --filter @deepseek-ai/dsh-mobile run prebuild`，然后运行 `run ios` 或 `run android`。

`pnpm --filter @deepseek-ai/dsh-mobile run test` 在无需模拟器的情况下运行应用的单元测试，覆盖请求映射、页面 URL、传输脚本、文档、转发与 bundle 归档。

<a id="evidence"></a>

## 证据

`.github/workflows/mobile-evidence.yml` 通过 `workflow_dispatch` 为拉取请求分支构建内置客户端与 iOS 模拟器应用并记录截图。它在自托管 Mac（`DSH_CI_MACOS=selfhosted`）上以独立并发组运行，因此不会与桌面端打包重叠；`scripts/mobile-evidence.sh` 将派生数据、它创建的模拟器与截图都保存在 `$RUNNER_TEMP` 下，并按提交命名每张截图。模拟器接受临时签名，因此开发构建无需签名身份。

<a id="known-limitations"></a>

## 已知限制

- 单一存储的所有者会话与单一部署；设备流程、Face ID、设备与吊销，以及部署选择器属于 Phase 1。
- 页面转发、套接字桥、bundle 读取与页面 URL 目前只有源码与单元测试。提供 Host 索引注入并在 WebView 旁运行转发逻辑的 React Native 适配层尚不属于本应用；应用会在启动时报告该缺口。
- 没有 Android 证据，也没有推送通知、收件箱、锁屏操作或分享面板输入；这些属于 Phase 2 和 Phase 3。
- 客户端在手机视口的 WebView 中渲染；客户端自身的移动布局修正属于 Phase 1。
- TestFlight 与 Play 内测的签名构建不属于本应用的构建范围。
