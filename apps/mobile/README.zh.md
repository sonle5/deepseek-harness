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

客户端以文档基址解析每条路由：`apps/web` 在站点根下提供它，[桌面端应用](../../apps/desktop/README.zh.md)把它转发给自有 Host。网关将每个部署发布在 `/gateway/native/<id>/` 之下，而从其他源提供的页面无法访问它：网关只接受同源 `Origin` 的 `/gateway/**` 请求，而 WebView 无法为 WebSocket 升级附加请求头。

因此应用自行提供页面。`src/page-url.ts` 给出部署前缀 `/gateway/native/<id>/`，WebView 以该前缀为 `<base>` 加载内置文档；`src/web-transport.ts` 为页面安装客户端的 `streamBaseUrl`，客户端用它作为 Remote 流套接字的基址。页面的每个请求与套接字都相对页面源指向网关路由。外壳在原生代码中应答页面源：内置文件取自应用内的 `apps/web/dist` 副本，其他路径则携带凭据转发给网关。凭据从不写入页面、其 Cookie 存储或其存储。

`src/bridge.ts` 负责该映射，并拒绝转发页面自带的凭据或源。`src/credential.ts` 从平台凭据存储读取网关会话。

<a id="credential-ownership"></a>

## 凭据归属

本手机的网关会话存放于 `expo-secure-store`：iOS 钥匙串（首次解锁后可访问，且不迁移到其他设备），或由 Android Keystore 支持的存储。外壳每次启动读取一次，只保存在进程内存中。Phase 1 会把该值替换为网关的设备流程，并在页面打开前加入 Face ID 或平台生物识别；Phase 0 读取为设备签发的会话。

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
2. 将 `EXPO_PUBLIC_GATEWAY_URL` 设为网关源，`EXPO_PUBLIC_DEPLOYMENT_ID` 设为应用显示的部署；通过应用的登录在设备上保存该部署的网关会话，或在开发构建中经 `src/credential.ts` 写入。
3. 运行 `pnpm --filter @deepseek-ai/dsh-mobile run build:web` 和 `run copy:web`，构建客户端 bundle 并复制到原生工程。
4. 运行 `pnpm --filter @deepseek-ai/dsh-mobile run prebuild`，然后运行 `run ios` 或 `run android`。

`pnpm --filter @deepseek-ai/dsh-mobile run test` 在无需模拟器的情况下运行应用的单元测试，覆盖请求映射、页面 URL 与传输脚本。

<a id="evidence"></a>

## 证据

`.github/workflows/mobile-evidence.yml` 通过 `workflow_dispatch` 为拉取请求分支构建 bundle 与原生应用并记录截图。它使用独立并发组，因此不会与桌面端打包重叠；构建目录与截图都保存在 `$RUNNER_TEMP` 下，且只做模拟器所需的签名。

<a id="known-limitations"></a>

## 已知限制

- 单一存储的所有者会话与单一部署；设备流程、钥匙串登录、Face ID、设备与吊销，以及部署选择器属于 Phase 1。
- 没有推送通知、收件箱、锁屏操作或分享面板输入；这些属于 Phase 2 和 Phase 3。
- 客户端在手机视口的 WebView 中渲染；客户端自身的移动布局修正属于 Phase 1。
- TestFlight 与 Play 内测的签名构建不属于本应用的构建范围。
