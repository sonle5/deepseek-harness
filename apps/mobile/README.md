---
description: "The phone application shows one deployment's Sessions by running the bundled Web client in a WebView against the Superagent gateway."
---

# Nexus Superharness Mobile

English | [中文](README.zh.md)

## Summary

The phone application runs the same Web client as the Web and Desktop applications in a `react-native-webview` WebView, connected to one deployment through the Superagent gateway. It builds that client from this repository's `apps/web`, so a release pins the client it bundles, and it keeps the gateway credential out of the page. Phase 0 of [sonle5/deepseek-harness#259](https://github.com/sonle5/deepseek-harness/issues/259) owns scope; this page records the application as built.

## Table of Contents

- [How the page reaches a deployment](#how-the-page-reaches-a-deployment)
- [Credential ownership](#credential-ownership)
- [WebView authentication decision](#webview-authentication-decision)
- [Metro and the pnpm workspace](#metro-and-the-pnpm-workspace)
- [Develop](#develop)
- [Evidence](#evidence)
- [Known limitations](#known-limitations)

<a id="how-the-page-reaches-a-deployment"></a>

## How the page reaches a deployment

The client resolves every route relative to its document base, which `apps/web` serves beneath the site root and the [Desktop application](../../apps/desktop/README.md) forwards to its Host. The gateway publishes one deployment beneath `/gateway/native/<id>/`, and a page from another origin cannot reach it: the gateway admits `/gateway/**` only with a same-origin `Origin`, and a WebView cannot attach a header to a WebSocket upgrade.

The page therefore runs on the deployment prefix itself. `src/page-url.ts` names that prefix, `src/transport-source.ts` installs it as the client's `streamBaseUrl` and relays the Remote stream socket through the native bridge, and `src/relay.ts` answers bundled files from the app's copy of the client build and hands every other page path to the gateway with the owner credential, withholding `set-cookie`. `src/bundle.ts` unpacks that build from the `assets/web-bundle.tar.gz` asset that `scripts/pack-bundle.ts` writes.

The app renders the page from its own pinned copy of the client, as #259 requires: each release pins one client build. That page boots from its Host's index injections — `__DSH_BOOT__`, `__ModuleLoader__`, the transport, and the readiness gate — which only a Host renders, so the app asks the deployment for the rows instead of a page: `src/injections.ts` reads `{ injections }` from `GET api/shell/injections` with the owner credential, and `src/document.ts` writes the rows into the pinned `index.html` as the Host writes them into its own page: head rows after `<head>`, body rows after `<body>`, each group in table order, external `script-src` rows as script elements the page loads from the Host's `/plugins` route, and the `__DSH_BOOT_READY__` gate after the last row and before the client bundle ([contract](../../packages/bundle/web-app/README.md#boot-injections-for-a-shell-that-serves-the-page)). The plugin behind that endpoint sits beside the Gateway's `/api` route, so the app needs no route outside the prefix it already authenticates on. What remains is the loopback carrier that serves that page and relays its requests to the deployment.

<a id="credential-ownership"></a>

## Credential ownership

The gateway session for this phone is stored with `expo-secure-store`: the iOS Keychain, accessible after the first unlock and never migrated to another device, or the Android Keystore-backed store. The shell reads it once per launch and keeps it in process memory only. Phase 1 replaces the stored value with the gateway's device flow and adds Face ID or platform biometrics before the page opens; Phase 0 reads a session issued for the device.

Nothing in this application writes that value yet. A clean install therefore stops at the "no gateway credential" error before the adapter-missing state; the credential has to be provisioned out of band (`writeCredential` in `src/credential.ts`, called from a development build or a one-off script) until Phase 1's sign-in lands.

<a id="webview-authentication-decision"></a>

## WebView authentication decision

The issue left three options for the page, and the carrier relays all three carriers of the client, so the choice is about where the credential lives:

- **The shell relays; the page never holds a credential.** This is the chosen option. The page origin serves the bundled files and relays the Session API, the Remote stream socket, and the plugin and asset routes; the credential exists only in native code.
- **An HttpOnly gateway cookie in the WebView store is rejected.** The page's own script would then hold the session, and every request it makes with `credentials: 'include'` would carry it, which is the exposure the Desktop shell avoids.
- **Native Remote streams over a bridge are rejected.** The Remote stream is one WebSocket carrying every stream of a connection generation; reimplementing its framing, resume and cancellation in native code duplicates a transport the WebView already runs.

<a id="metro-and-the-pnpm-workspace"></a>

## Metro and the pnpm workspace

Metro resolves the app's React Native dependencies, and Expo's version check (`expo install --check`) reports the versions this Expo SDK expects. The Web client does not pass through Metro: it reaches the WebView as a Vite build of `apps/web`. Metro still has to resolve pnpm's layout for the app's own dependencies, which are linked from the workspace store; a custom resolver is needed only if a later phase imports workspace packages into React Native code.

<a id="develop"></a>

## Develop

1. Run `pnpm install` at the repository root and `pnpm run build:artifacts` so the client packages have their built bundles.
2. Set `EXPO_PUBLIC_GATEWAY_URL` to the gateway origin and `EXPO_PUBLIC_DEPLOYMENT_ID` to the deployment the app shows.
3. Run `pnpm --filter @deepseek-ai/dsh-mobile run bundle:web` to build the client and pack it as the app's `assets/web-bundle.tar.gz`.
4. Run `pnpm --filter @deepseek-ai/dsh-mobile run prebuild`, then `run ios` or `run android`.

`pnpm --filter @deepseek-ai/dsh-mobile run test` runs the app's unit tests, which cover the request mapping, the page URL, the transport script, the document, the relay, and the bundle archive without a simulator.

<a id="evidence"></a>

## Evidence

`.github/workflows/mobile-evidence.yml` builds the bundled client and the iOS application for the Simulator and records captures for a pull request branch on `workflow_dispatch`. It runs on the self-hosted Mac (`DSH_CI_MACOS=selfhosted`) in its own concurrency group, so it never overlaps Desktop packaging; `scripts/mobile-evidence.sh` keeps the derived data, the device it creates, and the captures under `$RUNNER_TEMP`, and names each capture for its commit. A development build needs no signing identity, because the Simulator accepts an ad-hoc signature.

<a id="known-limitations"></a>

## Known limitations

- One stored owner session and one deployment; the device flow, Face ID, devices and revocation, and the deployment picker belong to Phase 1.
- The page document, boot rows, transport script, relay and socket bridge exist as source and unit tests, but the loopback HTTP and WebSocket listeners that connect them to the WebView are not written yet; the app reports that gap at launch, and no Simulator or device capture exists.
- No Android evidence and no push notifications, Inbox, lock-screen actions, or share-sheet input; those belong to Phase 2 and Phase 3.
- The client renders in the WebView at the phone viewport; the client's own mobile layout fixes are part of Phase 1.
- Signed builds for TestFlight and Play internal testing are not part of this application's build.
