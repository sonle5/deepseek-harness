---
kind: upgrade-guide
description: "The More conversation views menu lists only folded Views and appears only while a View is folded; its plugin actions and the conversation analytics region are removed."
---

# More conversation views lists only folded Views

English | [中文](guide.zh.md)

## Change

The **More conversation views** button after the Web and Desktop Conversation View tabs used to appear whenever `conversation.session.header.views.actions` had a registration, and its menu always ended with **Browse other plugins** and **Create your plugin**. The button now also requires at least one View outside the header, and the shipped [`dsh-client-ui-entry-customization`](../../../../packages/client/ui-entry-customization/README.md) registration lists only the folded Views. Plugin browsing stays on the Plugins page and in the left-sidebar and right-sidebar More menus.

Consequently:

- A Client plugin or runtime extension that registers rows into `conversation.session.header.views.actions` is shown only while a View is folded.
- [`dsh-client-product-analytics`](../../../../packages/client/product-analytics/README.md) narrows `EntryAnalyticsRegion` to `'sidebar' | 'rightbar'`; `more_menu_item_click` is no longer reported with `region=conversation`.
- The `entryCustomization` locale namespace no longer has the `createPrompt.conversation` key.

Session data and configuration keys are unchanged.

## Migration

1. Move an action that must always be reachable from `conversation.session.header.views.actions` to `conversation.session.header.utilities` or another slot that does not depend on folded Views.
2. Remove `'conversation'` from code that constructs or switches on `EntryAnalyticsRegion`, and stop reading `createPrompt.conversation`; keep accepting `conversation` only when reading historical analytics records.
3. Confirm the migration by running `pnpm run typecheck`, then opening a Session in Web at a width where Chat and Trajectory both fit: no **More conversation views** button appears.
