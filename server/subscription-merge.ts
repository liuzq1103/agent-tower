import type { TowerQuota } from "../shared/tower-usage";

type Window = TowerQuota["windows"][number];
const sourceNative = "Paseo";
const sourceGateway = "Magpie";
const family = (quota: TowerQuota) => {
  const words = `${quota.provider} ${quota.label}`.toLowerCase();
  if (/\b(?:codex|chatgpt|openai)\b/.test(words)) return "codex";
  if (/\bminimax\b/.test(words)) return "minimax";
  if (/\b(?:zhipu|glm)\b|智谱/.test(words)) return "zhipu";
  if (/\b(?:anthropic|claude)\b/.test(words)) return "claude";
  return quota.provider === "paseo" ? quota.label.toLowerCase() : quota.provider.toLowerCase();
};
const time = (value: string | null) => Date.parse(value ?? "") || 0;

function period(window: Window, interval = "5h") {
  const parts = window.label.toLowerCase().split("·").map((part) => part.trim());
  const tail = parts.at(-1);
  const scope = parts.slice(0, -1).filter((part) => !["general", "default", "primary"].includes(part));
  return [...scope, tail === "interval" ? interval : tail === "weekly" ? "7d" : tail].join("·");
}

function sameReset(left: Window, right: Window) {
  const first = time(left.resetsAt);
  const second = time(right.resetsAt);
  return first > 0 && second > 0 && Math.abs(first - second) <= 60_000;
}

function windowMatch(left: Window, right: Window, miniMax: boolean) {
  const key = period(left);
  if (!key) return 0;
  const aligned = sameReset(left, right);
  if (key === period(right)) return aligned ? 3 : 1;
  return miniMax && aligned && period(left, "4h") === period(right, "4h") ? 2 : 0;
}

function matchStrength(native: TowerQuota, magpie: TowerQuota) {
  if (family(native) !== family(magpie)) return 0;
  const planA = native.plan?.trim().toLowerCase();
  const planB = magpie.plan?.trim().toLowerCase();
  if (planA && planB && planA !== planB) return 0;
  if (native.account && magpie.account) return native.account === magpie.account ? 2 : 0;
  if (native.status !== "available" || magpie.status !== "available") return 0;
  const miniMax = family(native) === "minimax";
  const anonymousMiniMax = !native.account && !magpie.account && miniMax;
  // Anonymous reports need corroborating window data. A shared vendor name alone is insufficient.
  return native.windows.some((left) => magpie.windows.some((right) =>
    windowMatch(left, right, miniMax) >= 2
      && left.remainingPct != null && right.remainingPct != null
      && (anonymousMiniMax || Math.abs(left.remainingPct - right.remainingPct) <= 1),
  )) ? 1 : 0;
}

function usable(card: TowerQuota, window: Window, now: number) {
  return card.status === "available" && (window.unlimited || window.remainingPct !== null)
    && (!window.resetsAt || time(window.resetsAt) > now);
}

function mergePair(native: TowerQuota, magpie: TowerQuota, now: number): TowerQuota {
  // A failed source can still carry old windows or balances. Keep the native
  // layout identity, but never recover those numbers via a healthy sibling.
  if (native.status !== "available" || magpie.status !== "available") {
    const healthy = native.status === "available" ? native : magpie.status === "available" ? magpie : null;
    const reading = healthy ?? (magpie.issue === "inactive" || magpie.issue === "signIn"
      || (magpie.status === "error" && native.status !== "error") ? magpie : native);
    const source = reading === native ? sourceNative : sourceGateway;
    const { issue: _issue, ...identity } = native;
    return {
      ...identity,
      plan: native.plan ?? magpie.plan,
      account: native.account ?? magpie.account,
      accountName: native.accountName ?? magpie.accountName,
      status: reading.status,
      ...(!healthy && reading.issue && { issue: reading.issue }),
      fetchedAt: reading.fetchedAt,
      windows: healthy ? healthy.windows.map(w => ({ ...w, source })) : [],
      balances: healthy?.balances ?? [],
      sources: [source],
    };
  }
  const windows = native.windows.map((window) => ({ ...window, source: sourceNative } as Window));
  const balances = [...native.balances];
  const newer = time(magpie.fetchedAt) > time(native.fetchedAt);
  const miniMax = family(native) === "minimax";
  const availableWindows = new Set(native.windows.keys());
  const availableBalances = new Set(native.balances.keys());
  let magpieUsed = false;
  let nativeBalances = balances.length;
  for (const balance of magpie.balances) {
    const index = native.balances.findIndex((entry, position) => availableBalances.has(position)
      && entry.unit.toLowerCase() === balance.unit.toLowerCase()
      && entry.label.toLowerCase() === balance.label.toLowerCase());
    if (index < 0) balances.push(balance);
    else {
      availableBalances.delete(index);
      const previous = balances[index]!;
      if (balance.remaining === null || (previous.remaining !== null && !newer)) continue;
      balances[index] = balance;
      nativeBalances--;
    }
    magpieUsed = true;
  }
  for (const candidate of magpie.windows) {
    const index = uniqueBest(availableWindows, (position) =>
      windowMatch(native.windows[position]!, candidate, miniMax)) ?? -1;
    availableWindows.delete(index);
    const previous = windows[index];
    const better = !previous || (usable(magpie, candidate, now) !== usable(native, previous, now)
      ? usable(magpie, candidate, now) : newer);
    if (!better) continue;
    const value = { ...candidate, source: sourceGateway } as Window;
    if (index === -1) windows.push(value);
    else windows[index] = value;
    magpieUsed = true;
  }
  return {
    ...native,
    plan: native.plan ?? magpie.plan,
    account: native.account ?? magpie.account,
    accountName: native.accountName ?? magpie.accountName,
    fetchedAt: magpieUsed && newer ? magpie.fetchedAt : native.fetchedAt,
    windows,
    balances,
    sources: nativeBalances > 0 || windows.some(({ source }) => source === sourceNative)
      ? magpieUsed ? [sourceNative, sourceGateway] : [sourceNative]
      : magpieUsed ? [sourceGateway] : [sourceNative],
  };
}

function uniqueBest<T>(items: Iterable<T>, score: (item: T) => number): T | undefined {
  let match: T | undefined;
  let strength = 0;
  for (const item of items) {
    const next = score(item);
    if (next > strength) {
      strength = next;
      match = item;
    } else if (next === strength) match = undefined;
  }
  return match;
}

export function mergeSubscriptionQuotas(native: TowerQuota[], magpie: TowerQuota[], now = Date.now()) {
  const used = new Set<TowerQuota>();
  const merged = native.map((quota) => {
    const match = uniqueBest(magpie, (candidate) => matchStrength(quota, candidate));
    if (!match || uniqueBest(native, (candidate) => matchStrength(candidate, match)) !== quota) return quota;
    used.add(match);
    return mergePair(quota, match, now);
  });
  return { native: merged, magpie: magpie.filter((quota) => !used.has(quota)) };
}
