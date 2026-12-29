import { describe, expect, it } from "vitest";
import { WidgetSettingsSchema } from "../../shared/widget/settings";
import { phoneLayout, resolveWidgetPin, reorderWidgetCards, setWidgetCardVisible, visibleWidgetCards, widgetSelectionKey } from "../../shared/widget/selection";

const a = { id: "codex@a", provider: "codex" };
const b = { id: "codex@b", provider: "codex" };
const c = { id: "claude", provider: "claude" };
const all = [a, b, c];
const initial = WidgetSettingsSchema.parse({ followDashboard: false });

describe("iPhone display selection", () => {
  it("hides only the chosen account for a legacy provider-wide selection", () => {
    const start = { ...initial, subscriptions: ["codex"], widgetCard: a.id };
    const next = setWidgetCardVisible(start, all, a, false);
    expect(visibleWidgetCards(all, next)).toEqual([b]);
    expect(next.widgetCard).toBe("");
    expect(setWidgetCardVisible(next, all, b, false)).toBe(next);
    expect(visibleWidgetCards(all, setWidgetCardVisible(next, all, a, true))).toEqual([a, b]);
  });

  it("can show one previously hidden provider account without revealing siblings", () => {
    const start = { ...initial, subscriptionHidden: ["codex"], dashboardWidgetCard: "linked" };
    const next = setWidgetCardVisible(start, all, b, true);
    expect(visibleWidgetCards(all, next)).toEqual([b, c]);
    expect(next.dashboardWidgetCard).toBe("linked");
    expect(start.subscriptionHidden).toEqual(["codex"]);
  });

  it("keeps offline accounts, manual choices, and pins when dragging cards", () => {
    const start = { ...initial, subscriptionOrder: [a.id, "offline", b.id], subscriptions: [a.id, "offline"], widgetCard: a.id };
    const next = reorderWidgetCards(start, [b.id, a.id, c.id]);
    expect(next.subscriptionOrder).toEqual([b.id, "offline", a.id, c.id]);
    expect(next.subscriptions).toEqual(start.subscriptions);
    expect(next.widgetCard).toBe(a.id);
  });

  it("does not show a hidden or unselected account when all selected subscriptions are offline", () => {
    const manual = { ...initial, subscriptions: [a.id], widgetCard: a.id };
    expect(visibleWidgetCards([b, c], manual)).toEqual([]);
    expect(visibleWidgetCards(all, manual)).toEqual([a]);
    const automatic = { ...initial, subscriptionHidden: [b.id, c.id] };
    expect(visibleWidgetCards([b, c], automatic)).toEqual([]);
    expect(visibleWidgetCards(all, automatic)).toEqual([a]);
    const alsoB = setWidgetCardVisible(manual, [b, c], b, true);
    expect(visibleWidgetCards(all, alsoB)).toEqual([a, b]);
    expect(alsoB.widgetCard).toBe(a.id);
  });

  it("distinguishes a main card with a provider-only ID from both sources for the same service", () => {
    const main = { provider: "codex", id: "codex" };
    const external = { provider: "codex", id: "codex@extra" };
    const cards = [main, external];
    const hidden = setWidgetCardVisible(initial, cards, main, false);
    expect(visibleWidgetCards(cards, hidden)).toEqual([external]);
    expect(visibleWidgetCards(cards, setWidgetCardVisible(hidden, cards, main, true))).toEqual(cards);
    const manual = { ...initial, subscriptions: [widgetSelectionKey(main)] };
    expect(visibleWidgetCards(cards, manual)).toEqual([main]);
    const legacy = { ...initial, subscriptionHidden: ["codex"] };
    expect(visibleWidgetCards(cards, legacy)).toEqual([]);
    expect(visibleWidgetCards(cards, setWidgetCardVisible(legacy, cards, external, true))).toEqual([external]);
    expect(visibleWidgetCards(cards, setWidgetCardVisible(legacy, cards, main, true))).toEqual([main]);
  });

  it("does not drop the last visible choice on rapid changes", () => {
    const next = setWidgetCardVisible(setWidgetCardVisible(initial, all, a, false), all, b, false);
    expect(setWidgetCardVisible(next, all, c, false)).toBe(next);
    expect(visibleWidgetCards(all, next)).toEqual([c]);
    expect(visibleWidgetCards([], initial)).toEqual([]);
  });

  it("does not expose legacy exclusions or map a pin to an arbitrary sibling", () => {
    const first = { id: "codex@native:one:0", provider: "codex" };
    const second = { id: "codex@magpie:two:0", provider: "codex" };
    const third = { id: "claude@external:three:0", provider: "claude" };
    const cards = [first, second, third];
    for (const legacy of ["@card:codex", "codex@alice", "codex@extra"]) {
      const saved = { ...initial, subscriptionHidden: [legacy], names: { claude: "Writing", codex: "Private" } };
      const next = phoneLayout(saved, cards);
      expect(visibleWidgetCards(cards, next)).toEqual([third]);
      expect(next.names[third.id]).toBe("Writing");
      expect(next.names[first.id]).toBeUndefined();
      expect(visibleWidgetCards(cards, setWidgetCardVisible(next, cards, second, true))).toEqual([second, third]);
      expect(saved.subscriptionHidden).toEqual([legacy]);
    }
    expect(resolveWidgetPin(cards, "codex")).toBeUndefined();
    expect(resolveWidgetPin(cards, "codex@alice")).toBeUndefined();
    expect(resolveWidgetPin(cards, second.id)).toEqual(second);
    expect(resolveWidgetPin(cards, "claude")).toEqual(third);
    const exact = phoneLayout({ ...initial, subscriptionHidden: [first.id] }, cards);
    expect(visibleWidgetCards(cards, exact)).toEqual([second, third]);
    expect(visibleWidgetCards(cards, phoneLayout({ ...initial, subscriptions: ["codex@old"] }, cards))).toEqual([]);
  });
});
