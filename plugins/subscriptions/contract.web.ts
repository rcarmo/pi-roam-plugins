// Session pane identity and browser-page state for `rcarmo.subscriptions`.

import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { plugin } from "@earendil-works/pi-roam/v1/web";

const subscriptionsWeb = plugin("rcarmo.subscriptions");

/** The session-area Subscriptions split/tab pane (`~side/rcarmo.subscriptions.pane`). */
export const SubscriptionsPane = subscriptionsWeb.sidePart<undefined>("pane");

/** A manual choice, keyed by provider account and shared by the dock and session pane. */
export const SubscriptionAccountOpenSlot = subscriptionsWeb.pageSlot<boolean | undefined>("account-open", {
	initial: undefined,
});

/** The sidebar's initial featured account. `null` means it first showed an unmetered provider. */
export const SubscriptionRailDefaultSlot = subscriptionsWeb.pageSlot<ProviderId | null | undefined>("rail-default", {
	initial: undefined,
});
