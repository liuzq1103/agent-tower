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

function period(window: Window) {
  const parts = window.label.toLowerCase().split("·").map((part) => part.trim());
  const tail = parts.at(-1);
  const scope = parts.slice(0, -1).filter((part) => !["general", "default", "primary"].includes(part));
  return [...scope, tail === "interval" ? "5h" : tail === "weekly" ? "7d" : tail].join("·");
}

function matchStrength(native: TowerQuota, magpie: TowerQuota) {
  if (family(native) !== family(magpie)) return 0;
  const planA = native.plan?.trim().toLowerCase();
  const planB = magpie.plan?.trim().toLowerCase();
  if (planA && planB && planA !== planB) return 0;
  if (native.account && magpie.account) return native.account === magpie.account ? 2 : 0;
  const anonymousMiniMax = !native.account && !magpie.account && family(native) === "minimax";
  // Anonymous reports need corroborating window data. A shared vendor name alone is insufficient.
  return native.windows.some((left) => magpie.windows.some((right) =>
    period(left) !== "" && period(left) === period(right)
      && time(left.resetsAt) > 0 && time(right.resetsAt) > 0
      && Math.abs(time(left.resetsAt) - time(right.resetsAt)) <= 60_000
      && left.remainingPct != null && right.remainingPct != null
      && (anonymousMiniMax || Math.abs(left.remainingPct - right.remainingPct) <= 1),
  )) ? 1 : 0;
}

function usable(card: TowerQuota, window: Window, now: number) {
  return card.status === "available" && (window.unlimited || window.remainingPct !== null)
    && (!window.resetsAt || time(window.resetsAt) > now);
}

function mergePair(native: TowerQuota, magpie: TowerQuota, now: number): TowerQuota {
  const windows = native.windows.map((window) => ({ ...window, source: sourceNative } as Window));
  const balances = [...native.balances];
  const newer = time(magpie.fetchedAt) > time(native.fetchedAt);
  let magpieUsed = false;
  let nativeBalances = balances.length;
  for (const balance of magpie.balances) {
    const index = native.balances.findIndex((entry) => entry.unit.toLowerCase() === balance.unit.toLowerCase()
      && entry.label.toLowerCase() === balance.label.toLowerCase());
    if (index < 0) balances.push(balance);
    else {
      const previous = balances[index]!;
      if (balance.remaining === null || magpie.status !== "available"
        || (previous.remaining !== null && native.status === "available" && !newer)) continue;
      balances[index] = balance;
      nativeBalances--;
    }
    magpieUsed = true;
  }
  for (const candidate of magpie.windows) {
    const key = period(candidate);
    const index = key ? windows.findIndex((window) => period(window) === key) : -1;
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
    status: native.status === "available" || magpie.status === "available" ? "available" : native.status,
    fetchedAt: magpieUsed && newer ? magpie.fetchedAt : native.fetchedAt,
    windows,
    balances,
    sources: nativeBalances > 0 || windows.some(({ source }) => source === sourceNative)
      ? magpieUsed ? [sourceNative, sourceGateway] : [sourceNative]
      : magpieUsed ? [sourceGateway] : [sourceNative],
  };
}

function uniqueBest<T>(items: readonly T[], score: (item: T) => number): T | undefined {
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
