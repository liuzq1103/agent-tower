import type { WidgetSettings } from "./settings";
import type { DisplayOptions, SubscriptionCard } from "./types";

type Selection = Pick<DisplayOptions, "subscriptions" | "subscriptionHidden">;
type Card = Pick<SubscriptionCard, "id" | "provider">;

// Legacy bare provider keys apply to the entire family. A separate feed
// can produce both "codex" and "codex@extra", so mark exact bare card IDs.
const exactPrefix = "@card:";
export function widgetSelectionKey(card: Card) {
  return card.id === card.provider ? exactPrefix + card.id : card.id;
}

export function selectionCardId(key: string) {
  return key.startsWith(exactPrefix) ? key.slice(exactPrefix.length) : key;
}

export const isDashboardCardId = (id: string) => /^[^@]+@(?:native|magpie|external):[^:]+:\d+$/.test(id);

// Phone-only IDs could contain a plaintext account or an @extra suffix.
// Never infer account identity from a name. An unresolved exclusion hides
// its family until the user explicitly picks a sibling in the new list.
export function phoneLayout(settings: WidgetSettings, cards: Card[]): WidgetSettings {
  const unique = new Map<string, string | null>();
  for (const { provider, id } of cards) {
    if (!isDashboardCardId(id)) continue;
    unique.set(provider, unique.has(provider) ? null : id);
  }
  if (!unique.size) return settings;
  const hidden = settings.subscriptionHidden.map(key => {
    if (isDashboardCardId(key)) return key;
    return selectionCardId(key).split("@")[0];
  });
  const names = { ...settings.names };
  for (const [provider, id] of unique) {
    if (!id || !names[provider]) continue;
    names[id] ??= names[provider];
    delete names[provider];
  }
  return {
    ...settings, names,
    widgetCard: unique.get(settings.widgetCard) || settings.widgetCard,
    subscriptionHidden: [...new Set(hidden)],
    subscriptionOrder: settings.subscriptionOrder.map(id => unique.get(id) || id),
  };
}

export function resolveWidgetPin<T extends Card>(cards: T[], id: string): T | undefined {
  const exact = cards.find(card => card.id === id);
  if (exact || !id) return exact;
  const family = cards.filter(card => card.provider === id);
  return family.length === 1 ? family[0] : undefined;
}

// The editor and the phone must agree even for legacy per-provider filters.
// The editor guards against hiding the last selection. If it goes offline,
// do not substitute an unselected or hidden account in a phone/cloud payload.
export function visibleWidgetCards<T extends Card>(ordered: T[], selection: Selection) {
  const ids = new Set(selection.subscriptions);
  const hidden = new Set(selection.subscriptionHidden);
  const follow = !ids.size || ids.has("*");
  return ordered.filter(card => {
    const key = widgetSelectionKey(card);
    return !hidden.has(key) && !hidden.has(card.provider) &&
      (follow || ids.has(key) || ids.has(card.provider));
  });
}

export function setWidgetCardVisible(settings: WidgetSettings, ordered: Card[], card: Card, show: boolean) {
  const hidden = new Set(settings.subscriptionHidden);
  const selected = new Set(settings.subscriptions.length ? settings.subscriptions : ["*"]);
  const key = widgetSelectionKey(card);
  if (show) {
    hidden.delete(key);
    if (hidden.delete(card.provider)) {
      for (const sibling of ordered) {
        if (sibling.provider === card.provider && sibling.id !== card.id) hidden.add(widgetSelectionKey(sibling));
      }
    }
    if (!selected.has("*") && !selected.has(card.provider)) selected.add(key);
  } else {
    const visible = visibleWidgetCards(ordered, settings);
    if (visible.length <= 1 && visible.some(item => item.id === card.id)) return settings;
    hidden.add(key);
    // Keep a provider-wide selection so hiding one account does not hide its siblings.
    selected.delete(key);
  }
  const next = {
    ...settings,
    subscriptionHidden: [...hidden],
    subscriptions: [...selected],
    subscriptionOrder: settings.subscriptionOrder.length ? settings.subscriptionOrder : ordered.map(item => item.id),
  };
  if (!show && (card.id === settings.widgetCard ||
      (card.provider === settings.widgetCard && !visibleWidgetCards(ordered, next).some(item => item.provider === card.provider)))) {
    next.widgetCard = "";
  }
  return next;
}

export function reorderWidgetCards(settings: WidgetSettings, order: string[]) {
  // Keep saved positions for accounts temporarily missing during a provider outage.
  const visible = new Set(order);
  let i = 0;
  const saved = [...new Set(settings.subscriptionOrder)].map(id => visible.has(id) ? order[i++] : id);
  return { ...settings, subscriptionOrder: [...new Set([...saved, ...order.slice(i)])] };
}
