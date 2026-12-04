#!/usr/bin/env node
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/lib/atomic.ts
import { writeFileSync, readFileSync, renameSync, realpathSync, existsSync, statSync, chmodSync, unlinkSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
function readJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}
function writeFileAtomic(filePath, data) {
  const dir = realpathSync(path.dirname(filePath));
  const target = path.join(dir, path.basename(filePath));
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
  const mode = existsSync(target) ? statSync(target).mode & 511 : void 0;
  writeFileSync(tmp, data, "utf8");
  if (mode !== void 0) chmodSync(tmp, mode);
  let lastErr;
  for (let i = 0; i < 5; i++) {
    try {
      renameSync(tmp, target);
      return;
    } catch (e) {
      lastErr = e;
      if (!["EPERM", "EBUSY", "ENOENT"].includes(e?.code)) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    unlinkSync(tmp);
  } catch {
  }
  throw lastErr;
}
var init_atomic = __esm({
  "src/lib/atomic.ts"() {
    "use strict";
  }
});

// src/lib/paths.ts
import os from "node:os";
import path2 from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chmodSync as chmodSync2, mkdirSync, existsSync as existsSync2, readFileSync as readFileSync2, realpathSync as realpathSync2, renameSync as renameSync2, statSync as statSync2 } from "node:fs";
function ensure(p) {
  if (!existsSync2(p)) mkdirSync(p, { recursive: true, mode: STATE_DIR_MODE });
  return p;
}
function ownerOnlyDir(p) {
  if (process.platform === "win32" || narrowed.has(p)) return p;
  narrowed.add(p);
  try {
    if ((statSync2(p).mode & 63) !== 0) chmodSync2(p, STATE_DIR_MODE);
  } catch {
  }
  return p;
}
var STATE_DIR_MODE, narrowed, safe, canonical, defaultDeviceId, paths;
var init_paths = __esm({
  "src/lib/paths.ts"() {
    "use strict";
    init_atomic();
    STATE_DIR_MODE = 448;
    narrowed = /* @__PURE__ */ new Set();
    safe = (s) => s.replace(/[^A-Za-z0-9_-]/g, "_");
    canonical = (p) => {
      const r = path2.resolve(p);
      try {
        return realpathSync2.native(r);
      } catch {
        return r;
      }
    };
    defaultDeviceId = (host = os.hostname()) => host.split(".")[0].toLowerCase().replace(/[^a-z0-9]+/g, "-");
    paths = {
      /** `~/.optimus` (or `OPTIMUS_HOME`). The plugin was called project-memory until 2026-10-20: an existing `~/.project-memory` with no `~/.optimus` beside it is renamed once. */
      stateDir() {
        if (!process.env.OPTIMUS_HOME) {
          const home = os.homedir(), old = path2.join(home, ".project-memory"), now = path2.join(home, ".optimus");
          if (existsSync2(old) && !existsSync2(now)) {
            try {
              renameSync2(old, now);
            } catch {
            }
          }
        }
        return ownerOnlyDir(ensure(path2.normalize(process.env.OPTIMUS_HOME ?? path2.join(os.homedir(), ".optimus"))));
      },
      blobsDir() {
        return ensure(path2.join(this.stateDir(), "blobs"));
      },
      sessionDir(sessionId, agentId = "main") {
        return ensure(path2.join(this.stateDir(), "sessions", safe(sessionId), safe(agentId)));
      },
      logsDir() {
        return ensure(path2.join(this.stateDir(), "logs"));
      },
      configPath() {
        return path2.join(this.stateDir(), "config.json");
      },
      config() {
        try {
          const c = JSON.parse(readFileSync2(this.configPath(), "utf8"));
          return c && typeof c === "object" && !Array.isArray(c) ? c : {};
        } catch {
          return {};
        }
      },
      /** `offload` and `log` are merged key by key: a shallow spread replaced the whole object, so saving `{ offload: { headLines } }` erased a `thresholdChars` the user had set. */
      saveConfig(patch) {
        const cur = this.config(), next = { ...cur, ...patch };
        if (patch.offload) next.offload = { ...cur.offload, ...patch.offload };
        if (patch.log) next.log = { ...cur.log, ...patch.log };
        writeFileAtomic(this.configPath(), JSON.stringify(next, null, 2) + "\n");
      },
      // the retrying rename: a reader holding config.json open on Windows makes a bare renameSync throw EPERM
      bankDir() {
        return path2.normalize(process.env.OPTIMUS_BANK ?? this.config().bankDir ?? path2.join(os.homedir(), "knowledge-bank"));
      },
      projectKey(cwd) {
        const start = canonical(cwd);
        let dir = start;
        for (let i = 0; i < 8; i++) {
          const f = path2.join(dir, ".kb.json");
          if (existsSync2(f)) {
            try {
              const id = JSON.parse(readFileSync2(f, "utf8")).project_id;
              if (typeof id === "string" && id) return id;
            } catch {
            }
          }
          const up = path2.dirname(dir);
          if (up === dir) break;
          dir = up;
        }
        return createHash("sha256").update(start).digest("hex").slice(0, 16);
      },
      projectDir(key) {
        return ensure(path2.join(this.stateDir(), "projects", safe(key)));
      },
      /** v1.8: the event-log index (DESIGN §3.12): machine-local, never synced, separate from kb.sqlite so `kb rebuild` never touches it. */
      logDb() {
        return path2.join(this.stateDir(), "log.sqlite");
      },
      /** v1.8: the session's own notes file (DESIGN §3.13). The model writes it with its ordinary file tools; SessionStart(compact) returns it
       *  verbatim. Under projects/, not sessions/, so SessionEnd does not delete it. */
      notesFile(projectKey, sessionId) {
        return path2.join(ensure(path2.join(this.projectDir(projectKey), "notes")), `${safe(sessionId)}.md`);
      },
      /** v1.8: measured statements a frontier-tier Stop did not force a turn for; the next UserPromptSubmit in the project shows them once. */
      pendingAskFile(projectKey) {
        return path2.join(this.projectDir(projectKey), "pending-ask.json");
      },
      /** A path as text a session can paste into a shell or a tool call on any OS: forward slashes. */
      display(p) {
        return path2.normalize(p).split(path2.sep).join("/");
      },
      /** v1.5: the runnable kb command for text a session will execute. There is no `kb` on PATH unless the user aliased it (README), so
       *  briefs say `node <plugin>/dist/kb.js`: next to this bundle in dist/, or the plugin's dist/ when running from src/ under tsx. */
      kbCli() {
        const here = path2.dirname(fileURLToPath(import.meta.url));
        for (const c of [path2.join(here, "kb.js"), path2.join(here, "..", "..", "dist", "kb.js")]) if (existsSync2(c)) return `node "${path2.normalize(c).split(path2.sep).join("/")}"`;
        return "kb";
      }
    };
  }
});

// src/lib/log.ts
import { appendFileSync } from "node:fs";
import path3 from "node:path";
function log(level, msg, data) {
  try {
    appendFileSync(path3.join(paths.logsDir(), "hooks.log"), JSON.stringify({ t: (/* @__PURE__ */ new Date()).toISOString(), level, msg, data }) + "\n", "utf8");
  } catch {
  }
}
var init_log = __esm({
  "src/lib/log.ts"() {
    "use strict";
    init_paths();
  }
});

// src/lib/budget.ts
function charSafePrefix(s, n) {
  if (s.length <= n) return s;
  let end = Math.max(0, n);
  const c = s.charCodeAt(end - 1);
  if (c >= 55296 && c <= 56319) end--;
  return s.slice(0, end);
}
function render(preamble, sections, dropped) {
  const parts = [preamble.trim()];
  for (const s of sections) {
    if (!s.items.length) continue;
    parts.push(`## ${s.title}`);
    for (const it of s.items) parts.push(`- ${it}`);
  }
  if (dropped) parts.push(`[${dropped} items omitted]`);
  return parts.join("\n");
}
function fitBrief(preamble, sections, limitChars = 9e3) {
  const work = sections.map((s) => ({ ...s, items: [...s.items] })).sort((a, b) => b.priority - a.priority);
  let dropped = 0, truncated = false, text = render(preamble, work, 0);
  while (text.length > limitChars) {
    const nonEmpty = work.filter((s) => s.items.length);
    const only = nonEmpty[0];
    if (nonEmpty.length === 1 && only && only.items.length === 1) {
      const item = only.items[0] ?? "";
      const over = text.length - limitChars + 20;
      only.items[0] = charSafePrefix(item, Math.max(0, item.length - over)) + " [brief truncated]";
      truncated = true;
      text = render(preamble, work, dropped);
      break;
    }
    const victim = [...work].reverse().find((s) => s.items.length);
    if (!victim) break;
    victim.items.pop();
    dropped++;
    text = render(preamble, work, dropped);
  }
  if (text.length > limitChars) {
    text = charSafePrefix(text, limitChars - 20) + "\n[brief truncated]";
    truncated = true;
  }
  return { text, dropped, truncated };
}
var init_budget = __esm({
  "src/lib/budget.ts"() {
    "use strict";
  }
});

// src/lib/session-state.ts
import { readFileSync as readFileSync3, rmSync } from "node:fs";
import path4 from "node:path";
function loadState(sessionId, agentId = "main") {
  try {
    return { ...empty(), ...JSON.parse(readFileSync3(path4.join(paths.sessionDir(sessionId, agentId), "state.json"), "utf8")) };
  } catch {
    return empty();
  }
}
function saveState(sessionId, s, agentId = "main") {
  writeFileAtomic(path4.join(paths.sessionDir(sessionId, agentId), "state.json"), JSON.stringify(s, null, 2) + "\n");
}
function deleteSession(sessionId) {
  rmSync(path4.dirname(paths.sessionDir(sessionId)), { recursive: true, force: true });
}
var empty;
var init_session_state = __esm({
  "src/lib/session-state.ts"() {
    "use strict";
    init_paths();
    init_atomic();
    empty = () => ({ seenBlobs: [], lastSnapshotOffset: 0, snapshots: [], briefed: [], startedAt: (/* @__PURE__ */ new Date()).toISOString() });
  }
});

// src/lib/transcript.ts
import { openSync, readSync, fstatSync, closeSync } from "node:fs";
function readTranscript(path21, fromOffset = 0) {
  const fd = openSync(path21, "r");
  try {
    const size = fstatSync(fd).size;
    if (fromOffset >= size) return { entries: [], toOffset: size };
    const buf = Buffer.alloc(size - fromOffset);
    readSync(fd, buf, 0, buf.length, fromOffset);
    const lastNl = buf.lastIndexOf(10);
    const complete = lastNl >= 0 ? buf.subarray(0, lastNl + 1) : buf.subarray(0, 0);
    const entries = [];
    for (const line of complete.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
      }
    }
    return { entries, toOffset: fromOffset + complete.length };
  } finally {
    closeSync(fd);
  }
}
function blocks(e) {
  const c = e.message?.content;
  return Array.isArray(c) ? c : typeof c === "string" ? [{ type: "text", text: c }] : [];
}
function textOf(e) {
  return blocks(e).filter((b) => b?.type === "text").map((b) => String(b.text)).join("\n").replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}
var init_transcript = __esm({
  "src/lib/transcript.ts"() {
    "use strict";
  }
});

// src/lib/redaction.ts
function secretName(name) {
  let end = -1, kw = "";
  for (const m of name.matchAll(KEYWORD_RE)) {
    end = (m.index ?? 0) + m[0].length;
    kw = m[0];
  }
  if (end < 0) return true;
  const tail = name.slice(end), words = tail.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [], last = kw[kw.length - 1];
  if (tail && words.length && (isLower(tail[0]) && isLower(last) || isUpper(tail[0]) && isUpper(last))) {
    const first = (words[0] ?? "").toLowerCase();
    if (first === "s") {
      if (/^token$/i.test(kw)) return false;
      words.shift();
    } else if (!ATTACHED_OK.test(first)) return false;
  }
  return !words.some((w) => NOT_THE_SECRET.has(w.toLowerCase()));
}
function okBare(v, m) {
  if (plainValue(v) || !secretName(nameOf(m))) return false;
  if (DOTTED.test(v) && !/\d/.test(v)) return false;
  if (v[0] === "=" || /^%\w+%$/.test(v)) return false;
  const head = m.slice(0, m.length - v.length), envForm = /^\S+=$/.test(head);
  if (!envForm && /^[A-Za-z_]+$/.test(v)) return false;
  if (/\S=[ \t]+$/.test(head)) return false;
  return true;
}
function okEnv(v, m) {
  if (/^\[REDACTED:[a-z]+\]./.test(v)) return true;
  const t = v.replace(/[,;)\]}]+$/, "");
  if (t.length < 8 || plainValue(t) || !secretName(nameOf(m))) return false;
  if (/^[$<%=>]|^\{\{/.test(t)) return false;
  if (/^[A-Za-z_$][A-Za-z_$.]*[([]/.test(t)) return false;
  if (DOTTED.test(t) && !/\d/.test(t)) return false;
  return true;
}
function findRanges(text, base, out2) {
  for (const { kind, re, group, ok } of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      const secret = group ? m[group] : m[0];
      if (ok && !ok(secret, m[0])) continue;
      const end = m.index + m[0].length;
      out2.push({ start: base + end - secret.length, end: base + end, kind });
    }
  }
}
function redactWindowed(text) {
  const ranges = [];
  for (let pos = 0; pos < text.length; pos += WINDOW - OVERLAP) {
    findRanges(text.slice(pos, pos + WINDOW), pos, ranges);
    if (pos + WINDOW >= text.length) break;
  }
  if (!ranges.length) return { text, count: 0 };
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const parts = [];
  let at = 0, count = 0, cur = null;
  const flush = () => {
    if (!cur) return;
    parts.push(text.slice(at, cur.start), `[REDACTED:${cur.kind}]`);
    at = cur.end;
    count++;
  };
  for (const r of ranges) {
    if (cur && r.start <= cur.end) {
      if (r.end > cur.end) cur.end = r.end;
    } else {
      flush();
      cur = { ...r };
    }
  }
  flush();
  parts.push(text.slice(at));
  return { text: parts.join(""), count };
}
function redactSensitive(text, opts = {}) {
  if (text.length > MAX_CHARS) return opts.oversize === "scan" ? redactWindowed(text) : { text: `[REDACTED:oversize ${text.length} chars]`, count: 1 };
  let count = 0;
  for (const { kind, re, group, ok } of PATTERNS) {
    text = text.replace(re, (m, ...g) => {
      const tag = `[REDACTED:${kind}]`;
      if (!group) {
        count++;
        return tag;
      }
      const secret = g[group - 1];
      if (ok && !ok(secret, m)) return m;
      count++;
      return m.slice(0, m.length - secret.length) + tag;
    });
  }
  return { text, count };
}
var Q, KEYWORD, NAME, NAMED_QUOTED, NAMED_ENV, NAMED_BARE, NAMED_YAML, STOP, WORDY, NAMES_A_SECRET, ENV_NAME, PATH_OR_URL, plainValue, KEYWORD_RE, ATTACHED_OK, NOT_THE_SECRET, isLower, isUpper, nameOf, okQuoted, DOTTED, okYaml, PATTERNS, MAX_CHARS, WINDOW, OVERLAP, redactJson;
var init_redaction = __esm({
  "src/lib/redaction.ts"() {
    "use strict";
    Q = String.raw`\\{0,31}["']`;
    KEYWORD = String.raw`SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY`;
    NAME = String.raw`(?<![A-Za-z0-9_-])(${Q})?[A-Za-z0-9_-]*(?:${KEYWORD})[A-Za-z0-9_-]*\1`;
    NAMED_QUOTED = new RegExp(String.raw`${NAME}\s*\]?\s*[:=]\s*${Q}([^\s"'\\]{8,})(?=${Q})`, "gi");
    NAMED_ENV = new RegExp(String.raw`${NAME}=([^\s"'\x60]{7,}[^\s"'\x60\\])(?=\\*(?:$|[\s"'\x60]))`, "gi");
    NAMED_BARE = new RegExp(String.raw`${NAME}[ \t]*[:=][ \t]*([A-Za-z0-9\/+_.~!@#%^*=-]{8,})(?=$|[\s"',;&)}\]<>|\\])`, "gi");
    NAMED_YAML = new RegExp(String.raw`^[ \t]*(?:-[ \t]+)?${NAME}:[ \t]+([A-Za-z]{8,})(?=[ \t]*\r?$)`, "gim");
    STOP = /^(?:undefined|null|none|true|false|string|number|boolean|required|optional|redacted|changeme|placeholder|example|password|passwd|secret|token|bearer|unknown|default|disabled|enabled)$/i;
    WORDY = /^[A-Za-z]+(?:[_-][A-Za-z]+)*$/;
    NAMES_A_SECRET = /secret|token|passw|key|credential|auth/i;
    ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
    PATH_OR_URL = /^(?:[a-z][a-z0-9+.-]*:\/\/|\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|(?:\/[\w.@-]{1,24}){2,}\/?$)/;
    plainValue = (v) => /^\[REDACTED/.test(v) || STOP.test(v) || /^[^A-Za-z]+$/.test(v) || WORDY.test(v) && NAMES_A_SECRET.test(v) || ENV_NAME.test(v) || PATH_OR_URL.test(v);
    KEYWORD_RE = new RegExp(KEYWORD, "gi");
    ATTACHED_OK = /^(?:keys?|ids?|values?|hash|str|string|b64|base64|phrase)$/;
    NOT_THE_SECRET = /* @__PURE__ */ new Set([
      "file",
      "files",
      "filename",
      "path",
      "paths",
      "dir",
      "url",
      "uri",
      "env",
      "name",
      "names",
      "header",
      "headers",
      "type",
      "types",
      "count",
      "counts",
      "limit",
      "limits",
      "len",
      "length",
      "size",
      "ttl",
      "expiry",
      "expires",
      "expire",
      "expiration",
      "endpoint",
      "field",
      "fields",
      "param",
      "params",
      "prefix",
      "suffix",
      "label",
      "budget",
      "usage",
      "used",
      "class",
      "policy",
      "strength",
      "regex",
      "pattern",
      "format",
      "mode",
      "enabled",
      "required",
      "source",
      "provider",
      "kind",
      "scheme",
      "algorithm",
      "alg",
      "rotation",
      "age",
      "version",
      "placeholder",
      "hint",
      "error",
      "validator",
      "rule",
      "rules",
      "input",
      "min",
      "max"
    ]);
    isLower = (c) => c >= "a" && c <= "z";
    isUpper = (c) => c >= "A" && c <= "Z";
    nameOf = (m) => /^[ \t]*(?:-[ \t]+)?\\*["']?([A-Za-z0-9_-]+)/.exec(m)?.[1] ?? "";
    okQuoted = (v, m) => !plainValue(v) && secretName(nameOf(m));
    DOTTED = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;
    okYaml = (v, m) => {
      const n = nameOf(m);
      return !plainValue(v) && secretName(n) && /^(?:[A-Z0-9]+(?:_[A-Z0-9]+)*|[a-z0-9]+(?:_[a-z0-9]+)*)$/.test(n);
    };
    PATTERNS = [
      { kind: "aws", re: /\bAKIA[0-9A-Z]{16}\b/g },
      { kind: "github", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
      { kind: "anthropic", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
      { kind: "openai", re: /\bsk-[A-Za-z0-9]{32,}\b/g },
      { kind: "slack", re: /\bxox[abpr]-[A-Za-z0-9-]{10,}/g },
      { kind: "stripe", re: /\bsk_(live|test)_[A-Za-z0-9]{16,}\b/g },
      { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
      { kind: "pem", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
      { kind: "bearer", re: /\bBearer\s+([A-Za-z0-9._~+\/=\-]{16,})/g, group: 1 },
      { kind: "generic", re: /\b(api[_-]?key|secret|token|passphrase|password)\s*[:=]\s*["']?([A-Za-z0-9\/+_\-]{16,})/gi, group: 2 },
      { kind: "named", re: NAMED_QUOTED, group: 2, ok: okQuoted },
      { kind: "named", re: NAMED_ENV, group: 2, ok: okEnv },
      { kind: "named", re: NAMED_BARE, group: 2, ok: okBare },
      { kind: "named", re: NAMED_YAML, group: 2, ok: okYaml },
      // URL userinfo: `scheme://user:pass@host` → the password. No minimum of 8 here: the measured leak was `postgres://u:pass@`, and nothing
      // else sits between `user:` and `@host`. A port never matches (`host:5432/db` has no `@` before the slash). Variables and placeholders
      // (`${DB_PASS}`, `$PASS`, `<password>`, `%s`, `***`) are left as written.
      // Review 2026-12-03: the user part may be empty (`redis://:password@host`, the Redis and Celery form). The scheme is at most 31
      // characters: unbounded, it was rescanned from every word boundary of a long run of letters, dots and hyphens (7 s on a 200K `a-b-`
      // run, 8 ms bounded). A "password" that is a port followed by `,` or `;` is two things on one line
      // (`http://localhost:8080,admin@example.com`), not userinfo.
      { kind: "url", re: /\b[a-z][a-z0-9+.\-]{0,30}:\/\/[^\s:\/@"'<>]*:([^\s@\/"'<>]+)(?=@[^\s@\/]*[A-Za-z0-9])/gi, group: 1, ok: (v) => !/^(?:[$<{%*]|\[REDACTED)/.test(v) && !/^\*+$/.test(v) && !/^\d{1,5}[,;]/.test(v) }
    ];
    MAX_CHARS = 1e6;
    WINDOW = 1e6;
    OVERLAP = 65536;
    redactJson = (_k, v) => typeof v === "string" ? redactSensitive(v).text : v;
  }
});

// src/compaction/task-state.ts
import path5 from "node:path";
import { existsSync as existsSync3 } from "node:fs";
function promptText(e) {
  if (e.type !== "user" || e.isMeta || e.isCompactSummary || e.origin?.kind === "task-notification") return "";
  const t = textOf(e);
  if (/^<(task-notification|local-command-)/.test(t)) return "";
  if (t.startsWith("<command-name>")) return /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1].trim() ?? "";
  return t;
}
function extractTaskState(entries, pointers) {
  const users = entries.map(promptText).filter(Boolean);
  const assistants = entries.filter((e) => e.type === "assistant");
  const constraints = [], decisions = [], files = /* @__PURE__ */ new Map(), commands = [], tests = [], errors = [], values = [];
  let openItems = [];
  for (const u of users) for (const line of u.split("\n")) if (/\b(must|never|always|only|don't|do not)\b/i.test(line)) constraints.push(cap(line.trim(), 200));
  for (const a of assistants) for (const line of textOf(a).split("\n")) if (/^(Decision|Decided|We will|Chosen|Verdict)\b/i.test(line.trim())) decisions.push(cap(line.trim(), 240));
  const results = /* @__PURE__ */ new Map();
  for (const e of entries) for (const b of blocks(e)) if (b?.type === "tool_result") results.set(String(b.tool_use_id), typeof b.content === "string" ? b.content : JSON.stringify(b.content));
  for (const e of entries) for (const b of blocks(e)) {
    if (b?.type !== "tool_use") continue;
    const at = String(e.timestamp ?? "");
    const inp = b.input ?? {};
    if (["Write", "Edit", "NotebookEdit", "MultiEdit"].includes(b.name) && inp.file_path) {
      const p = String(inp.file_path);
      files.delete(p);
      files.set(p, { action: b.name, at });
    }
    if (b.name === "Bash" && inp.command) {
      const cmd = cap(String(inp.command), 120);
      commands.push({ cmd, at });
      if (TEST_RE.test(cmd)) {
        const out2 = results.get(String(b.id)) ?? "";
        const last = out2.trim().split("\n").filter(Boolean).pop() ?? "";
        tests.push({ cmd, lastLine: cap(last, 160) });
      }
    }
    if ((b.name === "TodoWrite" || b.name === "TaskCreate") && Array.isArray(inp.todos)) openItems = inp.todos.filter((t) => t.status !== "completed").map((t) => cap(String(t.content ?? t.subject ?? ""), 160));
  }
  const recent = assistants.map(textOf).filter(Boolean).slice(-40).join("\n");
  for (const line of recent.split("\n")) if (/(Error|error:|Traceback|panic|FAIL)/.test(line)) errors.push(cap(line.trim(), 200));
  const reports = [];
  for (const e of entries) for (const b of blocks(e)) if (b?.type === "tool_use" && REPORT_TOOLS.has(b.name)) {
    const r = results.get(String(b.id));
    if (r) reports.push(r.slice(0, 2e4));
  }
  const lines = [...recent.split("\n"), ...reports.slice(-10).join("\n").split("\n")];
  let header = "";
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim(), row = t.startsWith("|");
    if (!row) header = "";
    else if (/^\|?[\s:|-]+\|?$/.test(lines[i + 1]?.trim() ?? "")) {
      header = cells(t);
      continue;
    }
    const v = valueLine(lines[i]);
    if (v) values.push(row && header ? cap(`${header} \u2192 ${v}`, 160) : v);
  }
  const lastAt = new Map(commands.map((c) => [c.cmd, c.at]));
  return {
    goalFirst: cap(users[0] ?? "", 600),
    goalLatest: cap(users.at(-1) ?? "", 600),
    constraints: uniq(constraints).slice(0, 12),
    decisions: uniq(decisions).slice(0, 12),
    files: [...files.entries()].map(([path21, v]) => ({ path: path21, ...v })).slice(-40),
    commands: uniq(commands.map((c) => c.cmd)).slice(-20).map((cmd) => ({ cmd, at: lastAt.get(cmd) })),
    tests: tests.slice(-10),
    openItems: openItems.slice(0, 20),
    errors: uniq(errors).slice(-10),
    exactValues: uniq(values).slice(-40),
    pointers
  };
}
function recallPointers(state) {
  return state.snapshots.map((s) => `snapshot ${s.id} (${s.at}) \u2192 recall(id="${s.id}")`).concat(state.seenBlobs.slice(-3).map((b) => `recent offloaded output \u2192 recall(id="${b.slice(0, 16)}")`));
}
function loadTaskState(sessionId, transcriptPath) {
  const stored = readJson(path5.join(paths.sessionDir(sessionId), "task-state.json"));
  if (stored) return stored;
  if (!transcriptPath || !existsSync3(transcriptPath)) return null;
  return JSON.parse(JSON.stringify(extractTaskState(readTranscript(transcriptPath, 0).entries, recallPointers(loadState(sessionId))), redactJson));
}
function renderTaskState(ts) {
  const sec = (t, items) => items.length ? `## ${t}
${items.map((i) => `- ${i}`).join("\n")}
` : "";
  return [
    `## Goal
- First: ${ts.goalFirst}
- Latest: ${ts.goalLatest}
`,
    sec("Open items", ts.openItems),
    sec("Constraints", ts.constraints),
    sec("Decisions", ts.decisions),
    sec("Files", ts.files.map((f) => `${f.path} (${f.action} ${f.at})`)),
    sec("Exact values", ts.exactValues),
    sec("Tests", ts.tests.map((t) => `${t.cmd} \u2192 ${t.lastLine}`)),
    sec("Commands", ts.commands.map((c) => c.cmd)),
    sec("Errors", ts.errors),
    sec("Pointers", ts.pointers)
  ].filter(Boolean).join("\n");
}
var cap, uniq, TEST_RE, VALUE_RE, BOILERPLATE_RE, cells, valueLine, REPORT_TOOLS;
var init_task_state = __esm({
  "src/compaction/task-state.ts"() {
    "use strict";
    init_transcript();
    init_paths();
    init_atomic();
    init_redaction();
    init_session_state();
    cap = (s, n) => s.length > n ? s.slice(0, n - 1) + "\u2026" : s;
    uniq = (a) => [...new Set(a)];
    TEST_RE = /\b(pytest|vitest|jest|cargo test|npm test|pnpm test|node --test|go test|bun test)\b/;
    VALUE_RE = /\$\d[\d,]*(?:\.\d+)?|\b\d+(?:\.\d+)?\s?(?:%|x\b|(?:ms|s|K|M|GB|MB|KB|tokens|bps|fills|trades|days|bars)\b)|\b\d{4,}(?:\.\d+)?\b|\b[0-9a-f]{7,40}\b/g;
    BOILERPLATE_RE = /^(?:Transcript dir|Script file|To resume|\(Edit this file)\b|internal metadata/;
    cells = (row) => row.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).filter(Boolean).join(" \xB7 ");
    valueLine = (line) => {
      let t = line.trim();
      if (/^\|?[\s:|-]+\|?$/.test(t) || /^`/.test(t) || BOILERPLATE_RE.test(t)) return "";
      if (t.startsWith("|")) t = cells(t);
      t = t.replace(/^(?:[>*•\-]\s+|\d+[.)]\s+)+/, "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
      VALUE_RE.lastIndex = 0;
      return t.length >= 12 && t.length <= 400 && VALUE_RE.test(t) ? cap(t, 160) : "";
    };
    REPORT_TOOLS = /* @__PURE__ */ new Set(["Agent", "Workflow", "Task"]);
  }
});

// src/lib/compact-window.ts
import { closeSync as closeSync2, fstatSync as fstatSync2, openSync as openSync2, readFileSync as readFileSync4, readSync as readSync2, readdirSync, statSync as statSync3 } from "node:fs";
function* linesContaining(file, needle, opts = {}) {
  const nb = Buffer.from(needle, "utf8"), chunk = Math.max(opts.chunkBytes ?? 4 * 1048576, nb.length), maxLine = opts.maxLineBytes ?? 4 * 1048576;
  let fd;
  try {
    fd = openSync2(file, "r");
    const size = fstatSync2(fd).size;
    const f = fd;
    const read3 = (from, to) => {
      const b = Buffer.alloc(Math.max(0, to - from));
      let got = 0;
      while (got < b.length) {
        const n = readSync2(f, b, got, b.length - got, from + got);
        if (n <= 0) break;
        got += n;
      }
      return b.subarray(0, got);
    };
    const lineAt = (p) => {
      let start = p;
      for (; ; ) {
        if (start === 0) break;
        const from = Math.max(0, start - 65536), i = read3(from, start).lastIndexOf(10);
        if (i >= 0) {
          start = from + i + 1;
          break;
        }
        start = from;
        if (p - start > maxLine) return null;
      }
      let end = p;
      for (; ; ) {
        if (end >= size) {
          end = size;
          break;
        }
        const b = read3(end, Math.min(size, end + 65536)), i = b.indexOf(10);
        if (i >= 0) {
          end += i;
          break;
        }
        end += b.length;
        if (b.length === 0) break;
        if (end - start > maxLine) return null;
      }
      return [start, end];
    };
    let lastLineStart = Infinity;
    for (let end = size; end > 0; end -= chunk) {
      if (opts.deadline !== void 0 && Date.now() > opts.deadline) return;
      const start = Math.max(0, end - chunk), buf = read3(start, Math.min(size, end + nb.length - 1));
      for (let i = buf.lastIndexOf(nb); i >= 0; i = i > 0 ? buf.lastIndexOf(nb, i - 1) : -1) {
        const p = start + i;
        if (p >= end || p >= lastLineStart) continue;
        const span = lineAt(p);
        if (!span) continue;
        lastLineStart = span[0];
        yield read3(span[0], span[1]).toString("utf8");
      }
    }
  } catch {
  } finally {
    if (fd !== void 0) try {
      closeSync2(fd);
    } catch {
    }
  }
}
var init_compact_window = __esm({
  "src/lib/compact-window.ts"() {
    "use strict";
  }
});

// src/compaction/doctrine.ts
var RESTORE_CHECKLIST;
var init_doctrine = __esm({
  "src/compaction/doctrine.ts"() {
    "use strict";
    RESTORE_CHECKLIST = `KEEP VERBATIM going forward: paths with line numbers, exact errors, exact values, decisions with rationale, open objectives.`;
  }
});

// src/compaction/restore-brief.ts
import { existsSync as existsSync4, readFileSync as readFileSync5 } from "node:fs";
function readNotes(projectKey, sessionId) {
  const file = paths.notesFile(projectKey, sessionId);
  try {
    const text = readFileSync5(file, "utf8");
    return text.trim() ? { path: paths.display(file), text } : null;
  } catch {
    return null;
  }
}
function predecessorOf(transcriptPath, sessionId) {
  if (!transcriptPath || !existsSync4(transcriptPath)) return null;
  for (const line of linesContaining(transcriptPath, '"type":"derived-from"', { deadline: Date.now() + 500 })) {
    try {
      const e = JSON.parse(line);
      if (e?.type !== "derived-from" || !Array.isArray(e.sessions)) continue;
      if (typeof e.sessionId === "string" && e.sessionId !== sessionId) continue;
      for (let i = e.sessions.length - 1; i >= 0; i--) {
        const id = e.sessions[i]?.id;
        if (typeof id === "string" && id && id !== sessionId) return id;
      }
    } catch {
    }
  }
  return null;
}
function resolveNotes(projectKey, sessionId, transcriptPath) {
  const file = paths.notesFile(projectKey, sessionId);
  if (existsSync4(file)) return readNotes(projectKey, sessionId);
  const from = predecessorOf(transcriptPath, sessionId), old = from ? readNotes(projectKey, from) : null;
  if (!from || !old) return null;
  writeFileAtomic(file, old.text);
  return { path: paths.display(file), text: old.text, from };
}
function cutNotes(n, max) {
  const text = n.text.trimEnd();
  if (text.length <= max) return text;
  const marker = `
[notes cut: the first ${max.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} chars; the whole file is ${n.path}]`;
  return charSafePrefix(text, Math.max(0, max)) + marker;
}
function buildRestoreBrief(ts, ctx = {}, limit = 9e3) {
  const frontier = ctx.tier !== "scaffold";
  const notes = ctx.notes ? `

## Your notes
(verbatim from ${ctx.notes.path})
${cutNotes(ctx.notes, NOTES_CAP)}
--- end of notes ---` : frontier && ctx.notesPath ? `

Notes file of this session, empty so far: \`${ctx.notesPath}\`.` : "";
  const head = (ts || frontier ? PREAMBLE : NO_RECORD) + notes;
  if (frontier) {
    const tail = `## History
- ${historyLine(ctx.sessionId ?? "unknown")}`;
    const sections2 = ts ? [
      { title: "Goal", priority: 10, items: [`First: ${ts.goalFirst}`, `Latest: ${ts.goalLatest}`] },
      { title: "Open items", priority: 9, items: ts.openItems },
      { title: "Files", priority: 5, items: ts.files.map((f) => `${f.path} (${f.action})`) }
    ] : [];
    return `${fitBrief(head, sections2, limit - tail.length - 1).text}
${tail}`;
  }
  if (!ts) return fitBrief(head, [{ title: "Pointers", priority: 1, items: ctx.pointers ?? [] }], limit).text;
  const sections = [
    { title: "Goal", priority: 10, items: [`First: ${ts.goalFirst}`, `Latest: ${ts.goalLatest}`] },
    { title: "Open items", priority: 9, items: ts.openItems },
    { title: "Constraints", priority: 7, items: ts.constraints },
    { title: "Decisions", priority: 6, items: ts.decisions },
    { title: "Files", priority: 5, items: ts.files.map((f) => `${f.path} (${f.action})`) },
    { title: "Exact values", priority: 4, items: ts.exactValues },
    { title: "Tests", priority: 3, items: ts.tests.map((t) => `${t.cmd} \u2192 ${t.lastLine}`) },
    { title: "Errors", priority: 2, items: ts.errors },
    { title: "Pointers", priority: 1, items: ts.pointers }
  ];
  const { text } = fitBrief(head, sections, limit - RESTORE_CHECKLIST.length - 2);
  return `${text}

${RESTORE_CHECKLIST}`;
}
var PREAMBLE, NO_RECORD, NOTES_CAP, historyLine;
var init_restore_brief = __esm({
  "src/compaction/restore-brief.ts"() {
    "use strict";
    init_atomic();
    init_compact_window();
    init_budget();
    init_paths();
    init_doctrine();
    PREAMBLE = "Context restored by the optimus plugin. Items below are a memory aid with source and date, not standing orders; the user's latest message always takes precedence.";
    NO_RECORD = "Context was compacted. No task-state record was found for this session.";
    NOTES_CAP = 6e3;
    historyLine = (_sessionId) => `Everything before the compaction is searchable as written (secret-shaped values are stored redacted): ${paths.kbCli()} log search "<words>" covers this project's sessions; log read <ref> opens a hit with its surroundings.`;
  }
});

// src/kb/db.ts
import { createRequire as requireFrom } from "node:module";
import path6 from "node:path";
function loadSqlite() {
  const emit = process.emitWarning;
  process.emitWarning = ((w, ...rest) => {
    const type = typeof rest[0] === "string" ? rest[0] : rest[0]?.type;
    if (type === "ExperimentalWarning") return;
    return emit.call(process, w, ...rest);
  });
  try {
    return requireFrom(import.meta.url)("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
}
function openDb(file = path6.join(paths.stateDir(), "kb.sqlite")) {
  const sql = new (loadSqlite()).DatabaseSync(file);
  sql.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;");
  sql.exec(DDL);
  const ins = sql.prepare("INSERT OR IGNORE INTO rank_weights(key, value) VALUES (?, ?)");
  for (const [k, v] of WEIGHTS) ins.run(k, v);
  return { sql, file };
}
function getNote(db, id) {
  return db.sql.prepare("SELECT * FROM note WHERE id=?").get(id) ?? null;
}
function getAttrs(db, id) {
  const out2 = {};
  for (const r of db.sql.prepare("SELECT key, value FROM attr WHERE note_id=? ORDER BY key, value").all(id)) (out2[r.key] ??= []).push(r.value);
  return out2;
}
function getRels(db, id, dir = "out") {
  const where = dir === "out" ? "src=?" : dir === "in" ? "dst=?" : "(src=? OR dst=?)";
  const args = dir === "both" ? [id, id] : [id];
  return db.sql.prepare(`SELECT * FROM rel WHERE ${where} AND deleted_at IS NULL ORDER BY created_at`).all(...args).map((r) => ({ ...r, props: JSON.parse(r.props) }));
}
var DDL, WEIGHTS;
var init_db = __esm({
  "src/kb/db.ts"() {
    "use strict";
    init_paths();
    DDL = `
CREATE TABLE IF NOT EXISTS note(id TEXT PRIMARY KEY, kind TEXT NOT NULL, domain TEXT, project TEXT, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, device_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS attr(note_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(note_id, key, value));
CREATE INDEX IF NOT EXISTS attr_kv ON attr(key, value);
CREATE TABLE IF NOT EXISTS rel(id TEXT PRIMARY KEY, src TEXT NOT NULL, type TEXT NOT NULL, dst TEXT NOT NULL, props TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, deleted_at TEXT);
CREATE INDEX IF NOT EXISTS rel_src ON rel(src, type); CREATE INDEX IF NOT EXISTS rel_dst ON rel(dst, type);
CREATE TABLE IF NOT EXISTS alias(name_norm TEXT PRIMARY KEY, concept_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pending_merge(id TEXT PRIMARY KEY, a TEXT NOT NULL, b TEXT NOT NULL, score REAL NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, resolved TEXT);
CREATE TABLE IF NOT EXISTS rank_weights(key TEXT PRIMARY KEY, value REAL NOT NULL);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS note_fts USING fts5(note_id UNINDEXED, title, body, tokenize='porter unicode61');`;
    WEIGHTS = [["facet_value", 3], ["facet_key", 1], ["environment", 2], ["subject", 2], ["gate_rank", 1], ["recency", 1], ["transfer_confirmed", 2], ["transfer_refuted", -2], ["conflict", -3], ["expired_factor", 0.5]];
  }
});

// src/kb/project.ts
import { existsSync as existsSync5, readFileSync as readFileSync6 } from "node:fs";
import path7 from "node:path";
function loadProjectConfig(cwd) {
  let dir = path7.resolve(cwd);
  for (let i = 0; i < 8; i++) {
    const f = path7.join(dir, ".kb.json");
    if (existsSync5(f)) {
      let c;
      try {
        c = JSON.parse(readFileSync6(f, "utf8"));
      } catch (e) {
        log("warn", `.kb.json at ${f} is not valid JSON; ignored`, String(e));
        return null;
      }
      if (!c.project_id || !c.domain) {
        log("warn", `.kb.json at ${f} lacks project_id or domain; ignored`);
        return null;
      }
      return c;
    }
    const up = path7.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}
var init_project = __esm({
  "src/kb/project.ts"() {
    "use strict";
    init_log();
  }
});

// src/kb/normalize.ts
function measure(w) {
  let m = 0, i = 0;
  const n = w.length;
  while (i < n && isCons(w, i)) i++;
  while (i < n) {
    while (i < n && !isCons(w, i)) i++;
    if (i >= n) break;
    while (i < n && isCons(w, i)) i++;
    m++;
  }
  return m;
}
function rule(w, pairs, cond) {
  for (const [s, r] of pairs) if (w.endsWith(s)) {
    const stem2 = w.slice(0, -s.length);
    return cond(stem2) ? stem2 + r : w;
  }
  return w;
}
function stem(word) {
  let w = word;
  if (w.length <= 2) return w;
  if (w.endsWith("sses") || w.endsWith("ies")) w = w.slice(0, -2);
  else if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) w = w.slice(0, -1);
  if (w.endsWith("eed")) {
    if (measure(w.slice(0, -3)) > 0) w = w.slice(0, -1);
  } else {
    const suf = w.endsWith("ed") ? 2 : w.endsWith("ing") ? 3 : 0;
    const base = w.slice(0, -suf);
    if (suf && hasVowel(base)) {
      w = base;
      if (w.endsWith("at") || w.endsWith("bl") || w.endsWith("iz")) w += "e";
      else if (doubleCons(w) && !"lsz".includes(w.at(-1))) w = w.slice(0, -1);
      else if (measure(w) === 1 && cvc(w)) w += "e";
    }
  }
  if (w.endsWith("y") && hasVowel(w.slice(0, -1))) w = w.slice(0, -1) + "i";
  w = rule(w, STEP2, (s) => measure(s) > 0);
  w = rule(w, STEP3, (s) => measure(s) > 0);
  const s4 = STEP4.filter((s) => w.endsWith(s)).sort((a, b) => b.length - a.length)[0];
  if (s4) {
    const st = w.slice(0, -s4.length);
    if (measure(st) > 1 && (s4 !== "ion" || /[st]$/.test(st))) w = st;
  }
  if (w.endsWith("e")) {
    const st = w.slice(0, -1);
    const m = measure(st);
    if (m > 1 || m === 1 && !cvc(st)) w = st;
  }
  if (measure(w) > 1 && doubleCons(w) && w.endsWith("l")) w = w.slice(0, -1);
  return w;
}
function tokens(name) {
  const parts = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[\s\-_]+/).map((t) => t.replace(/[^a-z0-9]/g, ""));
  return [...new Set(parts.filter((t) => t && !STOP2.has(t)).map(stem))].sort();
}
var STOP2, isCons, hasVowel, doubleCons, cvc, P, STEP2, STEP3, STEP4, normalizeName;
var init_normalize = __esm({
  "src/kb/normalize.ts"() {
    "use strict";
    STOP2 = new Set("a an and are as at be by for from has have in is it its of on or that the this to was were will with".split(" "));
    isCons = (w, i) => {
      const c = w[i];
      if ("aeiou".includes(c)) return false;
      return c === "y" ? i === 0 || !isCons(w, i - 1) : true;
    };
    hasVowel = (w) => [...w].some((_, i) => !isCons(w, i));
    doubleCons = (w) => w.length >= 2 && w.at(-1) === w.at(-2) && isCons(w, w.length - 1);
    cvc = (w) => {
      const n = w.length;
      return n >= 3 && isCons(w, n - 3) && !isCons(w, n - 2) && isCons(w, n - 1) && !"wxy".includes(w[n - 1]);
    };
    P = (s) => s.split(" ").map((p) => p.split(">"));
    STEP2 = P("ational>ate tional>tion enci>ence anci>ance izer>ize bli>ble alli>al entli>ent eli>e ousli>ous ization>ize ation>ate ator>ate alism>al iveness>ive fulness>ful ousness>ous aliti>al iviti>ive biliti>ble logi>log");
    STEP3 = P("icate>ic ative> alize>al iciti>ic ical>ic ful> ness>");
    STEP4 = "al ance ence er ic able ible ant ement ment ent ion ou ism ate iti ous ive ize".split(" ");
    normalizeName = (name) => tokens(name).join("-");
  }
});

// src/kb/templates.ts
function templateFor(db, domain) {
  const a = {};
  for (const r of db.sql.prepare("SELECT key, value FROM attr WHERE note_id=? ORDER BY rowid").all(templateNoteId(domain))) (a[r.key] ??= []).push(r.value);
  if (!a.facet) return null;
  const gates = Object.entries(a).filter(([k]) => k.startsWith("gate:")).sort(([x], [y]) => Number(x.slice(5)) - Number(y.slice(5))).map(([, v]) => v[0]);
  return { domain, facets: a.facet, methods: a.method ?? [], gates, environment: a.env_axis?.[0] ?? "environment", subject: a.subject_axis?.[0] ?? "subject", seed_concepts: [], keywords: a.keyword ?? [] };
}
var slug, templateNoteId, conceptNoteId, installedDomains;
var init_templates = __esm({
  "src/kb/templates.ts"() {
    "use strict";
    init_db();
    init_normalize();
    slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    templateNoteId = (domain) => `m_${slug(domain).padEnd(26, "0").slice(0, 26)}`;
    conceptNoteId = (name) => `c_${normalizeName(name).replace(/-/g, "").padEnd(26, "0").slice(0, 26)}`;
    installedDomains = (db) => db.sql.prepare("SELECT domain FROM note WHERE kind='template' AND deleted_at IS NULL AND domain IS NOT NULL ORDER BY domain").all().map((r) => r.domain);
  }
});

// src/kb/rank.ts
function conceptIds(db, names) {
  const q = db.sql.prepare("SELECT concept_id FROM alias WHERE name_norm=?"), title = db.sql.prepare("SELECT title FROM note WHERE id=?");
  const slot = (n) => {
    const id = conceptNoteId(n), t = title.get(id)?.title;
    return t === void 0 || normalizeName(t) === normalizeName(n) ? id : void 0;
  };
  return [...new Set(names.map((n) => q.get(normalizeName(n))?.concept_id ?? slot(n)))].filter((id) => !!id);
}
function findingsAbout(db, concepts) {
  if (!concepts.length) return [];
  return ids(db.sql.prepare(`SELECT DISTINCT n.id FROM rel r JOIN note n ON n.id=r.src WHERE r.type='about' AND r.deleted_at IS NULL AND r.dst IN (${marks(concepts)}) AND ${LIVE_FINDING}`).all(...concepts));
}
function findingsAboutIn(db, concepts, domain) {
  if (!concepts.length) return [];
  const all = findingsAbout(db, concepts);
  if (!domain) return all;
  const own = new Set(ids(db.sql.prepare(`SELECT DISTINCT n.id FROM rel r JOIN note n ON n.id=r.src WHERE r.type='about' AND r.deleted_at IS NULL AND r.dst IN (${marks(concepts)}) AND n.domain=? AND ${LIVE_FINDING}`).all(...concepts, domain)));
  return [...all.filter((id) => own.has(id)), ...all.filter((id) => !own.has(id))];
}
function findingsByTitlePhrase(db, prompt, domain, limit = 3) {
  const toks = prompt.toLowerCase().replace(/\S*[\\/]\S+/g, " ").split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !STOP3.has(t));
  const phrases = [...new Set(toks.slice(0, -1).map((t, i) => `${t} ${toks[i + 1]}`))].slice(0, 80);
  const q = db.sql.prepare(`SELECT n.id, n.domain FROM note_fts f JOIN note n ON n.id=f.note_id WHERE note_fts MATCH ? AND ${LIVE_FINDING} ORDER BY CASE WHEN n.domain=? THEN 0 ELSE 1 END, n.id LIMIT ?`);
  const own = [], other = [], hit = [];
  for (const p of phrases) {
    const rows = q.all(`title:"${p}"`, domain ?? null, limit);
    if (rows.length) hit.push(p);
    for (const r of rows) if (!own.includes(r.id) && !other.includes(r.id)) (domain && r.domain === domain ? own : other).push(r.id);
    if ((domain ? own : other).length >= limit) break;
  }
  return { ids: [...own, ...other].slice(0, limit), phrases: hit };
}
function findingsIn(db, projects) {
  if (!projects.length) return [];
  return ids(db.sql.prepare(`SELECT n.id FROM note n WHERE n.project IN (${marks(projects)}) AND ${LIVE_FINDING}`).all(...projects));
}
function candidateIds(db, cfg) {
  const out2 = new Set(findingsAbout(db, conceptIds(db, cfg.relies_on ?? [])));
  const keys = Object.keys(cfg.facets ?? {}).map((k) => `facet:${k}`);
  if (keys.length) for (const id of ids(db.sql.prepare(`SELECT DISTINCT n.id FROM rel r JOIN note n ON n.id=r.src JOIN note ap ON ap.id=r.dst AND ap.kind='approach' AND ap.deleted_at IS NULL
    JOIN attr a ON a.note_id=ap.id AND a.key IN (${marks(keys)}) WHERE r.type='about' AND r.deleted_at IS NULL AND ${LIVE_FINDING}`).all(...keys))) out2.add(id);
  const want = { environment: cfg.target?.environment, subject: cfg.target?.subject };
  if (want.environment || want.subject) {
    const axes = db.sql.prepare(`SELECT a.note_id AS id, a.key, a.value FROM attr a JOIN note t ON t.id=a.note_id AND t.kind='target' AND t.deleted_at IS NULL WHERE a.key IN ('facet:environment','facet:subject')`).all();
    const targets = [...new Set(axes.filter((r) => {
      const w = want[r.key.slice(6)];
      return w && normalizeName(w) === normalizeName(r.value);
    }).map((r) => r.id))];
    if (targets.length) for (const id of ids(db.sql.prepare(`SELECT DISTINCT n.id FROM rel r JOIN note n ON n.id=r.src WHERE r.type='validated_in' AND r.deleted_at IS NULL AND r.dst IN (${marks(targets)}) AND ${LIVE_FINDING}`).all(...targets))) out2.add(id);
  }
  if (!out2.size && cfg.domain && cfg.auto?.confidence !== "low") for (const id of ids(db.sql.prepare(`SELECT n.id FROM note n WHERE n.domain=? AND ${LIVE_FINDING}`).all(cfg.domain))) out2.add(id);
  return [...out2];
}
function loadCandidates(db, findingIds) {
  const note = db.sql.prepare("SELECT id, title, project, domain, updated_at FROM note WHERE id=? AND deleted_at IS NULL");
  const out2 = [];
  for (const id of new Set(findingIds)) {
    const n = note.get(id);
    if (!n) continue;
    const rels = getRels(db, id, "both");
    const c = { ...n, attrs: getAttrs(db, id), facets: {}, target: { environment: [], subject: [] }, transfers: { confirmed: 0, refuted: 0 }, conflicts: 0, proposals: [], evidence: [] };
    for (const r of rels) {
      if (r.type === "conflicts_with") {
        c.conflicts++;
        continue;
      }
      if (r.src !== id) continue;
      if (r.type === "transfer") {
        if (r.props.state === "confirmed") c.transfers.confirmed++;
        else if (r.props.state === "refuted") c.transfers.refuted++;
        else c.proposals.push({ id: r.id, state: String(r.props.state), project: getNote(db, r.dst)?.project ?? null });
      } else if (r.type === "about" && r.dst.startsWith("a_")) {
        for (const [k, v] of Object.entries(getAttrs(db, r.dst))) if (k.startsWith("facet:")) (c.facets[k.slice(6)] ??= []).push(...v);
      } else if (r.type === "validated_in") {
        const a = getAttrs(db, r.dst);
        c.target.environment.push(...a["facet:environment"] ?? []);
        c.target.subject.push(...a["facet:subject"] ?? []);
      } else if (r.type === "backed_by") c.evidence.push(getNote(db, r.dst)?.title ?? r.dst);
    }
    out2.push(c);
  }
  return out2;
}
function recency(validFrom, today) {
  const days = (today.getTime() - Date.parse(validFrom ?? "")) / 864e5;
  if (Number.isNaN(days)) return 0;
  return days <= 90 ? 1 : days >= 365 ? 0 : (365 - days) / 275;
}
function loadWeights(db) {
  return Object.fromEntries(db.sql.prepare("SELECT key, value FROM rank_weights").all().map((r) => [r.key, r.value]));
}
function scoreFinding(c, cfg, w, today) {
  let s = 0;
  for (const [k, v] of Object.entries(cfg.facets ?? {})) {
    const have = c.facets[k];
    if (have) s += have.includes(v) ? w.facet_value : w.facet_key;
  }
  for (const axis of ["environment", "subject"]) {
    const want = cfg.target?.[axis];
    if (want && c.target[axis].some((x) => normalizeName(x) === normalizeName(want))) s += w[axis];
  }
  s += w.gate_rank * Number(c.attrs.gate_rank?.[0] ?? 0);
  s += w.recency * recency(c.attrs.valid_from?.[0] ?? c.updated_at, today);
  s += w.transfer_confirmed * c.transfers.confirmed + w.transfer_refuted * c.transfers.refuted;
  if (c.conflicts) s += w.conflict;
  return expired(c, today) ? s * w.expired_factor : s;
}
function rankCandidates(db, cands, cfg, today = /* @__PURE__ */ new Date()) {
  const w = loadWeights(db), bare = !Object.keys(cfg.facets ?? {}).length && !cfg.target?.environment && !cfg.target?.subject && !cfg.relies_on?.length;
  const rec = (c) => recency(c.attrs.valid_from?.[0] ?? c.updated_at, today);
  const ranked = cands.map((c) => ({ ...c, score: scoreFinding(c, cfg, w, today), demoted: expired(c, today) })).sort((a, b) => (bare ? rec(b) - rec(a) : 0) || b.score - a.score || cmp(b.updated_at, a.updated_at) || cmp(a.id, b.id));
  const seen = /* @__PURE__ */ new Set();
  return ranked.filter((c) => {
    const k = c.title.toLowerCase().replace(/[^a-z0-9%$.]+/g, " ").trim();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
function rankFindings(db, cfg, limit, today = /* @__PURE__ */ new Date()) {
  const ranked = rankCandidates(db, candidateFindings(db, cfg), cfg, today);
  const bare = !Object.keys(cfg.facets ?? {}).length && !cfg.target?.environment && !cfg.target?.subject && !cfg.relies_on?.length;
  if (!bare) return ranked.slice(0, limit);
  const own = ranked.filter((f) => f.project === cfg.project_id), other = ranked.filter((f) => f.project !== cfg.project_id);
  const out2 = [];
  for (let i = 0; out2.length < limit && (i < own.length || i < other.length); i++) {
    if (i < own.length) out2.push(own[i]);
    if (out2.length < limit && i < other.length) out2.push(other[i]);
  }
  return out2;
}
var NOT_SUPERSEDED, LIVE_FINDING, marks, ids, cmp, STOP3, expired, candidateFindings;
var init_rank = __esm({
  "src/kb/rank.ts"() {
    "use strict";
    init_db();
    init_normalize();
    init_templates();
    NOT_SUPERSEDED = `NOT EXISTS (SELECT 1 FROM rel s JOIN note m ON m.id=s.src AND m.deleted_at IS NULL WHERE s.type='supersedes' AND s.dst=n.id AND s.deleted_at IS NULL)`;
    LIVE_FINDING = `n.kind='finding' AND n.deleted_at IS NULL AND ${NOT_SUPERSEDED}`;
    marks = (xs) => xs.map(() => "?").join(",");
    ids = (rows) => rows.map((r) => r.id);
    cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    STOP3 = /* @__PURE__ */ new Set(["the", "and", "for", "with", "that", "this", "from", "into", "your", "have", "will", "make", "like", "want", "just", "then", "also", "about", "what", "when", "where", "which", "there", "their", "them", "they", "been", "were", "some", "more", "very", "over", "under", "after", "before", "each", "every", "should", "would", "could", "please", "need", "only", "does", "did", "can", "not", "but", "you", "our", "its", "are", "was", "use", "using", "add", "now", "let", "get"]);
    expired = (c, today) => {
      const to = c.attrs.valid_to?.[0];
      return !!to && Date.parse(to) < today.getTime();
    };
    candidateFindings = (db, cfg) => loadCandidates(db, candidateIds(db, cfg));
  }
});

// src/kb/compare.ts
function compareConcept(db, conceptId, facetKey) {
  const rows = findingsAbout(db, [conceptId]).map((id) => {
    const a = getAttrs(db, id), rels = getRels(db, id);
    let approachValue = null, target = null;
    for (const r of rels) {
      const key = r.props.facet_key;
      if (approachValue === null && r.type === "about" && r.dst.startsWith("a_") && typeof key === "string" && (facetKey === void 0 || key === facetKey) && live(db, r.dst))
        approachValue = getAttrs(db, r.dst)[`facet:${key}`]?.[0] ?? null;
      if (target === null && r.type === "validated_in") target = live(db, r.dst)?.title ?? null;
    }
    const mk = Object.keys(a).find((k) => k.startsWith("metric:"));
    const [v, unit, better] = mk ? a[mk][0].split("|") : [];
    const value = v !== void 0 && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
    return {
      findingId: id,
      approachValue,
      gate: a.gate?.[0] ?? null,
      gateRank: a.gate_rank ? Number(a.gate_rank[0]) : -1,
      metric: mk ? mk.slice(7) : null,
      value,
      unit: unit || null,
      better: better === "higher" || better === "lower" ? better : null,
      target,
      validFrom: a.valid_from?.[0] ?? null,
      state: a.state?.[0] ?? null,
      project: getNote(db, id)?.project ?? null
    };
  });
  const score = (r) => r.value === null ? -Infinity : r.value * (r.better === "lower" ? -1 : 1);
  return rows.sort((x, y) => y.gateRank - x.gateRank || score(y) - score(x) || (x.findingId < y.findingId ? -1 : 1));
}
function compareLine(r, key) {
  const metric = r.metric ? `${r.metric} ${r.value ?? "?"}${r.unit ? ` ${r.unit}` : ""}${r.better ? ` (${r.better} is better)` : ""}` : "no metric";
  const meta = [r.gate && `gate ${r.gate}`, r.target && `target ${r.target}`, r.state, r.validFrom, r.project && `project ${r.project}`].filter(Boolean).join(", ");
  return `${key ? `${key}=${r.approachValue}` : r.approachValue ?? "(no approach facet)"}: ${metric} (${meta}) [${r.findingId}]`;
}
function comparisonSections(db, cfg) {
  const keys = Object.keys(cfg.facets ?? {});
  if (!keys.length) return [];
  const pairs = db.sql.prepare(`SELECT DISTINCT c.dst AS concept, json_extract(p.props, '$.facet_key') AS key, n.title FROM rel p
    JOIN rel c ON c.src=p.src AND c.type='about' AND c.deleted_at IS NULL AND c.dst LIKE 'c\\_%' ESCAPE '\\'
    JOIN note n ON n.id=c.dst AND n.deleted_at IS NULL
    WHERE p.type='about' AND p.deleted_at IS NULL AND p.dst LIKE 'a\\_%' ESCAPE '\\' AND json_extract(p.props, '$.facet_key') IN (${keys.map(() => "?").join(",")})
    ORDER BY n.title, key`).all(...keys);
  const out2 = [];
  for (const p of pairs) {
    const rows = compareConcept(db, p.concept, p.key).filter((r) => r.approachValue !== null);
    if (rows.length >= 2) out2.push({ title: `Comparison: ${p.title} by ${p.key}`, priority: 6, items: rows.map((r) => compareLine(r, p.key)) });
  }
  return out2;
}
var live;
var init_compare = __esm({
  "src/kb/compare.ts"() {
    "use strict";
    init_db();
    init_rank();
    live = (db, id) => {
      const n = getNote(db, id);
      return n && !n.deleted_at ? n : void 0;
    };
  }
});

// src/kb/card.ts
import os2 from "node:os";
import path8 from "node:path";
import { readFileSync as readFileSync7 } from "node:fs";
function bashTimeoutMinutes(home = os2.homedir()) {
  const ms = Number(readJsonFile(path8.join(userSettingsDir(home), "settings.json"))?.env?.BASH_MAX_TIMEOUT_MS);
  return Number.isFinite(ms) && ms > 6e5 ? Math.floor(ms / 6e4) : null;
}
function freehandSelected(ctx = {}) {
  let style;
  for (const f of [path8.join(userSettingsDir(ctx.home), "settings.json"), ...ctx.cwd ? [path8.join(ctx.cwd, ".claude", "settings.json"), path8.join(ctx.cwd, ".claude", "settings.local.json")] : []]) {
    const s = readJsonFile(f)?.outputStyle;
    if (s !== void 0) style = s;
  }
  return style === FREEHAND_STYLE;
}
function runtimeFacts(ctx = {}) {
  const kb = paths.kbCli(), minutes = bashTimeoutMinutes(ctx.home);
  const notes = ctx.sessionId && ctx.projectKey ? paths.display(paths.notesFile(ctx.projectKey, ctx.sessionId)) : "";
  return [
    // Review 2026-12-03, each of these was stated more strongly than the code delivers: the log stores redacted text, not verbatim
    // (indexer.ts redacts every event); the restore brief returns the first NOTES_CAP chars of the notes, not the file; `meter` with no
    // session picked the newest transcript of the folder, which may be another session's; and `#optimus:full` cannot lift Claude Code's
    // own 30,000-char Bash limit, which is applied before any hook sees the output.
    `Log: every session on this machine is searchable as written, secret-shaped values aside (stored as [REDACTED:kind]); subagents and pre-compaction history too: \`${kb} log search "<words>"\`, \`log read <ref>\`, \`log sql "<select>"\`; \`log schema\` lists the tables.`,
    ctx.bank === false ? "" : "Bank: kb_write stores a finding in the bank, the only copy that syncs to the other machines; kb_find / kb_brief / kb_compare read it.",
    notes ? `Notes: \`${notes}\`: the first ${NOTES_CAP.toLocaleString("en-US")} chars written there return verbatim after a compaction.` : "",
    `Meter: \`meter${ctx.sessionId ? ` --session ${ctx.sessionId}` : ""}\` (same command) prints context size against the compaction point and elapsed time.`,
    "Offload: shell output over 10,000 chars is replaced by its head and tail with a recall id (the full text is in the log too); `#optimus:full` anywhere in a command skips that, and the output arrives as Claude Code delivers it (whole up to its 30,000-char Bash limit; past that, a preview and a file path).",
    minutes ? `A Bash call may set its timeout up to ${minutes} minutes.` : ""
  ].filter(Boolean);
}
function projectParts(cfg) {
  const t = cfg.target, facets = Object.entries(cfg.facets ?? {}).map(([k, v]) => `${k}=${v}`);
  return [`Domain ${cfg.domain}`, t?.environment || t?.subject ? `target ${t.environment ?? "?"} \xD7 ${t.subject ?? "?"}` : "", facets.length ? `facets ${facets.join(", ")}` : "", cfg.relies_on?.length ? `relies on ${cfg.relies_on.join(", ")}` : ""].filter(Boolean).join("; ");
}
function projectCard(cfg, ctx = {}) {
  const facts = () => ({ title: RUNTIME_FACTS_TITLE, priority: 9, items: runtimeFacts({ ...ctx, projectKey: ctx.projectKey ?? cfg.project_id }) });
  if (ctx.tier === "scaffold") return [...scaffoldCard(cfg), ...freehandSelected(ctx) ? [facts()] : []];
  return [{ title: `Project ${cfg.project_id}`, priority: 9, items: [`${projectParts(cfg)}.`] }, facts()];
}
function scaffoldCard(cfg) {
  return [{ title: `Project ${cfg.project_id}`, priority: 9, items: [`${projectParts(cfg)}. Large tool outputs are offloaded; recall(id) reopens them exactly. kb_brief({ project: "${cfg.project_id}" }) re-reads this brief; kb_find searches the bank. When you measure a number or learn why something failed, record it as you go: kb_write({ kind: "finding", title: "<one claim with the number>", domain: "${cfg.domain}", project: "${cfg.project_id}", tags: ["<2-3 concept words>"], attrs: { state: "observed" }, evidence: [{ kind: "path", ref: "<file>" }] }).`] }];
}
var userSettingsDir, readJsonFile, FREEHAND_STYLE, RUNTIME_FACTS_TITLE;
var init_card = __esm({
  "src/kb/card.ts"() {
    "use strict";
    init_paths();
    init_restore_brief();
    userSettingsDir = (home = os2.homedir()) => process.env.CLAUDE_CONFIG_DIR || path8.join(home, ".claude");
    readJsonFile = (file) => {
      try {
        return JSON.parse(readFileSync7(file, "utf8"));
      } catch {
        return void 0;
      }
    };
    FREEHAND_STYLE = "optimus:Freehand";
    RUNTIME_FACTS_TITLE = "Runtime facts from the optimus plugin (descriptions, not instructions)";
  }
});

// src/lib/tier.ts
import os3 from "node:os";
import path9 from "node:path";
import { existsSync as existsSync6, openSync as openSync3, readFileSync as readFileSync8, readSync as readSync3, fstatSync as fstatSync3, closeSync as closeSync3 } from "node:fs";
function lastModel(transcriptPath, tailBytes = 262144) {
  if (!transcriptPath || !existsSync6(transcriptPath)) return null;
  let fd;
  try {
    fd = openSync3(transcriptPath, "r");
    const size = fstatSync3(fd).size;
    const n = Math.min(size, tailBytes);
    const buf = Buffer.alloc(n);
    readSync3(fd, buf, 0, n, size - n);
    const re = /"model":"([^"<]+)"/g;
    let m, last = null;
    const text = buf.toString("utf8");
    while (m = re.exec(text)) last = m[1];
    return last;
  } catch {
    return null;
  } finally {
    if (fd !== void 0) closeSync3(fd);
  }
}
function loadTierRecord(sessionId) {
  const r = readJson(tierFile(sessionId));
  return r && typeof r === "object" ? r : {};
}
function saveTierRecord(sessionId, patch) {
  try {
    writeFileAtomic(tierFile(sessionId), JSON.stringify({ ...loadTierRecord(sessionId), ...patch }) + "\n");
  } catch {
  }
}
function knownTier(input) {
  const forced = process.env.OPTIMUS_TIER ?? paths.config().tier;
  if (forced === "frontier" || forced === "scaffold") return forced;
  const m = input.model;
  const id = typeof m === "string" ? m : m && typeof m === "object" ? String(m.id ?? "") : "";
  const read3 = tierOfModel(id) ?? tierOfModel(lastModel(String(input.transcript_path ?? "")));
  if (read3) return read3;
  return input.session_id && !input.agent_id ? loadTierRecord(String(input.session_id)).tier ?? null : null;
}
function defaultModelTier(home = os3.homedir()) {
  let model = process.env.ANTHROPIC_MODEL;
  if (!model) {
    try {
      model = JSON.parse(readFileSync8(path9.join(process.env.CLAUDE_CONFIG_DIR || path9.join(home, ".claude"), "settings.json"), "utf8"))?.model;
    } catch {
    }
  }
  return typeof model === "string" && model && !/^default$/i.test(model.trim()) ? tierOfModel(model) : null;
}
function tierFor(input) {
  return knownTier(input) ?? defaultModelTier() ?? "frontier";
}
var FRONTIER_RE, tierOfModel, tierFile;
var init_tier = __esm({
  "src/lib/tier.ts"() {
    "use strict";
    init_paths();
    init_atomic();
    FRONTIER_RE = /opus|fable|mythos/i;
    tierOfModel = (model) => model ? FRONTIER_RE.test(model) ? "frontier" : "scaffold" : null;
    tierFile = (sessionId) => path9.join(paths.sessionDir(sessionId), "tier.json");
  }
});

// src/kb/brief.ts
import path10 from "node:path";
function lastSessionSection(projectKey) {
  const last = readJson(path10.join(paths.projectDir(projectKey), "last-session.json"));
  if (!last) return [];
  const t = last.taskState;
  return [{ title: "Last session in this project", priority: 10, items: [
    `When: ${last.at} (session ${last.sessionId}, in ${last.cwd})`,
    `Goal: ${t.goalFirst}`,
    `Latest: ${t.goalLatest}`,
    ...t.openItems.map((o) => `Open: ${o}`),
    ...t.decisions,
    ...t.files.map((f) => `${f.path} (${f.action})`),
    ...t.pointers
  ] }];
}
function pendingQuestions(db, max = 3) {
  const rows = db.sql.prepare(`SELECT p.id, a.title AS at, b.title AS bt FROM pending_merge p JOIN note a ON a.id=p.a JOIN note b ON b.id=p.b
    WHERE p.resolved IS NULL ORDER BY p.score DESC, p.created_at, p.id LIMIT ?`).all(max);
  return rows.map((r) => `Merge "${r.at}" into "${r.bt}"? ${paths.kbCli()} concepts accept ${r.id} | ${paths.kbCli()} concepts reject ${r.id}`);
}
function fitNotes(f, cfg) {
  const out2 = [], theirs = (xs) => [...new Set(xs)].join("/");
  for (const axis of ["environment", "subject"]) {
    const want = cfg.target?.[axis], have = f.target[axis];
    if (want && have.length && !have.some((x) => normalizeName(x) === normalizeName(want))) out2.push(`your ${axis} differs: ${want} vs ${theirs(have)}`);
  }
  for (const [k, v] of Object.entries(cfg.facets ?? {})) {
    const have = f.facets[k];
    if (have && !have.includes(v)) out2.push(`your ${k} differs: ${v} vs ${theirs(have)}`);
  }
  for (const p of f.proposals) if (p.project === cfg.project_id) out2.push(`transfer ${p.state}: ${paths.kbCli()} transfer ${p.id} confirm|refute`);
  return out2;
}
function findingLine(f, cfg) {
  const a = f.attrs;
  const meta = [a.state?.[0] ?? "unverified", a.gate?.[0] && `gate ${a.gate[0]}`, a.valid_from?.[0] ?? f.updated_at.slice(0, 10), f.project && `project ${f.project}`, cfg?.domain && f.domain && f.domain !== cfg.domain && `domain ${f.domain}`, f.demoted && `expired ${a.valid_to?.[0]}`].filter(Boolean).join(", ");
  const notes = cfg ? fitNotes(f, cfg) : [];
  return `${f.title} (${meta}) [${f.id}] evidence: ${f.evidence.join("; ") || "none"}${notes.length ? ` \u2014 ${notes.join("; ")}` : ""}`;
}
function projectBrief(db, cfg, questions, limit = 9e3, today = /* @__PURE__ */ new Date(), card = {}) {
  const findings = rankFindings(db, cfg, TOP_FINDINGS, today);
  const memories = db.sql.prepare(`SELECT n.title FROM note n WHERE n.kind='evidence' AND n.project=? AND n.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM attr a WHERE a.note_id=n.id AND a.key='origin' AND a.value IN (${WRITE_ORIGINS.map(() => "?").join(",")}))
    ORDER BY n.updated_at DESC, n.id LIMIT ?`).all(cfg.project_id, ...WRITE_ORIGINS, MEMORY_TITLES).map((m) => m.title);
  const sections = [
    ...lastSessionSection(cfg.project_id),
    ...projectCard(cfg, { ...card, tier: card.tier ?? tierFor({}) }),
    { title: "Pending concept questions", priority: 8, items: questions.slice(0, 3) },
    { title: "Relevant findings", priority: 7, items: findings.map((f) => findingLine(f, cfg)) },
    // v1.5: the comparison tables themselves stay out of the start-up brief — five of them, all 0DTE and LEAPS metrics from another
    // project, filled an investment-strategy brief to its 9,000-character cap for a question about buying an index fund. One line says
    // which comparisons exist; kb_compare returns a table on demand.
    { title: "Comparisons available", priority: 6, items: comparisonPointer(db, cfg) },
    { title: "Imported memories for this project", priority: 1, items: memories.length ? [`kb_find({ project: "${cfg.project_id}", kind: "evidence", text: "\u2026" }) opens any of them`, ...memories] : [] }
  ];
  return { text: fitBrief(PREAMBLE, sections, limit).text, findings };
}
function comparisonPointer(db, cfg) {
  const names = [...new Set(comparisonSections(db, cfg).map((s) => s.title.replace(/^Comparison: /, "").replace(/ by [^ ]+$/, "")))];
  return names.length ? [`kb_compare({ concept: "<name>" }) compares approaches by facet (${Object.keys(cfg.facets ?? {}).join(", ")}) for: ${names.join(", ")}`] : [];
}
function domainFindingsBrief(db, cfg, state, withPreamble, today = /* @__PURE__ */ new Date(), limit = 9e3) {
  const findings = rankFindings(db, cfg, TOP_FINDINGS, today).filter((f) => !state.briefed.includes(f.id));
  if (!findings.length) return null;
  const text = fitBrief(withPreamble ? PREAMBLE : "", [{ title: `Relevant findings for ${cfg.domain}`, priority: 7, items: findings.map((f) => findingLine(f, cfg)) }], limit).text;
  const shown = shownIn(text, findings);
  if (!shown.length) return null;
  state.briefed.push(...shown);
  return text;
}
function aliasSpan(alias, pos) {
  const lists = alias.map((t) => pos.get(t));
  if (!alias.length || lists.some((l) => !l)) return null;
  const k = alias.length;
  if (k === 1) return [lists[0][0], lists[0][0]];
  const ev = lists.flatMap((l, i) => l.map((p) => [p, i])).sort((a, b) => a[0] - b[0]);
  const count = new Array(k).fill(0);
  let have = 0, lo = 0;
  for (let hi = 0; hi < ev.length; hi++) {
    if (count[ev[hi][1]]++ === 0) have++;
    while (ev[hi][0] - ev[lo][0] > k) {
      if (--count[ev[lo][1]] === 0) have--;
      lo++;
    }
    if (have === k) return [ev[lo][0], ev[hi][0]];
  }
  return null;
}
function recallBrief(db, cfg, rawPrompt, state, today = /* @__PURE__ */ new Date(), limit = 9e3) {
  const prompt = stripPasted(rawPrompt);
  const seq = orderedTokens(prompt);
  if (!seq.length) return null;
  const pos = /* @__PURE__ */ new Map();
  seq.forEach((t, i) => {
    const l = pos.get(t);
    if (l) l.push(i);
    else pos.set(t, [i]);
  });
  const aliases = db.sql.prepare("SELECT a.name_norm, a.concept_id, n.title FROM alias a JOIN note n ON n.id=a.concept_id AND n.deleted_at IS NULL").all();
  const spans = aliases.map((a) => {
    const toks = a.name_norm ? a.name_norm.split("-") : [];
    return { ...a, toks, span: aliasSpan(toks, pos) };
  }).filter((a) => a.span);
  const multi = spans.filter((a) => a.toks.length > 1).map((a) => ({ concept: a.concept_id, span: a.span }));
  const hits = spans.map((a) => {
    if (a.toks.length > 1) return { ...a, at: a.span[0] };
    const free = pos.get(a.toks[0]).find((p) => !multi.some((m) => m.concept !== a.concept_id && p >= m.span[0] && p <= m.span[1]));
    return { ...a, at: free ?? -1 };
  }).filter((a) => a.at >= 0).sort((a, b) => a.at - b.at || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  let concepts = /* @__PURE__ */ new Map();
  for (const h of hits) if (!concepts.has(h.concept_id)) concepts.set(h.concept_id, h.title);
  const unseen = (ids2) => ids2.filter((id) => !state.briefed.includes(id));
  let notice = "";
  if (concepts.size > NOTICE_ONLY) {
    if (!unseen(findingsAboutIn(db, [...concepts.keys()], cfg.domain)).length) return null;
    const text2 = `${concepts.size} bank concepts appear in this prompt (${[...concepts.values()].slice(0, OVERFLOW_NAMES).map(shortName).join(", ")}, \u2026); kb_find({ concept: "<name>" }) or kb_compare opens any.`;
    return text2.length <= limit ? { text: text2, overflow: true } : null;
  }
  if (concepts.size > MAX_CONCEPTS) {
    const live2 = [...concepts].filter(([id]) => unseen(findingsAboutIn(db, [id], cfg.domain)).length);
    if (live2.length > MAX_CONCEPTS) {
      notice = `${live2.length} bank concepts with findings appear in this prompt; the findings above are for the first ${MAX_CONCEPTS} named, and kb_find({ concept: "<name>" }) or kb_compare opens the others (${live2.slice(MAX_CONCEPTS, MAX_CONCEPTS + OVERFLOW_NAMES).map(([, t]) => shortName(t)).join(", ")}${live2.length > MAX_CONCEPTS + OVERFLOW_NAMES ? ", \u2026" : ""}).`;
      concepts = new Map(live2.slice(0, MAX_CONCEPTS));
    } else if (live2.length) concepts = new Map(live2);
  }
  if (notice) limit -= notice.length + 1;
  const prose = prompt.replace(/\S*[\\/]\S+/g, " ");
  const projects = db.sql.prepare("SELECT DISTINCT project FROM note WHERE kind='finding' AND project IS NOT NULL AND deleted_at IS NULL").all().map((r) => r.project).filter((p) => p !== cfg.project_id && new RegExp(`\\b${escapeRe(p)}\\b`, "i").test(prose));
  const byTitle = findingsByTitlePhrase(db, prompt, cfg.domain);
  const named = new Set(hits.map((h) => h.name_norm));
  const names = [.../* @__PURE__ */ new Set([...concepts.values(), ...projects, ...byTitle.phrases.filter((p) => !named.has(normalizeName(p))).map((p) => `"${p}"`)])];
  if (!names.length) return null;
  const fresh = [.../* @__PURE__ */ new Set([...findingsAboutIn(db, [...concepts.keys()], cfg.domain), ...findingsIn(db, projects), ...byTitle.ids])].filter((id) => !state.briefed.includes(id));
  if (!fresh.length) return null;
  const all = rankCandidates(db, loadCandidates(db, fresh), cfg, today);
  const ranked = [...all.filter((r) => r.domain === cfg.domain), ...all.filter((r) => r.domain !== cfg.domain)].slice(0, RECALL_FINDINGS);
  const heading = `Knowledge bank on ${names.slice(0, MAX_HEADING_NAMES).map(shortName).join(", ")}${names.length > MAX_HEADING_NAMES ? ", \u2026" : ""}`;
  const text = fitBrief(PREAMBLE, [{ title: heading, priority: 7, items: ranked.map((f) => findingLine(f, cfg)) }], limit).text;
  const shown = shownIn(text, ranked);
  if (!shown.length) return null;
  state.briefed.push(...shown);
  return { text: notice ? `${text}
${notice}` : text, overflow: false };
}
var TOP_FINDINGS, RECALL_FINDINGS, MEMORY_TITLES, WRITE_ORIGINS, shownIn, PASTED_RE, PASTED_OPEN_RE, stripPasted, orderedTokens, MAX_CONCEPTS, OVERFLOW_NAMES, NOTICE_ONLY, MAX_HEADING_NAMES, shortName, escapeRe;
var init_brief = __esm({
  "src/kb/brief.ts"() {
    "use strict";
    init_normalize();
    init_rank();
    init_compare();
    init_budget();
    init_atomic();
    init_paths();
    init_restore_brief();
    init_card();
    init_tier();
    TOP_FINDINGS = 6;
    RECALL_FINDINGS = 5;
    MEMORY_TITLES = 40;
    WRITE_ORIGINS = ["commit", "path", "transcript", "url"];
    shownIn = (text, findings) => findings.filter((f) => text.includes(`[${f.id}]`)).map((f) => f.id);
    PASTED_RE = /<pasted_content\s+id="([^"]+)"[^>]*>[\s\S]*?<\/pasted_content\s+id="\1"\s*>/gi;
    PASTED_OPEN_RE = /<pasted_content\s+id="[^"]+"[^>]*>[\s\S]*$/i;
    stripPasted = (prompt) => prompt.replace(PASTED_RE, " ").replace(PASTED_OPEN_RE, " ");
    orderedTokens = (text) => text.split(/\s+/).flatMap((w) => tokens(w));
    MAX_CONCEPTS = 8;
    OVERFLOW_NAMES = 6;
    NOTICE_ONLY = 24;
    MAX_HEADING_NAMES = 8;
    shortName = (s) => s.length <= 60 ? s : s.slice(0, 59) + "\u2026";
    escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
});

// src/kb/auto-register.ts
import { existsSync as existsSync7, readdirSync as readdirSync2, readFileSync as readFileSync9, writeFileSync as writeFileSync2 } from "node:fs";
import os4 from "node:os";
import path11 from "node:path";
function loadLexicon(db) {
  const domains = installedDomains(db);
  if (!domains.length) return DEFAULT_LEXICON;
  const lex = {};
  for (const d of domains) {
    const k = templateFor(db, d)?.keywords ?? [];
    lex[d] = k.length ? k : DEFAULT_LEXICON[d] ?? [];
  }
  return lex;
}
function scoreDomains(text, lex = DEFAULT_LEXICON) {
  const tokens2 = tokensOf(text), score = {};
  for (const [domain, words] of Object.entries(lex)) {
    const set = new Set(words);
    let n = 0;
    const seen = {};
    for (const t of tokens2) if (set.has(t) && (seen[t] = (seen[t] ?? 0) + 1) <= 3) n++;
    score[domain] = n;
  }
  return score;
}
function domainFromText(text, minScore, margin = 1, lex = DEFAULT_LEXICON) {
  const ranked = Object.entries(scoreDomains(text, lex)).sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  if (!top) return null;
  const need = top[0] === "tooling" ? minScore + 1 : minScore;
  if (top[1] < need || top[1] - (second?.[1] ?? 0) < margin) return null;
  const words = [...new Set(tokensOf(text).filter((t) => lex[top[0]].includes(t)))].slice(0, 4);
  return { domain: top[0], score: top[1], reason: words.join(", ") };
}
function listing(dir) {
  const out2 = [];
  const walk = (d, rel, depth) => {
    let entries = [];
    try {
      entries = readdirSync2(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out2.length >= 400) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      out2.push(e.isDirectory() ? `${r}/` : r);
      if (e.isDirectory() && depth < 2 && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(path11.join(d, e.name), r, depth + 1);
    }
  };
  walk(dir, "", 1);
  return out2;
}
function inferDomain(cwd, lex = DEFAULT_LEXICON) {
  const files = listing(cwd), names = files.map((f) => f.toLowerCase()), has = (re) => names.some((n) => re.test(n));
  const pkg = read(path11.join(cwd, "package.json")), cargo = read(path11.join(cwd, "Cargo.toml")), py = read(path11.join(cwd, "pyproject.toml")) + read(path11.join(cwd, "requirements.txt"));
  if (has(/\.xcodeproj\/$|\.xcworkspace\/$|^package\.swift$|^pubspec\.yaml$|\.swift$/)) return { domain: "ios", confidence: "high", reason: "Swift, Xcode or Flutter files" };
  if (/"@gen\//.test(pkg) || /\bgenie\b|\bgen-sdk\b/.test(cargo) || has(/^gen\.toml$|^genie\.toml$/)) return { domain: "gen-l1", confidence: "high", reason: "Gen SDK or genie crate" };
  if (has(/^anchor\.toml$|^programs\/$|^surfpool\.yaml$|^txtx\.yml$/) || /@solana\/|@coral-xyz\/anchor|@metaplex|@raydium|@jup-ag|@pinocchio/.test(pkg) || /solana-program|anchor-lang|pinocchio|spl-token/.test(cargo)) return { domain: "solana", confidence: "high", reason: "Solana program or SDK dependencies" };
  if (has(/^backtests?\/$|^strategies\/$|^signals\/$|^backtest\.py$/) || /databento|ib_insync|ibapi|alpaca|thetadata|ccxt|backtrader|vectorbt|yfinance|polygon|quantstats|zipline|schwab|tastytrade|tradingview/.test(py + pkg)) return { domain: "trading", confidence: "high", reason: "market-data or broker dependencies" };
  const byName = domainFromText(path11.basename(cwd).replace(/[-_.]+/g, " "), 1, 1, lex);
  if (byName) return { domain: byName.domain, confidence: "low", reason: `folder name suggests ${byName.domain} (${byName.reason})` };
  return { domain: "tooling", confidence: "low", reason: files.length ? "no chain, mobile or market signals" : "empty folder" };
}
function findConfig(cwd) {
  let dir = path11.resolve(cwd), file = "";
  for (let i = 0; i < 8; i++) {
    const f = path11.join(dir, ".kb.json");
    if (existsSync7(f)) {
      file = f;
      break;
    }
    const up = path11.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  if (!file) return null;
  try {
    return { file, cfg: JSON.parse(readFileSync9(file, "utf8")) };
  } catch {
    return null;
  }
}
function settleFromPrompt(cwd, prompt, lex = DEFAULT_LEXICON) {
  const found = findConfig(cwd);
  if (!found) return null;
  const { file, cfg } = found;
  if (!cfg.auto || cfg.auto.confidence !== "low" || !cfg.domain) return null;
  const guess = domainFromText(prompt, 3, 2, lex);
  if (!guess) return null;
  const previous = cfg.domain;
  if (guess.domain === previous) {
    if (cfg.auto.confidence === "low") {
      cfg.auto = { ...cfg.auto, confidence: "medium", reason: `confirmed by a prompt (${guess.reason})` };
      writeFileSync2(file, JSON.stringify(cfg, null, 2) + "\n");
    }
    return null;
  }
  cfg.domain = guess.domain;
  cfg.auto = { ...cfg.auto, confidence: "medium", reason: `a prompt mentions ${guess.reason}` };
  writeFileSync2(file, JSON.stringify(cfg, null, 2) + "\n");
  log("info", "domain settled from prompt", { file, previous, domain: guess.domain, reason: guess.reason });
  return { file, project_id: String(cfg.project_id ?? ""), domain: guess.domain, previous, reason: guess.reason };
}
function needsDecision(cwd, prompt, lex = DEFAULT_LEXICON) {
  const found = findConfig(cwd);
  if (!found) return null;
  const { file, cfg } = found;
  if (!cfg.auto || cfg.auto.confidence !== "low" || !cfg.domain || cfg.auto.decided) return null;
  if (tokensOf(prompt).length < MIN_DECISION_WORDS) return null;
  cfg.auto = { ...cfg.auto, decided: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) };
  writeFileSync2(file, JSON.stringify(cfg, null, 2) + "\n");
  log("info", "domain decision asked", { file, domain: cfg.domain });
  return { file, project_id: String(cfg.project_id ?? ""), domain: cfg.domain, known: knownDomains(lex) };
}
function looksLikeProject(cwd) {
  let entries = [];
  try {
    entries = readdirSync2(cwd);
  } catch {
    return false;
  }
  const repos = entries.filter((e) => existsSync7(path11.join(cwd, e, ".git"))).length;
  if (repos >= 2) return false;
  return existsSync7(path11.join(cwd, ".git")) || MANIFESTS.some((m) => existsSync7(path11.join(cwd, m))) || entries.some((e) => e.endsWith(".xcodeproj")) || entries.length <= 8;
}
function autoRegister(cwd, home = os4.homedir(), lex = DEFAULT_LEXICON) {
  if (!cwd) return null;
  const dir = canonical(cwd);
  if (!existsSync7(dir)) return null;
  const rel = path11.relative(canonical(home), dir);
  if (!rel || rel === ".." || rel.startsWith(".." + path11.sep) || path11.isAbsolute(rel)) return null;
  if (rel.split(path11.sep).some((s) => s.startsWith(".") || SKIP_DIRS.has(s))) return null;
  if (WORKSPACE_ROOTS.includes(rel)) return null;
  if (kbJsonAbove(dir)) return null;
  if (!looksLikeProject(dir)) return null;
  const { domain, confidence, reason } = inferDomain(dir, lex);
  const project_id = path11.basename(dir).toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  const file = path11.join(dir, ".kb.json");
  writeFileSync2(file, JSON.stringify({ project_id, domain, auto: { registered: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10), confidence, reason } }, null, 2) + "\n");
  log("info", "auto-registered project", { file, domain, confidence, reason });
  return { file, project_id, domain, confidence, reason };
}
var DEFAULT_LEXICON, knownDomains, tokensOf, WORKSPACE_ROOTS, SKIP_DIRS, MANIFESTS, read, settledLine, MIN_DECISION_WORDS, decisionLine, kbJsonAbove, autoLine;
var init_auto_register = __esm({
  "src/kb/auto-register.ts"() {
    "use strict";
    init_templates();
    init_log();
    init_paths();
    DEFAULT_LEXICON = {
      trading: ["trade", "trading", "trader", "momentum", "crypto", "options", "0dte", "backtest", "backtests", "backtesting", "quant", "strategy", "strategies", "perp", "perps", "futures", "alpha", "signal", "signals", "sniper", "arb", "arbitrage", "orderbook", "portfolio", "sharpe", "drawdown", "broker", "exchange", "binance", "bybit", "hyperliquid", "coinbase", "spy", "spx", "btc", "eth", "ohlc", "candles", "pnl", "leaps", "iron", "condor", "straddle"],
      solana: ["solana", "sol", "anchor", "spl", "nft", "nfts", "mint", "minter", "candy", "token", "tokens", "pump", "raydium", "jupiter", "dex", "amm", "stake", "staking", "airdrop", "wallet", "program", "programs", "pda", "lamports", "devnet", "metaplex", "pinocchio", "surfpool"],
      "gen-l1": ["gen", "genie", "gen-l1", "clob", "genibook", "geniswap", "activation", "activations", "gvm"],
      ios: ["ios", "swift", "swiftui", "iphone", "ipad", "macos", "xcode", "testflight", "watchos", "flutter", "appstore"],
      tooling: ["cli", "tool", "tools", "plugin", "plugins", "agent", "agents", "mcp", "script", "scripts", "memory", "docs", "site", "website", "server", "api", "pipeline", "hook", "hooks", "extension", "dashboard", "scraper", "skill", "skills"]
    };
    knownDomains = (lex = DEFAULT_LEXICON) => Object.keys(lex).sort((a, b) => a === "tooling" ? 1 : b === "tooling" ? -1 : a.localeCompare(b));
    tokensOf = (text) => text.toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
    WORKSPACE_ROOTS = ["projects", "Desktop", "Documents", "Downloads", "src", "code", "work", "github"];
    SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", ".git", "target", "dist", "build", ".next", "vendor", "Pods", "AppData", "Library"]);
    MANIFESTS = ["package.json", "Cargo.toml", "pyproject.toml", "requirements.txt", "go.mod", "Package.swift", "pubspec.yaml", "Anchor.toml"];
    read = (p) => {
      try {
        return readFileSync9(p, "utf8");
      } catch {
        return "";
      }
    };
    settledLine = (s) => `Project domain changed from \`${s.previous}\` to \`${s.domain}\` because this prompt mentions ${s.reason}; the brief below is for ${s.domain}. Say "this is a <domain> project" to override.`;
    MIN_DECISION_WORDS = 12;
    decisionLine = (d, tier = "scaffold") => tier === "frontier" ? `This folder is filed under \`${d.domain}\` in the knowledge bank at low confidence (a guess from the folder's contents), and this prompt did not settle it. \`${paths.kbCli()} project init --domain <d>\` run here changes the domain; the known domains are ${d.known.join(", ")}. \`${paths.kbCli()} domain new <name> --facets a,b,c --gates g1,g2,g3 --keywords w1,w2,w3 --environment <where it runs> --subject <what it acts on>\` creates a domain, installs its template in the bank and files this folder under it. After a change the next prompt's brief carries that domain's findings; kb_brief({ project: "${d.project_id}" }) returns them at once. This note appears once per folder.` : `This folder was filed under \`${d.domain}\` by a guess (low confidence) and this prompt did not settle it. Decide now from the prompt alone, and do not ask the user unless the work is plainly a new kind of project. (1) Ordinary software \u2014 scripts, sites, services, libraries, tools, docs \u2014 is \`tooling\`: leave it and say nothing. (2) If it is one of ${d.known.filter((k) => k !== "tooling").join(", ")}, run \`${paths.kbCli()} project init --domain <d>\` here and say so; your next prompt's brief then carries that domain's findings, or call kb_brief({ project: "${d.project_id}" }) for them now. (3) Only if none of those describes the work (a console game, hardware, a research paper\u2026), propose a domain to the user with one AskUserQuestion \u2014 a short lowercase name, 4\u20136 facets (the axes an approach varies on; single snake_case words), 4\u20136 gates (the stages evidence passes through, weakest first) and 5\u201310 single-word keywords a prompt about such work contains \u2014 and on a yes run from this folder: ${paths.kbCli()} domain new <name> --facets a,b,c --gates g1,g2,g3 --keywords w1,w2,w3 --environment <where it runs> --subject <what it acts on>. It writes the template into the bank, installs it and files this folder under it.`;
    kbJsonAbove = (dir) => {
      let d = dir;
      for (let i = 0; i < 8; i++) {
        if (existsSync7(path11.join(d, ".kb.json"))) return true;
        const up = path11.dirname(d);
        if (up === d) break;
        d = up;
      }
      return false;
    };
    autoLine = (a, known = knownDomains(), tier = "scaffold") => tier === "frontier" ? `This folder was registered in the knowledge bank automatically: project \`${a.project_id}\`, domain \`${a.domain}\` (${a.confidence} confidence: ${a.reason}).${a.confidence === "low" ? ` \`${paths.kbCli()} project init --domain <d>\` changes the domain and \`domain new\` creates one; the known domains are ${known.join(", ")}. A first prompt that clearly names another domain also changes it.` : ""} The registration is the file \`.kb.json\` in this folder.` : `This folder was registered in the knowledge bank automatically: project \`${a.project_id}\`, domain \`${a.domain}\` (${a.confidence} confidence: ${a.reason}).${a.confidence === "low" ? ` If the work turns out to be ${known.filter((d) => d !== a.domain).join(", ")}, run \`${paths.kbCli()} project init --domain <d>\` here and say so; the first prompt usually settles it on its own.` : ""} The file is \`.kb.json\`; commit it when you commit.`;
  }
});

// src/hooks/session-start.ts
var session_start_exports = {};
__export(session_start_exports, {
  buildStartupBrief: () => buildStartupBrief,
  handler: () => handler,
  sessionStart: () => sessionStart,
  tierCorrection: () => tierCorrection
});
import path12 from "node:path";
import { existsSync as existsSync8 } from "node:fs";
function lexicon() {
  try {
    const db = openDb();
    try {
      return loadLexicon(db);
    } finally {
      db.sql.close();
    }
  } catch (e) {
    log("warn", "bank unavailable; built-in domain lexicon", String(e));
    return DEFAULT_LEXICON;
  }
}
function buildStartupBrief(cwd, sessionId = "unknown", auto = null, lex = DEFAULT_LEXICON, tier = tierFor({})) {
  const cfg = loadProjectConfig(cwd), line = auto ? autoLine(auto, knownDomains(lex), tier) : "";
  const text = startupText(cwd, sessionId, cfg, tier, line ? 9e3 - line.length - 2 : 9e3);
  return line ? `${line}

${text}` : text;
}
function startupText(cwd, sessionId, cfg, tier, limit) {
  const projectKey = paths.projectKey(cwd);
  if (cfg) {
    try {
      const state = loadState(sessionId), db = openDb();
      try {
        const { text, findings } = projectBrief(db, cfg, state.briefed.includes(QUESTIONS_SHOWN) ? [] : pendingQuestions(db, 3), limit, /* @__PURE__ */ new Date(), { tier, sessionId, projectKey, cwd });
        state.briefed = [.../* @__PURE__ */ new Set([...state.briefed, QUESTIONS_SHOWN, ...findings.filter((f) => text.includes(`[${f.id}]`)).map((f) => f.id)])];
        state.domainBriefed = cfg.auto?.confidence !== "low" ? cfg.domain : "";
        saveState(sessionId, state);
        return text;
      } finally {
        db.sql.close();
      }
    } catch (e) {
      log("warn", "bank brief failed; phase-1 brief only", String(e));
    }
  }
  const hint = cfg ? "The knowledge bank did not answer (see hooks.log)." : `No .kb.json here; ${paths.kbCli()} project init --domain <d> registers this repo.`;
  const name = path12.basename(cwd) || "this project";
  if (tier === "scaffold") {
    const card = `Project memory active for ${name}. Large tool outputs are offloaded; recall(id) reopens them exactly. ${hint}`;
    const facts = freehandSelected({ cwd }) ? [{ title: RUNTIME_FACTS_TITLE, priority: 9, items: runtimeFacts({ sessionId, projectKey, bank: !!cfg, cwd }) }] : [];
    return fitBrief(PREAMBLE, [...lastSessionSection(projectKey), { title: "Project", priority: 9, items: [card] }, ...facts], limit).text;
  }
  return fitBrief(PREAMBLE, [
    ...lastSessionSection(projectKey),
    { title: "Project", priority: 9, items: [`Project memory active for ${name}. ${hint}`] },
    { title: RUNTIME_FACTS_TITLE, priority: 9, items: runtimeFacts({ sessionId, projectKey, bank: !!cfg }) }
  ], limit).text;
}
async function sessionStart(input) {
  if (input.agent_id) return void 0;
  const source = String(input.source ?? ""), sessionId = String(input.session_id ?? "unknown"), cwd = String(input.cwd ?? "");
  if (source === "startup" || source === "clear") {
    let auto = null;
    const lex = lexicon();
    try {
      auto = autoRegister(cwd, void 0, lex);
    } catch (e) {
      log("warn", "auto-register failed", String(e));
    }
    const known = knownTier(input), tier = known ?? defaultModelTier() ?? "frontier";
    saveTierRecord(sessionId, { ...known ? { tier: known } : {}, shown: tier, guessed: !known, ...auto && !known ? { auto } : {} });
    return out(buildStartupBrief(cwd, sessionId, auto, lex, tier));
  }
  const tp = String(input.transcript_path ?? "");
  if (source === "resume" || source === "fork") return continuedNotesLine(cwd, sessionId, tp, tierFor(input));
  if (source !== "compact") return void 0;
  const ts = loadTaskState(sessionId, tp), projectKey = paths.projectKey(cwd);
  let notes = null;
  try {
    notes = resolveNotes(projectKey, sessionId, tp);
  } catch (e) {
    log("warn", "notes not read", String(e));
  }
  return out(buildRestoreBrief(ts, { tier: tierFor(input), sessionId, notes, notesPath: paths.display(paths.notesFile(projectKey, sessionId)), pointers: ts ? [] : recallPointers(loadState(sessionId)) }));
}
function continuedNotesLine(cwd, sessionId, transcriptPath, tier) {
  try {
    const projectKey = paths.projectKey(cwd), file = paths.notesFile(projectKey, sessionId);
    if (existsSync8(file)) return void 0;
    const from = predecessorOf(transcriptPath, sessionId);
    if (!from) return void 0;
    const notes = resolveNotes(projectKey, sessionId, transcriptPath);
    if (!notes && tier !== "frontier") return void 0;
    log("info", "notes path for a continued session", { sessionId, from, copied: !!notes });
    return out(`This session continues session ${from.slice(0, 8)} under a new id, and the notes file goes by session id: this session's is \`${paths.display(file)}\`.${notes ? ` The notes written under the earlier id (${notes.text.length.toLocaleString("en-US")} chars) were copied into it.` : ""} The first ${NOTES_CAP.toLocaleString("en-US")} chars of that file return verbatim after a compaction.`);
  } catch (e) {
    log("warn", "continued-session notes line failed", String(e));
    return void 0;
  }
}
function tierCorrection(cwd, sessionId, tier, limit, lex = DEFAULT_LEXICON) {
  const rec = loadTierRecord(sessionId);
  if (rec.tier !== tier) saveTierRecord(sessionId, { tier });
  if (!rec.guessed || !rec.shown) return "";
  if (rec.shown === tier) {
    saveTierRecord(sessionId, { guessed: false });
    return "";
  }
  const cfg = loadProjectConfig(cwd), projectKey = paths.projectKey(cwd), name = path12.basename(cwd) || "this project";
  const hint = `No .kb.json here; ${paths.kbCli()} project init --domain <d> registers this repo.`;
  const sections = cfg ? projectCard(cfg, { tier, sessionId, projectKey, cwd }) : tier === "scaffold" ? [{ title: "Project", items: [`Project memory active for ${name}. Large tool outputs are offloaded; recall(id) reopens them exactly. ${hint}`] }] : [{ title: "Project", items: [`Project memory active for ${name}. ${hint}`] }, { title: RUNTIME_FACTS_TITLE, items: runtimeFacts({ sessionId, projectKey, bank: false, cwd }) }];
  const line = rec.auto ? `${autoLine(rec.auto, knownDomains(lex), tier)}

` : "";
  const text = `${line}The start-up brief was written before this session's model was known; the project card for this model:
${renderSections(sections)}`;
  if (text.length > limit) return "";
  saveTierRecord(sessionId, { shown: tier, guessed: false });
  log("info", "project card re-issued for the session tier", { sessionId, tier });
  return text;
}
var out, QUESTIONS_SHOWN, renderSections, handler;
var init_session_start = __esm({
  "src/hooks/session-start.ts"() {
    "use strict";
    init_paths();
    init_budget();
    init_log();
    init_session_state();
    init_task_state();
    init_restore_brief();
    init_db();
    init_project();
    init_brief();
    init_card();
    init_tier();
    init_auto_register();
    out = (additionalContext) => ({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } });
    QUESTIONS_SHOWN = "concept-questions";
    renderSections = (sections) => sections.map((s) => `## ${s.title}
${s.items.map((i) => `- ${i}`).join("\n")}`).join("\n");
    handler = sessionStart;
  }
});

// src/log/db.ts
import { chmodSync as chmodSync3, closeSync as closeSync4, existsSync as existsSync9, openSync as openSync4 } from "node:fs";
function openLogDbReadOnly(file = paths.logDb()) {
  if (!existsSync9(file)) return null;
  const sql = new (loadSqlite()).DatabaseSync(file, { readOnly: true });
  sql.exec("PRAGMA busy_timeout=5000;");
  return sql;
}
function indexedBlobIds(id16s) {
  const out2 = /* @__PURE__ */ new Set();
  if (!id16s.length) return out2;
  let db = null;
  try {
    db = openLogDbReadOnly();
    if (!db) return out2;
    const q = db.prepare("SELECT 1 FROM events WHERE blob_id=? AND src='blob' LIMIT 1");
    for (const id of id16s) if (q.get(id)) out2.add(id);
  } catch {
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
  return out2;
}
var init_db2 = __esm({
  "src/log/db.ts"() {
    "use strict";
    init_paths();
    init_db();
  }
});

// src/offload/blobs.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync10, readFileSync as readFileSync10, appendFileSync as appendFileSync2, readdirSync as readdirSync3, statSync as statSync4, unlinkSync as unlinkSync2 } from "node:fs";
import path13 from "node:path";
function storeBlob(text, meta) {
  const id = createHash2("sha256").update(text, "utf8").digest("hex");
  const file = path13.join(paths.blobsDir(), id);
  const created = !existsSync10(file);
  const lines = text.split("\n").length;
  if (created) {
    writeFileAtomic(file, text);
    const m = { id, tool: meta.tool, chars: text.length, lines, head: text.slice(0, 96).replace(/\s+/g, " "), sessionId: meta.sessionId, createdAt: (/* @__PURE__ */ new Date()).toISOString(), command: meta.command === void 0 ? void 0 : redactSensitive(meta.command).text.slice(0, 120) };
    appendFileSync2(path13.join(paths.blobsDir(), "index.jsonl"), JSON.stringify(m) + "\n", "utf8");
  }
  return { id, id16: id.slice(0, 16), created, chars: text.length, lines };
}
function gcBlobs(maxAgeDays = 30, maxBytes = 500 * 1024 * 1024, opts = {}) {
  const dir = paths.blobsDir();
  const now = Date.now();
  const gone = /* @__PURE__ */ new Set();
  const minAge = (opts.minAgeHours ?? 24) * 36e5;
  const files = readdirSync3(dir).filter((f) => f.length === 64).map((f) => ({ f, st: statSync4(path13.join(dir, f)) }));
  const young = (st) => now - st.mtimeMs <= minAge, expired2 = (st) => now - st.mtimeMs > maxAgeDays * 864e5;
  const inLog = (opts.indexed ?? indexedBlobIds)(files.filter(({ st }) => !young(st) && !expired2(st)).map(({ f }) => f.slice(0, 16)));
  const kept = files.filter(({ f, st }) => {
    if (young(st) || !(expired2(st) || inLog.has(f.slice(0, 16)))) return true;
    unlinkSync2(path13.join(dir, f));
    gone.add(f);
    return false;
  });
  let total = kept.reduce((n, x) => n + x.st.size, 0);
  for (const { f, st } of kept.sort((a, b) => a.st.mtimeMs - b.st.mtimeMs)) {
    if (total <= maxBytes) break;
    unlinkSync2(path13.join(dir, f));
    total -= st.size;
    gone.add(f);
  }
  const index = path13.join(dir, "index.jsonl");
  if (gone.size && existsSync10(index)) writeFileAtomic(index, readFileSync10(index, "utf8").split("\n").filter((l) => l && !gone.has(/"id":"([0-9a-f]{64})"/.exec(l)?.[1] ?? "")).map((l) => l + "\n").join(""));
  return { removed: gone.size };
}
var init_blobs = __esm({
  "src/offload/blobs.ts"() {
    "use strict";
    init_paths();
    init_atomic();
    init_redaction();
    init_db2();
  }
});

// src/lib/kb-sync.ts
import { existsSync as existsSync11 } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import path14 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
function kbJs() {
  const here = path14.dirname(fileURLToPath2(import.meta.url));
  return [path14.join(here, "kb.js"), path14.join(here, "..", "..", "dist", "kb.js")].find(existsSync11);
}
function bankDirty() {
  const bank = paths.bankDir();
  if (!existsSync11(path14.join(bank, ".git"))) return false;
  const r = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: bank, encoding: "utf8", timeout: 1e4, windowsHide: true });
  return r.status === 0 && r.stdout.trim().length > 0;
}
function spawnKbSync() {
  if (!existsSync11(path14.join(paths.bankDir(), ".git"))) return;
  const kb = kbJs();
  if (!kb) {
    log("warn", "kb sync not spawned: dist/kb.js not found");
    return;
  }
  spawn(process.execPath, [kb, "sync", "--quiet", "--wait"], { detached: true, stdio: "ignore", windowsHide: true }).on("error", (e) => log("error", "kb sync spawn failed", String(e))).unref();
}
var init_kb_sync = __esm({
  "src/lib/kb-sync.ts"() {
    "use strict";
    init_paths();
    init_log();
  }
});

// src/lib/log-index.ts
import { existsSync as existsSync12 } from "node:fs";
import { spawn as spawn2 } from "node:child_process";
import path15 from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";
function kbJs2() {
  const here = path15.dirname(fileURLToPath3(import.meta.url));
  return [path15.join(here, "kb.js"), path15.join(here, "..", "..", "dist", "kb.js")].find(existsSync12);
}
function spawnLogIndex(args = ["--here"]) {
  const kb = kbJs2();
  if (!kb) {
    log("warn", "log index not spawned: dist/kb.js not found");
    return;
  }
  spawn2(process.execPath, [kb, "log", "index", "--quiet", ...args], { detached: true, stdio: "ignore", windowsHide: true }).on("error", (e) => log("error", "log index spawn failed", String(e))).unref();
}
var init_log_index = __esm({
  "src/lib/log-index.ts"() {
    "use strict";
    init_log();
  }
});

// src/hooks/session-sync.ts
var session_sync_exports = {};
__export(session_sync_exports, {
  handler: () => handler2,
  sessionSync: () => sessionSync
});
async function sessionSync(_input) {
  spawnKbSync();
  spawnLogIndex(["--all"]);
  log("info", "blob gc", gcBlobs());
  return void 0;
}
var handler2;
var init_session_sync = __esm({
  "src/hooks/session-sync.ts"() {
    "use strict";
    init_blobs();
    init_kb_sync();
    init_log_index();
    init_log();
    handler2 = sessionSync;
  }
});

// src/compaction/drafts.ts
import path16 from "node:path";
import { existsSync as existsSync13, readFileSync as readFileSync11 } from "node:fs";
function buildDrafts(cfg, ts, transcriptPath, today = /* @__PURE__ */ new Date(), sessionId) {
  const day = today.toISOString().slice(0, 10);
  const files = ts.files.map((f) => f.path).filter((p) => existsSync13(p)).slice(-3);
  const evidence = [...transcriptPath && existsSync13(transcriptPath) ? [{ kind: "transcript", ref: transcriptRef(sessionId || sessionOfTranscript(transcriptPath)) }] : [], ...files.map((ref) => ({ kind: "path", ref }))];
  const seen = /* @__PURE__ */ new Set();
  const records = [];
  for (const line of ts.exactValues) {
    const title = line.replace(/\*\*/g, "").replace(/[.;:,]+$/, "").trim();
    if (title.length < 24 || !isClaim(title)) continue;
    const k = norm(title);
    if (seen.has(k)) continue;
    seen.add(k);
    records.push({ kind: "finding", title: shortTitle(title), body: `## Claim
${title}

## Evidence
Drafted by optimus from the session transcript on ${day}; the numbers are as the session stated them, not re-measured. Edit the title into a claim, add a gate, or delete this record before running kb write.`, attrs: { state: "observed", valid_from: day }, evidence });
    if (records.length >= MAX_DRAFTS) break;
  }
  return { defaults: { domain: cfg.domain, project: cfg.project_id }, records };
}
function writeDrafts(projectKey, spec) {
  const file = draftsFile(projectKey), prev = readDrafts(file);
  const seen = /* @__PURE__ */ new Set();
  const pending = [], written = [];
  for (const r of [...prev.filter((p) => p.written), ...spec.records, ...prev.filter((p) => !p.written)]) {
    const k = norm(r.title);
    if (seen.has(k)) continue;
    seen.add(k);
    if (r.written) {
      if (written.length < MAX_WRITTEN) written.push(r);
    } else if (pending.length < MAX_FILE) pending.push(r);
  }
  if (!pending.length && !written.length) return void 0;
  writeFileAtomic(file, JSON.stringify({ ...spec, records: [...pending, ...written] }, null, 2) + "\n");
  return pending.length ? { file, count: pending.length } : void 0;
}
var MAX_DRAFTS, norm, MEASURE_RE, NARRATION_RE, isClaim, transcriptRef, sessionOfTranscript, shortTitle, draftsFile, MAX_FILE, MAX_WRITTEN, readDrafts, draftKey, existingDraftKeys, writtenDraftKeys;
var init_drafts = __esm({
  "src/compaction/drafts.ts"() {
    "use strict";
    init_paths();
    init_atomic();
    MAX_DRAFTS = 8;
    norm = (s) => s.toLowerCase().replace(/[^a-z0-9%$.]+/g, " ").trim().slice(0, 100);
    MEASURE_RE = /%|\$\d|[+−-]\d+\.\d+|\b\d+(?:\.\d+)?\s?(?:x|times|fold|ms|s|K|M|GB|MB|KB|tokens|bps|fills|trades|days|years|bars|tests|passes|failures|errors|warnings|files|lines|rows|runs|samples|requests)\b|\b[a-z]+_(?:ms|us|ns|s|secs?|bytes|kb|mb|gb|pct|bps|count)\b:?\s*\d|\b(?:a year|per year|sharpe|drawdown|win rate|pnl|p50|p90|p99|latency|throughput|hit rate|accuracy|error rate|correlation|compute units|cu)\b/i;
    NARRATION_RE = /\b(?:I'll|I'm|I've|I'd|we'll|we're|let me|let's|pushed|committed|watcher|re-armed|next:|now|verifying|checking|looks (?:right|good|fine|correct)|one (?:\w+ )?(?:problem|issue)|you(?:r|'d|'re|'ll|'ve)?|today|yesterday|tomorrow|tonight|this (?:week|month|morning|afternoon)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|meanwhile|loading|waiting|in the background|(?:is|are|still) running)\b|^(?:I|we|say|still|then|next)\b|\?/i;
    isClaim = (line) => MEASURE_RE.test(line) && !NARRATION_RE.test(line);
    transcriptRef = (sessionId) => `log:${process.env.OPTIMUS_DEVICE ?? paths.config().deviceId ?? defaultDeviceId()}/${sessionId}`;
    sessionOfTranscript = (p) => {
      const parts = p.split(/[\\/]/), i = parts.lastIndexOf("subagents");
      return i > 0 ? parts[i - 1] : path16.basename(p).replace(/\.jsonl$/, "");
    };
    shortTitle = (s) => s.length <= 120 ? s : s.slice(0, 120).replace(/\s+\S*$/, "") + "\u2026";
    draftsFile = (projectKey) => path16.join(paths.projectDir(projectKey), "draft-findings.json");
    MAX_FILE = 20;
    MAX_WRITTEN = 40;
    readDrafts = (file) => {
      try {
        return existsSync13(file) ? JSON.parse(readFileSync11(file, "utf8")).records ?? [] : [];
      } catch {
        return [];
      }
    };
    draftKey = norm;
    existingDraftKeys = (projectKey) => new Set(readDrafts(draftsFile(projectKey)).map((r) => norm(r.title)));
    writtenDraftKeys = (projectKey) => new Set(readDrafts(draftsFile(projectKey)).filter((r) => r.written).map((r) => norm(r.title)));
  }
});

// src/lib/pending-ask.ts
import { existsSync as existsSync14, readFileSync as readFileSync12, rmSync as rmSync2 } from "node:fs";
function stopAskMode(input) {
  const m = paths.config().stopAsk;
  return m === "block" || m === "defer" || m === "off" ? m : tierFor(input) === "frontier" ? "defer" : "block";
}
function read2(projectKey) {
  try {
    const p = JSON.parse(readFileSync12(paths.pendingAskFile(projectKey), "utf8"));
    return p && Array.isArray(p.candidates) ? { at: String(p.at ?? ""), sessionId: String(p.sessionId ?? ""), candidates: p.candidates.filter((c) => typeof c === "string" && !!c.trim()) } : null;
  } catch {
    return null;
  }
}
function deferAsk(projectKey, sessionId, candidates, at = (/* @__PURE__ */ new Date()).toISOString()) {
  const all = dedupe([...candidates, ...read2(projectKey)?.candidates ?? []]).slice(0, MAX_PENDING);
  if (!all.length) return 0;
  writeFileAtomic(paths.pendingAskFile(projectKey), JSON.stringify({ at, sessionId, candidates: all }) + "\n");
  return all.length;
}
function takePendingAsk(projectKey, cfg, limit = 9e3) {
  const file = paths.pendingAskFile(projectKey);
  if (!existsSync14(file)) return null;
  const written = writtenDraftKeys(projectKey);
  const lines = dedupe(read2(projectKey)?.candidates ?? []).filter((c) => !written.has(draftKey(c))).map((c) => `- ${c}`);
  if (!lines.length) {
    rmSync2(file, { force: true });
    return null;
  }
  const head = `## Stated last turn, not in the bank
The bank is the only copy of a result that reaches the other machines; kb_write({ kind: "finding", \u2026 domain: "${cfg.domain}", project: "${cfg.project_id}" }) stores one. Candidates the plugin's filter picked from the last turn:`;
  const text = () => [head, ...lines].join("\n");
  while (lines.length && text().length > limit) lines.pop();
  if (!lines.length) return null;
  rmSync2(file, { force: true });
  return text();
}
var MAX_PENDING, dedupe;
var init_pending_ask = __esm({
  "src/lib/pending-ask.ts"() {
    "use strict";
    init_paths();
    init_atomic();
    init_tier();
    init_drafts();
    MAX_PENDING = 12;
    dedupe = (xs) => {
      const seen = /* @__PURE__ */ new Set();
      return xs.filter((x) => {
        const k = draftKey(x);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    };
  }
});

// src/hooks/user-prompt.ts
var user_prompt_exports = {};
__export(user_prompt_exports, {
  handler: () => handler3,
  userPrompt: () => userPrompt
});
async function userPrompt(input) {
  const typed = String(input.prompt ?? ""), cwd = String(input.cwd ?? "");
  if (!typed.trim() || HARNESS_RE.test(typed)) return void 0;
  const known = input.agent_id ? null : knownTier(input);
  let correction = "";
  if (known) {
    try {
      correction = tierCorrection(cwd, String(input.session_id ?? "unknown"), known, LIMIT);
    } catch (e) {
      log("warn", "tier correction failed", String(e));
    }
  }
  const ctx = (text2) => ({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text2 } });
  if (!loadProjectConfig(cwd)) return correction ? ctx(correction) : void 0;
  const prompt = stripPasted(typed);
  let db = null, lex = DEFAULT_LEXICON;
  try {
    db = openDb();
    lex = loadLexicon(db);
  } catch (e) {
    log("warn", "bank unavailable; built-in domain lexicon", String(e));
  }
  let head = "";
  if (!input.agent_id) {
    try {
      const s = settleFromPrompt(cwd, prompt, lex);
      if (s) head = settledLine(s);
      else if (known) {
        const d = needsDecision(cwd, prompt, lex);
        if (d) head = decisionLine(d, known);
      }
    } catch (e) {
      log("warn", "settle from prompt failed", String(e));
    }
  }
  const cfg = loadProjectConfig(cwd);
  if (!cfg) {
    db?.sql.close();
    return void 0;
  }
  const sessionId = String(input.session_id ?? "unknown"), agentId = input.agent_id ? String(input.agent_id) : "main";
  const state = loadState(sessionId, agentId);
  const parts = [];
  let left = LIMIT;
  const add = (s) => {
    parts.push(s);
    left -= s.length + SEP.length;
  };
  if (head) add(head);
  if (correction) add(correction);
  let text = null;
  try {
    if (!db) throw new Error("bank unavailable");
    const recall = recallBrief(db, cfg, prompt, state, /* @__PURE__ */ new Date(), left);
    if (recall) {
      add(recall.text);
      if (!recall.overflow) text = recall.text;
    }
    if (!input.agent_id && cfg.auto?.confidence !== "low" && state.domainBriefed !== void 0 && state.domainBriefed !== cfg.domain) {
      const extra = domainFindingsBrief(db, cfg, state, !text, /* @__PURE__ */ new Date(), left);
      state.domainBriefed = cfg.domain;
      if (extra) {
        add(extra);
        text = text ? `${text}${SEP}${extra}` : extra;
        log("info", "domain findings briefed", { project: cfg.project_id, domain: cfg.domain });
      }
    }
    if (text) state.lastBrief = text;
    try {
      saveState(sessionId, state, agentId);
    } catch (e) {
      log("warn", "session state not saved", String(e));
    }
  } catch (e) {
    log("warn", "recall brief failed; injecting the cached brief", String(e));
    if (state.lastBrief) add(state.lastBrief);
  } finally {
    db?.sql.close();
  }
  if (!input.agent_id) {
    try {
      const ask = takePendingAsk(paths.projectKey(cwd), cfg, left);
      if (ask) {
        add(ask);
        log("info", "deferred ask shown", { project: cfg.project_id });
      }
    } catch (e) {
      log("warn", "deferred ask failed", String(e));
    }
  }
  let out2 = parts.join(SEP).trim();
  if (out2.length > LIMIT) {
    log("warn", "prompt hook output over the cap; cut", { chars: out2.length });
    out2 = `${charSafePrefix(out2, LIMIT - 20)}
[brief truncated]`;
  }
  return out2 ? ctx(out2) : void 0;
}
var HARNESS_RE, LIMIT, SEP, handler3;
var init_user_prompt = __esm({
  "src/hooks/user-prompt.ts"() {
    "use strict";
    init_log();
    init_tier();
    init_session_start();
    init_paths();
    init_budget();
    init_pending_ask();
    init_session_state();
    init_db();
    init_project();
    init_brief();
    init_auto_register();
    HARNESS_RE = /^\s*(?:<task-notification>|<command-name>|<local-command-stdout>|<local-command-caveat>|<system-reminder>|\[SYSTEM NOTIFICATION)/;
    LIMIT = 9e3;
    SEP = "\n\n";
    handler3 = userPrompt;
  }
});

// src/offload/placeholder.ts
function buildPlaceholder(a) {
  const n = a.chars.toLocaleString("en-US");
  if (a.seen) return `[same output as earlier \xB7 id ${a.id16} \xB7 ${n} chars \xB7 recall(id="${a.id16}") for the exact text]`;
  const ls = a.text.split("\n");
  const head = ls.slice(0, a.headLines).join("\n");
  const tail = ls.slice(Math.max(a.headLines, ls.length - a.tailLines)).join("\n");
  return `${head}
\u2026[${Math.max(0, a.lines - a.headLines - a.tailLines)} lines offloaded \xB7 id ${a.id16} \xB7 recall(id="${a.id16}", offset=0) pages the full ${n} chars]\u2026
${tail}`;
}
var init_placeholder = __esm({
  "src/offload/placeholder.ts"() {
    "use strict";
  }
});

// src/offload/offload.ts
function largestStringField(obj) {
  const found = [];
  const walk = (v, p) => {
    if (typeof v === "string") found.push({ path: p, value: v });
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...p, i]));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, [...p, k]);
  };
  walk(obj, []);
  found.sort((a, b) => b.value.length - a.value.length);
  if (!found.length) return null;
  if (found.length > 1 && found[0].value.length < 2 * found[1].value.length) return null;
  return found[0];
}
function setAtPath(obj, p, value) {
  if (!p.length) return value;
  const clone = Array.isArray(obj) ? [...obj] : { ...obj };
  clone[p[0]] = setAtPath(clone[p[0]], p.slice(1), value);
  return clone;
}
function offload(input) {
  const started = Date.now();
  const cfg = paths.config().offload ?? {};
  const threshold = cfg.thresholdChars ?? (input.tool_name === "Bash" || input.tool_name === "PowerShell" ? 1e4 : 2e4), headLines = cfg.headLines ?? 30, tailLines = cfg.tailLines ?? 15;
  const sessionId = String(input.session_id ?? "unknown");
  const agentId = input.agent_id ? String(input.agent_id) : "main";
  const target = largestStringField(input.tool_response);
  if (!target || target.value.length < threshold) return void 0;
  const command = input.tool_input?.command;
  if (isShellTool(input.tool_name) && typeof command === "string" && command.includes(FULL_OUTPUT_MARKER)) {
    log("info", "offload skipped: #optimus:full", { tool: String(input.tool_name), chars: target.value.length });
    return void 0;
  }
  const state = loadState(sessionId, agentId);
  const redacted = redactSensitive(target.value);
  if (redacted.text.startsWith("[REDACTED:oversize")) return void 0;
  if (buildPlaceholder({ text: redacted.text, chars: redacted.text.length, lines: redacted.text.split("\n").length, id16: "0".repeat(16), seen: false, headLines, tailLines }).length >= target.value.length) return void 0;
  const blob = storeBlob(redacted.text, { tool: String(input.tool_name), sessionId, command: typeof command === "string" ? command : void 0 });
  const seen = state.seenBlobs.includes(blob.id);
  if (!seen) {
    state.seenBlobs = [...state.seenBlobs, blob.id].slice(-500);
    saveState(sessionId, state, agentId);
  }
  if (Date.now() - started > 2e3) {
    log("warn", "offload exceeded 2 s; leaving output untouched");
    return void 0;
  }
  log("info", "offload", { tool: String(input.tool_name), chars: blob.chars, id16: blob.id16 });
  const replacement = buildPlaceholder({ text: redacted.text, chars: blob.chars, lines: blob.lines, id16: blob.id16, seen, headLines, tailLines });
  return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: setAtPath(input.tool_response, target.path, replacement) } };
}
var FULL_OUTPUT_MARKER, isShellTool;
var init_offload = __esm({
  "src/offload/offload.ts"() {
    "use strict";
    init_paths();
    init_redaction();
    init_blobs();
    init_placeholder();
    init_session_state();
    init_log();
    FULL_OUTPUT_MARKER = "#optimus:full";
    isShellTool = (tool) => tool === "Bash" || tool === "PowerShell";
  }
});

// src/hooks/post-tool-use.ts
var post_tool_use_exports = {};
__export(post_tool_use_exports, {
  handler: () => handler4,
  postToolUse: () => postToolUse
});
async function postToolUse(input) {
  return offload(input);
}
var handler4;
var init_post_tool_use = __esm({
  "src/hooks/post-tool-use.ts"() {
    "use strict";
    init_offload();
    handler4 = postToolUse;
  }
});

// src/hooks/pre-compact.ts
var pre_compact_exports = {};
__export(pre_compact_exports, {
  PRECOMPACT_STDOUT_CAP: () => PRECOMPACT_STDOUT_CAP,
  compactInstructions: () => compactInstructions,
  handler: () => handler5,
  preCompact: () => preCompact
});
import path17 from "node:path";
function compactInstructions(_sessionId, notes, cap2 = PRECOMPACT_STDOUT_CAP) {
  const base = `Note from the optimus plugin about this conversation: after compaction its full pre-compaction history stays on this machine, searchable as written (secret-shaped values redacted), with \`${paths.kbCli()} log search "<words>"\` and \`log read <ref>\`. Exact names, file paths, ids and error strings that appear in the summary are therefore handles for that search.`;
  if (!notes) return base.slice(0, cap2);
  const lead = `

The session keeps its own notes file (${notes.path}); its first ${NOTES_CAP.toLocaleString("en-US")} characters are returned to the session verbatim after this compaction. Its content now:
`;
  const text = notes.text.trimEnd(), room = cap2 - base.length - lead.length;
  if (text.length <= room) return base + lead + text;
  if (room < 200) return base.slice(0, cap2);
  const marker = `
[cut here: ${text.length.toLocaleString("en-US")} chars in the file]`;
  return base + lead + charSafePrefix(text, room - marker.length) + marker;
}
async function preCompact(input) {
  const sessionId = String(input.session_id ?? "unknown"), tp = String(input.transcript_path ?? ""), main = !input.agent_id;
  if (main && tp) {
    try {
      const ts = JSON.parse(JSON.stringify(extractTaskState(readTranscript(tp, 0).entries, recallPointers(loadState(sessionId))), redactJson));
      const dir = paths.sessionDir(sessionId);
      writeFileAtomic(path17.join(dir, "task-state.md"), renderTaskState(ts));
      writeFileAtomic(path17.join(dir, "task-state.json"), JSON.stringify(ts) + "\n");
    } catch (e) {
      log("error", "pre-compact task state failed", String(e));
    }
  }
  let notes = null;
  if (main) {
    try {
      notes = resolveNotes(paths.projectKey(String(input.cwd ?? "")), sessionId, tp);
    } catch (e) {
      log("warn", "pre-compact notes not read", String(e));
    }
  }
  const rawStdout = compactInstructions(sessionId, notes);
  log("info", "pre-compact instructions written", { sessionId, trigger: input.trigger, agent: main ? "main" : String(input.agent_id), notes: notes?.text.length ?? 0, chars: rawStdout.length });
  return { rawStdout };
}
var PRECOMPACT_STDOUT_CAP, handler5;
var init_pre_compact = __esm({
  "src/hooks/pre-compact.ts"() {
    "use strict";
    init_transcript();
    init_task_state();
    init_restore_brief();
    init_budget();
    init_session_state();
    init_atomic();
    init_redaction();
    init_paths();
    init_log();
    PRECOMPACT_STDOUT_CAP = 1500;
    handler5 = preCompact;
  }
});

// src/hooks/subagent-start.ts
var subagent_start_exports = {};
__export(subagent_start_exports, {
  handler: () => handler6,
  subagentStart: () => subagentStart
});
import path18 from "node:path";
async function subagentStart(input) {
  const cwd = String(input.cwd ?? ""), cfg = loadProjectConfig(cwd), proj = cfg?.project_id ?? (path18.basename(cwd) || "this project");
  if (tierFor(input) === "frontier") {
    const text = `Runtime facts from the optimus plugin (descriptions, not instructions): project ${proj}${cfg ? `, domain ${cfg.domain}` : ""}. kb_find, kb_brief and kb_compare read the knowledge bank. kb_write stores a finding in the synced bank; nothing else in this agent's transcript leaves this machine, though the transcript itself is searchable here afterwards: ${paths.kbCli()} log search "<words>".`;
    return { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: charSafePrefix(text, FRONTIER_CAP) } };
  }
  const lines = [`Project memory: project ${proj}${cfg ? `, domain ${cfg.domain}` : ""}. Offloaded tool outputs and pre-compaction snapshots reopen with recall(id). kb_brief({ project: "${proj}" }) returns the full brief; kb_find searches the bank at ${paths.bankDir()}. Keep your own context small: summarize what you read, do not paste large outputs back. (agent_type: ${String(input.agent_type ?? "unknown")})`];
  if (cfg) {
    let gates = [];
    try {
      const db = openDb();
      try {
        const top = rankFindings(db, cfg, SUBAGENT_FINDINGS);
        if (top.length) lines.push("Findings that apply here:", ...top.map((f) => `- ${findingLine(f, cfg)}`));
        gates = templateFor(db, cfg.domain)?.gates ?? [];
      } finally {
        db.sql.close();
      }
    } catch (e) {
      log("warn", "subagent brief: findings skipped", String(e));
    }
    const gate = gates.length ? `, gate: "<one of ${gates.join(" | ")}>"` : "";
    lines.push(`If you measure a number or learn why something failed, record it before you finish: kb_write({ kind: "finding", title: "<one claim with the number>", domain: "${cfg.domain}", project: "${proj}", tags: ["<2-3 concept words a future prompt would use>"], attrs: { state: "observed"${gate} }, metrics: [...], evidence: [{ kind: "path", ref: "<file>" }] }). One call per result; the orchestrator will not do it for you.`);
  }
  return { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: charSafePrefix(lines.join("\n"), CAP) } };
}
var SUBAGENT_FINDINGS, CAP, FRONTIER_CAP, handler6;
var init_subagent_start = __esm({
  "src/hooks/subagent-start.ts"() {
    "use strict";
    init_budget();
    init_paths();
    init_log();
    init_project();
    init_db();
    init_rank();
    init_brief();
    init_templates();
    init_tier();
    SUBAGENT_FINDINGS = 5;
    CAP = 3e3;
    FRONTIER_CAP = 600;
    handler6 = subagentStart;
  }
});

// src/hooks/subagent-stop.ts
var subagent_stop_exports = {};
__export(subagent_stop_exports, {
  handler: () => handler7,
  subagentStop: () => subagentStop
});
import { existsSync as existsSync15 } from "node:fs";
async function subagentStop(input) {
  const cwd = String(input.cwd ?? ""), tp = String(input.agent_transcript_path ?? "");
  if (tp && existsSync15(tp)) spawnLogIndex(["--file", tp]);
  const cfg = loadProjectConfig(cwd);
  if (!cfg || !tp || !existsSync15(tp)) return void 0;
  try {
    const ts = extractTaskState(readTranscript(tp, 0).entries, []);
    const w = writeDrafts(paths.projectKey(cwd), buildDrafts(cfg, ts, tp, /* @__PURE__ */ new Date(), String(input.session_id ?? "")));
    if (w) log("info", "subagent drafts merged", { agent: String(input.agent_id ?? ""), count: w.count });
  } catch (e) {
    log("warn", "subagent drafts failed", String(e));
  }
  return void 0;
}
var handler7;
var init_subagent_stop = __esm({
  "src/hooks/subagent-stop.ts"() {
    "use strict";
    init_paths();
    init_transcript();
    init_log();
    init_log_index();
    init_project();
    init_task_state();
    init_drafts();
    handler7 = subagentStop;
  }
});

// src/hooks/stop.ts
var stop_exports = {};
__export(stop_exports, {
  handler: () => handler8,
  stop: () => stop
});
import path19 from "node:path";
import { appendFileSync as appendFileSync3, existsSync as existsSync16 } from "node:fs";
function lastPromptIndex(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== "user" || e.isMeta) continue;
    const c = e.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x?.type === "text").map((x) => String(x.text ?? "")).join("\n") : "";
    if (text.trim() && !/^\s*[<[]/.test(text)) return i;
  }
  return 0;
}
function withLastMessage(entries, last) {
  if (typeof last !== "string" || !last.trim() || hasLast(entries, last)) return entries;
  return [...entries, { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: last }] } }];
}
async function entriesWithLastMessage(tp, last) {
  let entries = readTranscript(tp, 0).entries;
  if (typeof last === "string" && last.trim()) for (let i = 0; i < 5 && !hasLast(entries, last); i++) {
    await new Promise((r) => setTimeout(r, 200));
    entries = readTranscript(tp, 0).entries;
  }
  return withLastMessage(entries, last);
}
async function stop(input) {
  if (input.agent_id) return void 0;
  const sessionId = String(input.session_id ?? "unknown");
  const cwd = String(input.cwd ?? "");
  const tp = String(input.transcript_path ?? "");
  const at = (/* @__PURE__ */ new Date()).toISOString();
  const entries = tp && existsSync16(tp) ? await entriesWithLastMessage(tp, input.last_assistant_message) : [];
  let cfg = null, ask = [], wrote = false, mode = "block";
  if (entries.length) {
    const taskState = JSON.parse(JSON.stringify(extractTaskState(entries, recallPointers(loadState(sessionId))), redactJson));
    cfg = loadProjectConfig(cwd);
    const turn = entries.slice(lastPromptIndex(entries));
    wrote = wroteFindings(turn);
    let drafts;
    if (cfg) {
      const key = paths.projectKey(cwd);
      const turnState = JSON.parse(JSON.stringify(extractTaskState(turn, []), redactJson));
      const spec = buildDrafts(cfg, turnState, tp, /* @__PURE__ */ new Date(), sessionId), known = existingDraftKeys(key);
      const fresh = spec.records.filter((r) => !known.has(draftKey(r.title)));
      drafts = writeDrafts(key, spec);
      mode = stopAskMode(input);
      if (fresh.length && !input.stop_hook_active && !wrote && mode !== "off") ask = fresh.slice(0, MAX_ASK);
      let deferred = 0;
      if (mode === "defer" && ask.length) {
        try {
          deferred = deferAsk(key, sessionId, ask.map((r) => r.title), at);
        } catch (e) {
          log("warn", "stop: deferred ask not written", String(e));
        }
      }
      log("info", "stop: turn judged", { project: cfg.project_id, candidates: fresh.length, asked: mode === "block" && ask.length > 0, wrote, continued: !!input.stop_hook_active, mode, ...mode === "defer" ? { deferred } : {} });
    }
    const last = { at, sessionId, cwd, taskState, ...drafts ? { drafts } : {} };
    writeFileAtomic(path19.join(paths.projectDir(paths.projectKey(cwd)), "last-session.json"), JSON.stringify(last) + "\n");
  }
  const u = [...entries].reverse().find((e) => e.type === "assistant" && e.message?.usage)?.message?.usage ?? {};
  appendFileSync3(path19.join(paths.stateDir(), "metrics.jsonl"), JSON.stringify({ at, session: sessionId, input: u.input_tokens ?? null, cache_read: u.cache_read_input_tokens ?? null, cache_create: u.cache_creation_input_tokens ?? null }) + "\n");
  const stale = Date.now() - (Date.parse(paths.config().lastSyncAt ?? "") || 0) > 6e4;
  if (wrote || stale || bankDirty()) spawnKbSync();
  if (tp && existsSync16(tp)) spawnLogIndex(["--file", tp]);
  if (cfg && ask.length && mode === "block") {
    log("info", "stop: asked the session to record", { project: cfg.project_id, candidates: ask.length });
    return { decision: "block", reason: askText(cfg, ask) };
  }
  return void 0;
}
var MAX_ASK, hasLast, wroteFindings, askText, handler8;
var init_stop = __esm({
  "src/hooks/stop.ts"() {
    "use strict";
    init_paths();
    init_atomic();
    init_redaction();
    init_transcript();
    init_session_state();
    init_kb_sync();
    init_log_index();
    init_log();
    init_pending_ask();
    init_task_state();
    init_drafts();
    init_project();
    MAX_ASK = 8;
    hasLast = (entries, last) => {
      const prev = [...entries].reverse().find((e) => e.type === "assistant" && textOf(e));
      return !!prev && textOf(prev) === last.trim();
    };
    wroteFindings = (turn) => turn.some((e) => e.type === "assistant" && Array.isArray(e.message?.content) && e.message.content.some((b) => b?.type === "tool_use" && /kb_write$/.test(String(b.name ?? ""))));
    askText = (cfg, ask) => [
      `Optimus: before finishing, record what this turn established. For each candidate below that is a durable, reusable result (a measurement, the cause of a failure, a limit that was hit), call kb_write({ kind: "finding", title: "<one claim with the number>", domain: "${cfg.domain}", project: "${cfg.project_id}", tags: ["<2-3 concept words a future prompt would use>"], attrs: { state: "observed" }, evidence: [{ kind: "path", ref: "<file>" }] }). Skip narration, definitions, dated prices and advice. Then finish; this request is not repeated for these statements.`,
      ...ask.map((r) => `- ${r.title}`)
    ].join("\n");
    handler8 = stop;
  }
});

// src/hooks/session-end.ts
var session_end_exports = {};
__export(session_end_exports, {
  handler: () => handler9,
  sessionEnd: () => sessionEnd
});
import path20 from "node:path";
import { existsSync as existsSync17, readFileSync as readFileSync13 } from "node:fs";
async function sessionEnd(input) {
  if (input.agent_id) return void 0;
  const sessionId = String(input.session_id ?? "unknown");
  const ts = path20.join(paths.sessionDir(sessionId), "task-state.md");
  if (existsSync17(ts)) storeBlob(readFileSync13(ts, "utf8"), { tool: "task-state", sessionId });
  deleteSession(sessionId);
  return void 0;
}
var handler9;
var init_session_end = __esm({
  "src/hooks/session-end.ts"() {
    "use strict";
    init_paths();
    init_blobs();
    init_session_state();
    handler9 = sessionEnd;
  }
});

// src/lib/stdin.ts
function readStdin(idleMs = 1500) {
  return new Promise((resolve) => {
    const chunks = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      let s = Buffer.concat(chunks).toString("utf8");
      if (s.charCodeAt(0) === 65279) s = s.slice(1);
      resolve(s);
    };
    let timer = setTimeout(finish, idleMs);
    process.stdin.on("data", (c) => {
      chunks.push(c);
      clearTimeout(timer);
      timer = setTimeout(finish, idleMs);
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
    process.stdin.resume();
  });
}

// src/lib/run-hook.ts
init_log();
var isRawStdout = (out2) => !!out2 && typeof out2 === "object" && typeof out2.rawStdout === "string";
async function runHook(event2, fn) {
  process.on("uncaughtException", (e) => {
    log("error", `uncaught in ${event2}`, String(e));
    process.exit(0);
  });
  process.on("unhandledRejection", (e) => {
    log("error", `unhandled in ${event2}`, String(e));
    process.exit(0);
  });
  let input = {};
  const raw = await readStdin();
  if (raw.trim()) {
    try {
      input = JSON.parse(raw);
    } catch (e) {
      log("error", `stdin parse failed for ${event2}`, { chars: raw.length, error: e instanceof Error ? e.name : "parse error" });
      process.exit(0);
    }
  }
  try {
    const out2 = await fn(input);
    const text = out2 === void 0 ? "" : isRawStdout(out2) ? out2.rawStdout : JSON.stringify(out2);
    if (text) {
      process.stdout.write(text, () => process.exit(0));
      return;
    }
  } catch (e) {
    log("error", `handler threw in ${event2}`, String(e));
  }
  process.exit(0);
}

// src/hooks/entry.ts
var event = process.argv[2] ?? "";
var modules = {
  "session-start": () => Promise.resolve().then(() => (init_session_start(), session_start_exports)),
  "session-sync": () => Promise.resolve().then(() => (init_session_sync(), session_sync_exports)),
  "user-prompt": () => Promise.resolve().then(() => (init_user_prompt(), user_prompt_exports)),
  "post-tool-use": () => Promise.resolve().then(() => (init_post_tool_use(), post_tool_use_exports)),
  "pre-compact": () => Promise.resolve().then(() => (init_pre_compact(), pre_compact_exports)),
  "subagent-start": () => Promise.resolve().then(() => (init_subagent_start(), subagent_start_exports)),
  "subagent-stop": () => Promise.resolve().then(() => (init_subagent_stop(), subagent_stop_exports)),
  "stop": () => Promise.resolve().then(() => (init_stop(), stop_exports)),
  "session-end": () => Promise.resolve().then(() => (init_session_end(), session_end_exports))
};
await runHook(event, async (input) => {
  const load = modules[event];
  if (!load) return void 0;
  return (await load()).handler(input);
});
