#!/usr/bin/env node
// Scans files for secrets and private data before they are committed. Cross-platform (Node only).
//   node scripts/scan-staged.mjs           scan the staged content (pre-commit)
//   node scripts/scan-staged.mjs --all     scan every tracked file in the working tree
//   node scripts/scan-staged.mjs --history scan every blob reachable from HEAD's history
// Exits 1 on any finding. Findings print file:line and the rule, never the matched value.
import { execFileSync } from "node:child_process";
import os from "node:os";
import { readFileSync } from "node:fs";

const mode = process.argv.includes("--history") ? "history" : process.argv.includes("--all") ? "all" : "staged";
const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const SKIP = [/^package-lock\.json$/, /^node_modules\//, /^images\//, /\.(png|jpe?g|gif|webp|ico|pdf|woff2?)$/i];
// This file defines the patterns, so it would always match itself.
const SELF = "scripts/scan-staged.mjs";

const userName = (() => {
  try { return os.userInfo().username; } catch { return ""; }
})();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const RULES = [
  { id: "email", re: /[A-Za-z0-9._%+-]+(?:\*+[A-Za-z0-9._%+-]*)?@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/, allow: /@(example\.(com|org)|users\.noreply\.github\.com|getpaseo|types|tanstack)\b|@[\d.]+$/ },
  { id: "openai-style-key", re: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { id: "github-token", re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { id: "bearer-token", re: /Bearer\s+[A-Za-z0-9._~+/-]{16,}=*/ },
  { id: "aws-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: "long-random", re: /(?<![A-Za-z0-9_/+.-])[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9_/+.-])/, allow: /^[0-9a-f]{40}$|^[A-Za-z]+$/ },
  { id: "home-path", re: /(?:[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`]+|\/home\/[^/\s"'`]+|\/Users\/[^/\s"'`]+)/i, allow: /Users[\\/]+(<user>|USER|you|me|name|runner|Public)\b|\/home\/(user|runner|node)\b/i },
  ...(userName && userName.length >= 3 ? [{ id: "username", re: new RegExp(`(?<![A-Za-z0-9])${esc(userName)}(?![A-Za-z0-9])`, "i") }] : []),
];
// Archive and fixture data must stay structural: no free-text title/prompt fields.
const DATA_FILE = /(^|\/)(fixtures?|archives?)\//i;
const DATA_RULE = { id: "free-text-field", re: /"(title|prompt|prompts|firstPrompt|message|text|content|summary|instructions)"\s*:\s*"(?!untitled")[^"]{1,}"/i };

function files() {
  if (mode === "staged") return git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).split("\0").filter(Boolean).map((f) => ({ f, read: () => git(["show", `:${f}`]) }));
  if (mode === "all") return git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean).map((f) => ({ f, read: () => readFileSync(f, "utf8") }));
  // Upstream history (before the `upstream-base` tag) is third-party and cannot be rewritten; scan our commits only.
  // Pass --from-root to include upstream history as well.
  const range = process.argv.includes("--from-root") ? ["--all"] : ["upstream-base..HEAD"];
  const seen = new Map();
  for (const commit of git(["rev-list", ...range]).split("\n").filter(Boolean)) {
    for (const line of git(["diff-tree", "-r", "--no-commit-id", "--root", "--diff-filter=AM", commit]).split("\n").filter(Boolean)) {
      const [meta, f] = line.split("\t");
      const sha = meta.split(" ")[3];
      if (sha && f && !seen.has(sha)) seen.set(sha, f);
    }
  }
  const out = [];
  for (const [sha, f] of seen) {
    let type = "";
    try { type = git(["cat-file", "-t", sha]).trim(); } catch { continue; }
    if (type === "blob") out.push({ f: `${f}@${sha.slice(0, 8)}`, path: f, read: () => git(["cat-file", "-p", sha]) });
  }
  return out;
}

const findings = [];
for (const entry of files()) {
  const path = entry.path ?? entry.f;
  if (path === SELF || SKIP.some((re) => re.test(path))) continue;
  let text;
  try { text = entry.read(); } catch { continue; }
  if (text.includes("\0")) continue;
  const rules = DATA_FILE.test(path) ? [...RULES, DATA_RULE] : RULES;
  text.split(/\r?\n/).forEach((line, i) => {
    if (/scan-allow/.test(line)) return;
    for (const rule of rules) {
      const g = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : rule.re.flags + "g");
      for (const m of line.matchAll(g)) {
        if (rule.allow && rule.allow.test(m[0])) continue;
        findings.push(`${entry.f}:${i + 1} [${rule.id}]`);
        break;
      }
    }
  });
}

if (findings.length) {
  console.error(`scan-staged (${mode}): ${findings.length} finding(s); commit blocked.`);
  for (const f of findings.slice(0, 200)) console.error("  " + f);
  process.exit(1);
}
console.log(`scan-staged (${mode}): clean.`);
