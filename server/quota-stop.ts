import { createHash } from "node:crypto";
import { parentOf, type DashboardAgent } from "../shared/agent-tree";
import type { TowerQuota } from "../shared/tower-usage";

type Snapshot = DashboardAgent & {
  lastUserMessageAt?: string | null;
  lastError?: string;
  background?: boolean;
  backgroundWork?: { runningCount?: number; count?: number } | null;
  waitingOn?: unknown;
  usageScopeKey?: string | null;
  persistence?: { sessionId?: string | null } | null;
};

export const DAY = 86_400_000;
const excluded = /insufficient[_ ]quota|context[_ ](?:length|window)|too many (?:input )?tokens|payment|billing|credits?|spending|balance|cancel(?:led|ed)|aborted|user interrupt|余额不足|上下文|已取消/i;
const exhausted = /(?:usage|rate|weekly|daily|session|5.hour)[_ ]limit[_ ](?:has been )?(?:exceeded|reached|hit|error)|(?:you['’]ve|you have|you) (?:hit|reached) (?:your |the )?(?:[\w-]+ )?limit|quota (?:has been )?(?:exhausted|reached|exceeded)|(?:额度|配额|用量)(?:已)?(?:耗尽|用完|达到上限)|超出(?:用量|配额|额度)/i;
const providerNotice = /^(?:⚠️?\s*)?(?:(?:API error|error|cloud code assist api error|antigravity|claude ai)(?:\s*\(?429\)?)?[:\s-]+)?(?:you(?:['’]ve| have) (?:hit|reached) your (?:[\w-]+ )?limit|(?:(?:individual |model |user )?quota|(?:usage|session|rate|weekly|daily)[ _]limit)[ _](?:has been )?(?:reached|exceeded|exhausted)|(?:用量|配额|额度)已(?:耗尽|用完|达到上限))/i;
const timeUnit = /(\d+(?:\.\d+)?)\s*(days?|d|天|hours?|hrs?|h|小时|minutes?|mins?|m|分钟|seconds?|secs?|s|秒)(?![a-z])/iy;
const durationPattern = timeUnit.source + "(?:(?:,?\\s*(?:and\\s+)?)" + timeUnit.source + "){0,3}";
const antigravityReset = new RegExp(
  /^(?:⚠️?\s*)?Individual quota reached\.(?:\s+Please upgrade your subscription to increase your limits\.)?\s+Resets in\s+/.source +
  durationPattern + "\\.?$", "i");
const absolutePattern = /(?:\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)|\d{10}(?:\d{3})?|\d{1,2}(?::\d\d(?:\s*[ap]m)?|\s*[ap]m)(?:\s*\([A-Za-z_+/-]+\))?)/;
const renewalVerb = "(?:resets?|try again|retry|available again|renews?)";
const renewalNotice = new RegExp(
  "^(?:[.。·,，:：\\s-]*(?:(?:please )?" + renewalVerb + "\\s+" +
  "(?:(?:in|after)\\s+" + durationPattern + "|(?:(?:at|after)\\s+)?" + absolutePattern.source + ")" +
  "|(?:\\d+\\s*(?:天|小时|分钟|秒)\\s*){1,4}后(?:重置|重试|恢复))|\\|\\d{10}(?:\\d{3})?)[.。!]?$", "i");

const absolutePrefix = renewalVerb + /(?:[_\s]+(?:time|at|after))?["':\s]+/.source;
const clockPattern = new RegExp(absolutePrefix + /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b(?:\s*\(([A-Za-z_+/-]+)\))?/.source, "i");
const isoPattern = new RegExp(absolutePrefix + /(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)\b)/.source, "i");
const epochPattern = new RegExp("(?:\\||" + absolutePrefix + ")" + /(\d{10}|\d{13})\b/.source, "i");
const relativePattern = new RegExp(renewalVerb + /\s+(?:in|after)\s+(.+)/.source, "i");

function resetClock(notice: string, stoppedAt: number) {
  const match = notice.match(clockPattern);
  if (!match || (!match[2] && !match[3])) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  if (minutes > 59 || (match[3] ? hours < 1 || hours > 12 : hours > 23)) return null;
  const target = (match[3] ? hours % 12 + (match[3].toLowerCase() === "pm" ? 12 : 0) : hours) * 60 + minutes;
  try {
    const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: match[4], hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const clock = (time: number) => {
      const [hour, minute] = formatter.format(time).split(":").map(Number);
      return hour * 60 + minute;
    };
    const difference = target - clock(stoppedAt);
    const projected = Math.floor(stoppedAt / 60000) * 60000 + (difference <= 0 ? difference + 1440 : difference) * 60000;
    return clock(projected) === target ? projected : null;
  } catch {
    return null;
  }
}

export function resetTime(notice: string, stoppedAt: number): number | null {
  const iso = notice.match(isoPattern);
  if (iso) return Date.parse(iso[1]) || null;
  const epoch = notice.match(epochPattern)?.[1];
  if (epoch) return Number(epoch) * (epoch.length === 10 ? 1000 : 1);
  const suffix = notice.match(relativePattern)?.[1]
    ?? notice.match(/(\d[\d天小时分钟秒\s]+)后(?:重置|重试|恢复)/)?.[1];
  if (suffix) {
    let duration = 0;
    let rest = suffix;
    while (rest) {
      timeUnit.lastIndex = 0;
      const match = timeUnit.exec(rest);
      if (!match) break;
      const unit = match[2].toLowerCase();
      duration += Number(match[1]) * (/^[d天]/.test(unit) ? DAY : /^[h小]/.test(unit) ? 3600000 : /^[m分]/.test(unit) ? 60000 : 1000);
      rest = rest.slice(match[0].length).replace(/^[,\s]*(?:and\s+)?/i, "");
    }
    if (duration > 0) return stoppedAt + duration;
  }
  return resetClock(notice, stoppedAt);
}

function isAntigravity(provider: string) {
  return provider === "better-paseo-antigravity" || provider === "antigravity";
}

function hasWaits(agent: Snapshot) {
  return Array.isArray(agent.waitingOn) ? agent.waitingOn.length > 0 : Boolean(agent.waitingOn);
}

function inactiveMain(agent: Snapshot) {
  return Boolean(agent.workspaceId && agent.lastUserMessageAt && !agent.archivedAt && !agent.subagent && !parentOf(agent)
    && !agent.background && !agent.activeTurn && !agent.pendingPermissions?.length && agent.attentionReason !== "permission"
    && !(agent.backgroundWork?.runningCount ?? agent.backgroundWork?.count));
}

export function inactiveSession(agent: Snapshot) {
  return (agent.status === "closed" || agent.status === "idle") &&
    !!agent.persistence?.sessionId && inactiveMain(agent) && !hasWaits(agent);
}

export function stoppedAgent(agent: Snapshot) {
  const checkNotice = agent.status === "idle" && isAntigravity(agent.provider) &&
    typeof agent.waitingOn === "number" && Number.isSafeInteger(agent.waitingOn) && agent.waitingOn > 0;
  return inactiveMain(agent) && (!hasWaits(agent) || checkNotice) && (agent.status === "error" || agent.status === "idle");
}

function sessionKey(agent: Snapshot, scope?: string | null) {
  return JSON.stringify([agent.id, agent.workspaceId, agent.provider, agent.model, scope,
    agent.thinkingOptionId, agent.currentModeId, agent.lastUserMessageAt, agent.status, agent.lastError]);
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function usageScopeHash(agent: Snapshot) {
  return agent.usageScopeKey ? digest(agent.usageScopeKey) : undefined;
}

export function quotaStop(agent: Snapshot, tail?: { type: string; message: string; timestamp: string }) {
  if (!stoppedAgent(agent)) return null;
  const failure = agent.status === "error" ? agent.lastError?.trim() : "";
  const message = failure || tail?.message.trim() || "";
  if (!message || message.length > 1800 || excluded.test(message) || !exhausted.test(message)) return null;
  const confirmedReset = tail?.type === "assistant_message" && isAntigravity(agent.provider) && antigravityReset.test(message);
  if (hasWaits(agent) && !confirmedReset) return null;
  if (!failure && tail?.type === "assistant_message" && !confirmedReset) {
    const prefix = providerNotice.exec(message);
    if (!prefix || message.length > 580) return null;
    const suffix = message.slice(prefix[0].length).trim();
    if (suffix && !/^[.。!]$/.test(suffix) && !renewalNotice.test(suffix)) return null;
  }
  const stoppedAt = Date.parse((failure ? agent.updatedAt : tail?.timestamp) ?? "");
  const lastUser = Date.parse(agent.lastUserMessageAt!);
  if (!Number.isFinite(stoppedAt) || !Number.isFinite(lastUser) || lastUser > stoppedAt) return null;
  // Paseo omits usageScopeKey from stored agents after idle runtime collection.
  // Pin known account/session identities separately from the durable stop token.
  const tokenFor = (scope?: string | null) => digest(JSON.stringify([sessionKey(agent, scope), message,
    failure ? null : stoppedAt]));
  const stableToken = tokenFor();
  const session = agent.persistence?.sessionId;
  return { agentId: agent.id, workspaceId: agent.workspaceId!, provider: agent.provider, model: agent.model ?? null,
    stableToken, token: agent.usageScopeKey ? tokenFor(agent.usageScopeKey) : stableToken,
    scopeHash: usageScopeHash(agent),
    sessionHash: session ? digest(session) : undefined,
    idleUpdatedAt: agent.status === "idle" ? agent.updatedAt ?? undefined : undefined,
    lastUserMessageAt: agent.lastUserMessageAt!, stoppedAt, resetAt: resetTime(message, stoppedAt) };
}

export function snapshotKey(agent: Snapshot) {
  return JSON.stringify([sessionKey(agent), agent.persistence?.sessionId]);
}

export function quotaWindows(provider: string, model: string | null, quotas: TowerQuota[]) {
  const matches = quotas.filter(quota => quota.provider === provider);
  if (matches.length !== 1 || matches[0].status !== "available") return [];
  const windows = matches[0].windows.filter(window => !window.unlimited);
  if (!isAntigravity(provider)) return windows.filter(window => !window.label.includes("·"));
  const family = model?.toLowerCase().match(/^(gemini|claude|gpt)\b/)?.[1];
  return windows.filter(window => {
    const [group, period] = window.label.split("·");
    return !period || Boolean(family && group.toLowerCase().split(/\W+/).includes(family));
  });
}
