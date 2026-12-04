// DESIGN §3.7: exact patterns. `group` = the capture group that holds the secret (only that part is replaced); `ok` = a second look at
// the captured value that can leave the match alone (a regex alone cannot tell `PASSWORD=hunter2hunter` from `PASSWORD=config.password`).
type Pattern = { kind: string; re: RegExp; group?: number; ok?: (value: string, match: string) => boolean };
// v1.8, the holes measured on 2026-12-03 (wf1/critique-feasibility.md): `AWS_SECRET_ACCESS_KEY=…`, `client_secret=…`, `"password": "…"`,
// `IBKR_PASSWORD: "…"`, `postgres://u:pass@`, and every secret under 16 chars all passed the generic pattern below, because `\b` fails after
// `_`, a quote before the colon defeats it, and it wants 16 characters. NAMED covers a name that contains one of the secret words, bare or
// quoted (JSON keys; `\"` when the JSON is itself inside a JSON string, as a tool input is), then `=` or `:`, then a value of 8 or more
// characters, quoted or bare. Eight, not fewer: `token: 12` and `PASSWORD=x` are counts and placeholders far more often than secrets.
// Review 2026-12-03: a quote may be escaped more than once. A Bash tool input that carries shell-quoted JSON (`curl -d "{\"password\": …}"`)
// is stored as JSON, so three backslashes sit before each inner quote, and a tool result that prints a transcript line has seven. Up to 31
// (five levels) are accepted; bounded, because an unbounded `\\*` is rescanned from every position of a long run of backslashes.
const Q = String.raw`\\{0,31}["']`;
const KEYWORD = String.raw`SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY`;
const NAME = String.raw`(?<![A-Za-z0-9_-])(${Q})?[A-Za-z0-9_-]*(?:${KEYWORD})[A-Za-z0-9_-]*\1`;
// Quoted value: no whitespace and no quote inside, so prose in quotes ("Enter your password") never matches. An optional `]` after the
// quoted name covers a subscript assignment (`os.environ["API_KEY"] = "…"`); the value must still be a quoted literal, so
// `os.environ["X"] = os.environ["Y"]` and a function call stay untouched.
const NAMED_QUOTED = new RegExp(String.raw`${NAME}\s*\]?\s*[:=]\s*${Q}([^\s"'\\]{8,})(?=${Q})`, 'gi');
// The env form proper: `NAME=value` with nothing around the `=`. The value is everything up to whitespace or a quote, not a whitelist of
// characters: with the whitelist below, `DB_PASSWORD=Tr0ub4dor$3xyz`, `PGPASSWORD=p@ss:w0rd!!` and a Telegram bot token (`123456789:AA…`)
// matched nothing at all, because the run stopped at a character that was not an allowed end (review 2026-12-03). A trailing run of
// backslashes is left out, so the escape of a closing `\"` survives when the text is JSON inside JSON.
const NAMED_ENV = new RegExp(String.raw`${NAME}=([^\s"'\x60]{7,}[^\s"'\x60\\])(?=\\*(?:$|[\s"'\x60]))`, 'gi');
// Bare value after `name = ` or `name: ` (code and config): must end at whitespace, a closing delimiter or the end of the text. That is
// what leaves `password = getPassword()` and `token = os.environ["X"]` alone: the run of value characters stops at `(` or `[`, which is
// not an end.
const NAMED_BARE = new RegExp(String.raw`${NAME}[ \t]*[:=][ \t]*([A-Za-z0-9\/+_.~!@#%^*=-]{8,})(?=$|[\s"',;&)}\]<>|\\])`, 'gi');
// A YAML or docker-compose key on its own line with an all-letter value (`IBKR_PASSWORD: MyTradingPass`). NAMED_BARE leaves an all-letter
// value after `: ` alone because in code it is an identifier (`apiKey: apiKey,`). Here the key starts the line, the value ends it, and the
// name is ALL_CAPS or snake_case (checked in okYaml), which is how configuration is written and code mostly is not.
const NAMED_YAML = new RegExp(String.raw`^[ \t]*(?:-[ \t]+)?${NAME}:[ \t]+([A-Za-z]{8,})(?=[ \t]*\r?$)`, 'gim');
/** Values the event log must keep verbatim, because they are code or vocabulary and the log is searched for exact text: a type or literal
 *  keyword, a word that itself names the secret (`"token_type": "access_token"`), a number, an already-redacted tag. */
const STOP = /^(?:undefined|null|none|true|false|string|number|boolean|required|optional|redacted|changeme|placeholder|example|password|passwd|secret|token|bearer|unknown|default|disabled|enabled)$/i;
const WORDY = /^[A-Za-z]+(?:[_-][A-Za-z]+)*$/; // words joined by _ or -, no digit: `access_token`, `X-API-Key`
const NAMES_A_SECRET = /secret|token|passw|key|credential|auth/i;
// The other shapes came from a trial index of 864 M chars of this machine's transcripts (2026-12-03), where they were the false positives:
// the name of an environment variable (`"api_key_env": "PROJECTX_API_KEY"`), a URL (`token_endpoint: "https://…"`; one that carries a
// password is the `url` pattern's), and a file path (`NOPASSWD: /usr/bin/x`, `PRIVATE_KEY_FILE=/etc/keys/id`). A path is segments of at
// most 24 characters: a 40-character base64 secret that happens to start with `/` is not one.
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const PATH_OR_URL = /^(?:[a-z][a-z0-9+.-]*:\/\/|\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|(?:\/[\w.@-]{1,24}){2,}\/?$)/;
// "No letter at all" covers numbers (`"input_tokens": 12345678`, a count on nearly every transcript line) and masks (`password=********`).
const plainValue = (v: string): boolean => /^\[REDACTED/.test(v) || STOP.test(v) || /^[^A-Za-z]+$/.test(v) || (WORDY.test(v) && NAMES_A_SECRET.test(v)) || ENV_NAME.test(v) || PATH_OR_URL.test(v);

// Review 2026-12-03: a name that only CONTAINS a secret word is not a secret's name. `"tokenizer": "cl100k_base"`, `tokenize='unicode61'`,
// `"tokenUsage":"12.3k/200k"`, `tokens_file=out/tokens_2026.json` and `secretName: my-app-tls-2024` were all rewritten, and the log is
// searched for exactly such values. The rule reads what follows the last secret word in the name and refuses only what is known not to
// name a secret; anything else (`SECRET_KEY_BASE`, `API_KEY_PAPER`, `password_hash`) is still redacted, because a miss here is a leak and
// a false positive is only a tag in the log.
const KEYWORD_RE = new RegExp(KEYWORD, 'gi');
/** Letters that run on from the secret word with no separator or case change and still name the secret (`secretkey`, `apikeyid`). */
const ATTACHED_OK = /^(?:keys?|ids?|values?|hash|str|string|b64|base64|phrase)$/;
/** Words after the secret word that say the value is something about the secret, not the secret. */
const NOT_THE_SECRET = new Set(['file', 'files', 'filename', 'path', 'paths', 'dir', 'url', 'uri', 'env', 'name', 'names', 'header', 'headers', 'type', 'types', 'count', 'counts', 'limit', 'limits', 'len', 'length', 'size',
  'ttl', 'expiry', 'expires', 'expire', 'expiration', 'endpoint', 'field', 'fields', 'param', 'params', 'prefix', 'suffix', 'label', 'budget', 'usage', 'used', 'class', 'policy', 'strength', 'regex', 'pattern', 'format',
  'mode', 'enabled', 'required', 'source', 'provider', 'kind', 'scheme', 'algorithm', 'alg', 'rotation', 'age', 'version', 'placeholder', 'hint', 'error', 'validator', 'rule', 'rules', 'input', 'min', 'max']);
const isLower = (c: string) => c >= 'a' && c <= 'z', isUpper = (c: string) => c >= 'A' && c <= 'Z';
function secretName(name: string): boolean {
  let end = -1, kw = ''; for (const m of name.matchAll(KEYWORD_RE)) { end = (m.index ?? 0) + m[0].length; kw = m[0]; }
  if (end < 0) return true; // not reached: every caller matched NAME
  const tail = name.slice(end), words = tail.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [], last = kw[kw.length - 1];
  // `tokenizer`, `tokenize`, `TOKENIZERS`: the letters run on in the same case, so this is another word. A plural is the same word, except
  // that `tokens` is a count far more often than a list of secrets (`max_tokens`, `tokens_file`).
  if (tail && words.length && ((isLower(tail[0]) && isLower(last)) || (isUpper(tail[0]) && isUpper(last)))) {
    const first = (words[0] ?? '').toLowerCase();
    if (first === 's') { if (/^token$/i.test(kw)) return false; words.shift(); }
    else if (!ATTACHED_OK.test(first)) return false;
  }
  return !words.some((w) => NOT_THE_SECRET.has(w.toLowerCase()));
}
/** The name a named match starts with (after a YAML list dash and the optional, possibly escaped, opening quote). */
const nameOf = (m: string): string => /^[ \t]*(?:-[ \t]+)?\\*["']?([A-Za-z0-9_-]+)/.exec(m)?.[1] ?? '';
const okQuoted = (v: string, m: string): boolean => !plainValue(v) && secretName(nameOf(m));
/** A bare value is also left alone when it reads as an expression: a dotted identifier chain with no digit (`process.env.API_KEY`,
 *  `options.token`), or a single all-letters identifier after `name = ` or `name: ` (`const token = response`, `apiKey: apiKey,`). */
const DOTTED = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;
function okBare(v: string, m: string): boolean {
  if (plainValue(v) || !secretName(nameOf(m))) return false;
  if (DOTTED.test(v) && !/\d/.test(v)) return false;
  if (v[0] === '=' || /^%\w+%$/.test(v)) return false; // `token==expected` is a comparison, `%API_KEY%` a cmd.exe variable
  const head = m.slice(0, m.length - v.length), envForm = /^\S+=$/.test(head);
  if (!envForm && /^[A-Za-z_]+$/.test(v)) return false;
  // `API_KEY= PYTHONIOENCODING=utf-8 python x.py` clears a variable for one command: the next word is not its value.
  if (/\S=[ \t]+$/.test(head)) return false;
  return true;
}
/** The env form takes any run of non-space characters, so code has to be told apart here. Judged without trailing closers
 *  (`f(token=access_token, …)`, `password=password)`); left alone: a variable or command substitution (`$VAR`, `${…}`, `$(…)`, `%VAR%`), a
 *  placeholder (`<password>`, `{{ … }}`), a comparison or arrow (`token==x`, `token=>…`), a call or an index on a digit-free identifier
 *  (`getPassword()`, `os.environ[`), a dotted identifier chain. A tag another pattern already wrote is plain only when nothing follows
 *  it: `password=[REDACTED:generic]$xyz` is the 16-character generic pattern having stopped at the `$`, and the rest goes too. */
function okEnv(v: string, m: string): boolean {
  if (/^\[REDACTED:[a-z]+\]./.test(v)) return true;
  const t = v.replace(/[,;)\]}]+$/, '');
  if (t.length < 8 || plainValue(t) || !secretName(nameOf(m))) return false;
  if (/^[$<%=>]|^\{\{/.test(t)) return false;
  if (/^[A-Za-z_$][A-Za-z_$.]*[([]/.test(t)) return false;
  if (DOTTED.test(t) && !/\d/.test(t)) return false;
  return true;
}
/** Configuration keys are ALL_CAPS or snake_case; a camelCase key with an all-letter value is code (`apiKey: someIdentifier`). */
const okYaml = (v: string, m: string): boolean => { const n = nameOf(m); return !plainValue(v) && secretName(n) && /^(?:[A-Z0-9]+(?:_[A-Z0-9]+)*|[a-z0-9]+(?:_[a-z0-9]+)*)$/.test(n); };
const PATTERNS: Pattern[] = [
  { kind: 'aws', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'github', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { kind: 'anthropic', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: 'openai', re: /\bsk-[A-Za-z0-9]{32,}\b/g },
  { kind: 'slack', re: /\bxox[abpr]-[A-Za-z0-9-]{10,}/g },
  { kind: 'stripe', re: /\bsk_(live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { kind: 'pem', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'bearer', re: /\bBearer\s+([A-Za-z0-9._~+\/=\-]{16,})/g, group: 1 },
  { kind: 'generic', re: /\b(api[_-]?key|secret|token|passphrase|password)\s*[:=]\s*["']?([A-Za-z0-9\/+_\-]{16,})/gi, group: 2 },
  { kind: 'named', re: NAMED_QUOTED, group: 2, ok: okQuoted },
  { kind: 'named', re: NAMED_ENV, group: 2, ok: okEnv },
  { kind: 'named', re: NAMED_BARE, group: 2, ok: okBare },
  { kind: 'named', re: NAMED_YAML, group: 2, ok: okYaml },
  // URL userinfo: `scheme://user:pass@host` → the password. No minimum of 8 here: the measured leak was `postgres://u:pass@`, and nothing
  // else sits between `user:` and `@host`. A port never matches (`host:5432/db` has no `@` before the slash). Variables and placeholders
  // (`${DB_PASS}`, `$PASS`, `<password>`, `%s`, `***`) are left as written.
  // Review 2026-12-03: the user part may be empty (`redis://:password@host`, the Redis and Celery form). The scheme is at most 31
  // characters: unbounded, it was rescanned from every word boundary of a long run of letters, dots and hyphens (7 s on a 200K `a-b-`
  // run, 8 ms bounded). A "password" that is a port followed by `,` or `;` is two things on one line
  // (`http://localhost:8080,admin@example.com`), not userinfo.
  { kind: 'url', re: /\b[a-z][a-z0-9+.\-]{0,30}:\/\/[^\s:\/@"'<>]*:([^\s@\/"'<>]+)(?=@[^\s@\/]*[A-Za-z0-9])/gi, group: 1, ok: (v) => !/^(?:[$<{%*]|\[REDACTED)/.test(v) && !/^\*+$/.test(v) && !/^\d{1,5}[,;]/.test(v) },
];
const MAX_CHARS = 1_000_000;
/** Windows for the `scan` mode: each window is redacted on its own, and they overlap by OVERLAP so a secret that straddles a boundary is
 *  whole in the next window. 64 K covers every pattern above with room (a 4096-bit PEM key is about 3.3 K). */
const WINDOW = 1_000_000, OVERLAP = 65_536;

// JSON.stringify replacer: secrets are redacted before anything is stored (DESIGN §1 rule 10). Applied per string value, before JSON escaping,
// so quoted secrets still match and the 1M-char oversize cut (§3.7) applies per field rather than to the whole record.
export const redactJson = (_k: string, v: unknown) => (typeof v === 'string' ? redactSensitive(v).text : v);

type Range = { start: number; end: number; kind: string };
/** Every secret span in `text`, each pattern run against the original text (not against the output of the pattern before it). */
function findRanges(text: string, base: number, out: Range[]): void {
  for (const { kind, re, group, ok } of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      const secret = group ? m[group] : m[0];
      if (ok && !ok(secret, m[0])) continue;
      const end = m.index + m[0].length; // the secret group ends every match here
      out.push({ start: base + end - secret.length, end: base + end, kind });
    }
  }
}
/** v1.8, for the event log: a field over 1,000,000 characters is scanned in overlapping windows, not replaced wholesale. The longest real
 *  transcript line is 1.75 M chars, and the log exists to hold exactly such outputs. Spans found in two windows, or by two patterns, are
 *  merged before anything is replaced, so the overlap is never redacted twice. */
function redactWindowed(text: string): { text: string; count: number } {
  const ranges: Range[] = [];
  for (let pos = 0; pos < text.length; pos += WINDOW - OVERLAP) { findRanges(text.slice(pos, pos + WINDOW), pos, ranges); if (pos + WINDOW >= text.length) break; }
  if (!ranges.length) return { text, count: 0 };
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const parts: string[] = []; let at = 0, count = 0, cur: Range | null = null;
  const flush = () => { if (!cur) return; parts.push(text.slice(at, cur.start), `[REDACTED:${cur.kind}]`); at = cur.end; count++; };
  for (const r of ranges) { if (cur && r.start <= cur.end) { if (r.end > cur.end) cur.end = r.end; } else { flush(); cur = { ...r }; } }
  flush(); parts.push(text.slice(at));
  return { text: parts.join(''), count };
}
/** `oversize: 'cut'` (the default, DESIGN §3.7) replaces a field over 1,000,000 chars by a marker; `'scan'` redacts it in windows. */
export function redactSensitive(text: string, opts: { oversize?: 'cut' | 'scan' } = {}): { text: string; count: number } {
  if (text.length > MAX_CHARS) return opts.oversize === 'scan' ? redactWindowed(text) : { text: `[REDACTED:oversize ${text.length} chars]`, count: 1 };
  let count = 0;
  for (const { kind, re, group, ok } of PATTERNS) {
    text = text.replace(re, (m: string, ...g: unknown[]) => {
      const tag = `[REDACTED:${kind}]`;
      if (!group) { count++; return tag; }
      const secret = g[group - 1] as string;
      if (ok && !ok(secret, m)) return m;
      count++;
      // The secret group ends every match here, so keep the prefix and swap the tail.
      return m.slice(0, m.length - secret.length) + tag;
    });
  }
  return { text, count };
}
