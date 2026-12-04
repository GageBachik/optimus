import { test } from 'node:test';
import assert from 'node:assert/strict';
const { redactSensitive, redactJson } = await import('../../src/lib/redaction.js');
const red = (s: string) => redactSensitive(s).text;

test('the holes measured on 2026-12-03 are closed', () => {
  // wf1/critique-feasibility.md: each of these passed the v1.7 patterns unchanged.
  assert.equal(red('AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG'), 'AWS_SECRET_ACCESS_KEY=[REDACTED:named]');
  assert.equal(red('curl -d client_secret=s3cr3tvalue9 https://x'), 'curl -d client_secret=[REDACTED:named] https://x');
  assert.equal(red('{"user":"gage","password": "hunter2!!"}'), '{"user":"gage","password": "[REDACTED:named]"}');
  assert.equal(red('IBKR_PASSWORD: "tr4d3r-pass"'), 'IBKR_PASSWORD: "[REDACTED:named]"');
  assert.equal(red('DATABASE_URL=postgres://u:pass@db.internal:5432/app'), 'DATABASE_URL=postgres://u:[REDACTED:url]@db.internal:5432/app');
  assert.equal(red('API_KEY=abcd1234efgh'), 'API_KEY=[REDACTED:named]', 'a 12-char secret, under the old minimum of 16');
});
test('env style: NAME=value, NAME: "value", export NAME=…, quoted or bare', () => {
  assert.equal(red('export GITHUB_TOKEN=abcdefgh1234\nexport PATH=/usr/bin'), 'export GITHUB_TOKEN=[REDACTED:named]\nexport PATH=/usr/bin');
  assert.equal(red("MY_PRIVATE_KEY='0xDEADBEEFCAFE'"), "MY_PRIVATE_KEY='[REDACTED:named]'");
  assert.equal(red('STRIPE_API_KEY = "rk_abc_12345"'), 'STRIPE_API_KEY = "[REDACTED:named]"');
  assert.equal(red('DB_PASSWD: correct9horse'), 'DB_PASSWD: [REDACTED:named]');
  assert.equal(red('ACCESS_KEY=correcthorsebattery'), 'ACCESS_KEY=[REDACTED:named]', 'the env form redacts a value with no digit too');
  assert.equal(red('$env:SECRET_KEY_BASE="abcdefgh"; x'), '$env:SECRET_KEY_BASE="[REDACTED:named]"; x');
  assert.equal(red('docker run -e APP_SECRET=abc123def456 img'), 'docker run -e APP_SECRET=[REDACTED:named] img');
  assert.equal(redactSensitive('A_TOKEN=abcdefgh1 B_TOKEN=abcdefgh2').count, 2);
});
test('JSON-quoted keys, also inside a JSON string (a tool input is stored as JSON)', () => {
  assert.equal(red('{"client_secret":"abc12345xyz","n":1}'), '{"client_secret":"[REDACTED:named]","n":1}');
  assert.equal(red("{'api_key': 'k-1234567'}"), "{'api_key': '[REDACTED:named]'}");
  assert.equal(red('{"apiKey":"k-1234567","x-api-key":"zzzz9999"}'), '{"apiKey":"[REDACTED:named]","x-api-key":"[REDACTED:named]"}');
  const nested = JSON.stringify({ command: 'curl -d \'{"password": "hunter2!!"}\' https://x' });
  assert.ok(!red(nested).includes('hunter2!!')); assert.ok(red(nested).includes('\\"password\\": \\"[REDACTED:named]\\"'));
  assert.equal(JSON.stringify({ env: { DB_PASSWORD: 'x', note: 'export DB_PASSWORD=hunter2hunter' } }, redactJson), '{"env":{"DB_PASSWORD":"x","note":"export DB_PASSWORD=[REDACTED:named]"}}');
});
test('URL userinfo: only the password, and only when there is one', () => {
  assert.equal(red('git clone https://gage:ghs_shorttoken@github.com/x/y.git'), 'git clone https://gage:[REDACTED:url]@github.com/x/y.git');
  assert.equal(red('redis://default:p4ss@10.0.0.5:6379/0 and amqp://guest:guest@localhost'), 'redis://default:[REDACTED:url]@10.0.0.5:6379/0 and amqp://guest:[REDACTED:url]@localhost');
  for (const same of ['https://example.com:8443/path@v2', 'ssh://git@github.com:22/x/y.git', 'http://localhost:3000', 'postgres://user:${DB_PASS}@host/db', 'postgres://user:<password>@host/db', 'mysql://root:$MYSQL_PW@db', 'file://C:/Users/x@y/z', 'docker://registry:5000/img@sha256:abc', 'mailto:a@b.co', 'git@github.com:owner/repo.git'])
    assert.equal(red(same), same, same);
});
test('what is not a secret is left as written (the log is searched for exact text)', () => {
  for (const same of [
    'token: 12', 'max_tokens: 4096', 'MAX_OUTPUT_TOKENS=128000000', '"input_tokens":12345678,"cache_read_input_tokens":98765432', '"token_count": "12,345,678"', // too short, or a number
    'the password is required', 'Enter your password: ', 'password: required', 'a token: something else', 'Secret: none', // prose
    'password = getPassword()', 'const token = await fetchToken(user);', 'token: string', 'token: string | undefined;', 'apiKey: options.apiKey,', 'const API_KEY = process.env.API_KEY;', // code
    'secret = os.environ["APP_SECRET"]', 'password=password)', 'login(token=access_token, user=u)', 'TOKEN_URL=https://auth.example.com/oauth/token', 'api_key = settings', 'private_key: undefined,',
    '{"token_type": "access_token", "passwordType": "password"}', '"password": "Enter your password here"', "{ kind: 'api_key', secretName: 'required' }", '<input name="password" type="password">', // vocabulary
    // the false positives a trial index of this machine's transcripts showed (2026-12-03): env-var names, URLs, paths, a cleared variable
    '{"username_env": "PROJECTX_USERNAME", "api_key_env": "PROJECTX_API_KEY"}', 'token_endpoint: "https://auth.example.com/oauth/token"', 'user ALL=(root) NOPASSWD: /usr/bin/systemctl restart x',
    'RSVIX_FAST=1 DATABENTO_API_KEY= PYTHONIOENCODING=utf-8 python x.py', 'API_KEY_HEADER = "X-API-Key"', 'PRIVATE_KEY_FILE=/etc/keys/id_ed25519', 'SSH_PRIVATE_KEY="~/.ssh/id_ed25519"', "secretsPath: 'C:/Users/x/secrets.json'",
    'API_KEY=${API_KEY}', 'API_KEY=$OTHER_VALUE', 'PASSWORD=<your-password>', 'password=********', // placeholders
    'tool_use_id: toolu_01GUwmmUTN3nyR3ifvjHj9zZ', 'keyboard=qwertyuiop12', 'monkey: abcdefgh1234', // names without a secret word
  ]) assert.equal(red(same), same, same);
});
test('every v1.7 pattern still matches, and a redacted text is stable under a second pass', () => {
  const cases: [string, string][] = [
    ['AKIAIOSFODNN7EXAMPLE', '[REDACTED:aws]'], ['ghp_' + 'a'.repeat(36), '[REDACTED:github]'], ['sk-ant-api03-' + 'b'.repeat(24), '[REDACTED:anthropic]'], ['sk-' + 'c'.repeat(40), '[REDACTED:openai]'],
    ['xoxb-1234567890-abc', '[REDACTED:slack]'], ['sk_live_' + 'd'.repeat(20), '[REDACTED:stripe]'], ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijklmnop', '[REDACTED:jwt]'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----', '[REDACTED:pem]'], ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345', 'Authorization: Bearer [REDACTED:bearer]'],
    ['API_KEY=ZZZZZZZZZZZZZZZZZZZZZZ', 'API_KEY=[REDACTED:generic]'], ['password: "abcdefghijklmnop1234"', 'password: "[REDACTED:generic]"'], ['passphrase = correct-horse-battery-staple', 'passphrase = [REDACTED:generic]'],
  ];
  for (const [input, want] of cases) { const once = redactSensitive(input); assert.equal(once.text, want, input); assert.equal(once.count, 1, input); assert.deepEqual(redactSensitive(once.text), { text: want, count: 0 }, `second pass: ${want}`); }
  for (const s of ['client_secret=s3cr3tvalue9', '{"password": "hunter2!!"}', 'postgres://u:pass@db/app']) assert.equal(redactSensitive(red(s)).count, 0, s);
});
test('oversize: cut by default (DESIGN §3.7), scanned in overlapping windows on request', () => {
  const secret = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz012345678 ', pad = 'lorem ipsum dolor sit amet ';
  const big = pad.repeat(37_036) + secret + pad.repeat(10_000) + ' DB_PASSWORD=hunter2hunter ' + pad.repeat(50_000) + 'postgres://u:pw99@h/db';
  assert.ok(big.length > 2_000_000 && big.indexOf(secret) < 1_000_000 && big.indexOf(secret) + secret.length > 1_000_000, 'the first secret straddles the end of the first window');
  assert.equal(red(big), `[REDACTED:oversize ${big.length} chars]`);
  const t0 = Date.now(), r = redactSensitive(big, { oversize: 'scan' }), ms = Date.now() - t0;
  assert.equal(r.count, 3); assert.ok(!r.text.includes('sk-ant-oat01') && !r.text.includes('hunter2hunter') && !r.text.includes('pw99'));
  assert.equal(r.text.length, big.length - secret.trim().length - 'hunter2hunter'.length - 'pw99'.length + '[REDACTED:anthropic][REDACTED:named][REDACTED:url]'.length, 'everything else is kept, nothing is redacted twice');
  assert.ok(r.text.endsWith('postgres://u:[REDACTED:url]@h/db'));
  assert.ok(ms < 5000, `scanning 2.6M chars took ${ms} ms`);
  const clean = pad.repeat(40_000); assert.deepEqual(redactSensitive(clean, { oversize: 'scan' }), { text: clean, count: 0 });
  // Text with no word break at all (base64, minified data): the name pattern must not go quadratic on it.
  const dense = 'A1b2C3d4'.repeat(125_000), t1 = Date.now(); assert.equal(red(dense), dense); assert.ok(Date.now() - t1 < 3000, `1M unbroken chars took ${Date.now() - t1} ms`);
});
// ── review 2026-12-03: the holes and false positives found after the first build ─────────────────────────────────────────────────────
test('env form: a value with $ : ? ( , & or any other non-space character is redacted whole', () => {
  for (const [name, value] of [['DB_PASSWORD', 'Tr0ub4dor$3xyz'], ['PGPASSWORD', 'p@ss:w0rd!!'], ['API_KEY', 'abcd1234?efgh5678'], ['SMTP_PASSWORD', '(hunter2hunter)'], ['WIFI_PASSWORD', 'hunter2,hunter3'],
    ['TELEGRAM_BOT_TOKEN', '123456789:AAExampleExampleExampleExample12345'], ['SECRET_KEY', 'django-insecure-abc$def(ghi)jkl'], ['SECRET_KEY', 'a1b2c3d4$e5f6g7h8i9j0k1l2m3n4'], ['PASSWORD', 'abcdefgh&ijklmnop9']]) {
    const r = redactSensitive(`export ${name}=${value}`); assert.equal(r.text, `export ${name}=[REDACTED:named]`, `${name}=${value}`); assert.equal(r.count, 1);
    assert.equal(redactSensitive(r.text).count, 0, 'stable under a second pass');
  }
  assert.equal(red('     1\tDB_PASSWORD=Tr0ub4dor$3xyz\n     2\tOTHER=1'), '     1\tDB_PASSWORD=[REDACTED:named]\n     2\tOTHER=1', 'the Read tool shape');
  assert.equal(red(JSON.stringify({ command: 'export API_KEY=abcd1234?efgh' })), '{"command":"export API_KEY=[REDACTED:named]"}', 'inside a JSON string the value ends at the quote');
  assert.equal(red('password=abcdefghijklmnop1234$xyz'), 'password=[REDACTED:named]', 'a tail the 16-char generic pattern left behind goes too');
  // Code that merely has `name=` in it stays as written.
  for (const same of ['password=getPassword()', 'token=os.environ["X"]', 'f(password=self.password)', 'if (token==expected_token_value)', 'x(token=>token.length)', 'PASSWORD=$(pass show db)', 'API_KEY=%API_KEY%', 'password={{ vault_password }}', 'login(token=access_token, user=u)', 'password=password)'])
    assert.equal(red(same), same, same);
});
test('JSON escaped more than once: a shell-quoted JSON body inside a tool input, and a transcript line printed by a tool', () => {
  const cmd = JSON.stringify({ command: 'curl -d "{\\"password\\": \\"hunter2hunter\\"}" https://x' });
  assert.ok(cmd.includes('\\\\\\"password\\\\\\"'), 'three backslashes before each inner quote');
  assert.equal(red(cmd), cmd.replace('hunter2hunter', '[REDACTED:named]'));
  const key = JSON.stringify({ command: 'curl -d "{\\"api_key\\":\\"Zx9kQ2mP7vLwZx9kQ2mP7vLwZx9kQ2mP\\"}" https://x' });
  assert.ok(!red(key).includes('Zx9kQ2mP7vLw'));
  const deep = JSON.stringify({ line: JSON.stringify({ input: JSON.stringify({ token: 'Zx9kQ2mP7vLw44' }) }) }); // nested three deep
  assert.equal(red(deep), deep.replace('Zx9kQ2mP7vLw44', '[REDACTED:named]'));
  const slashes = '\\'.repeat(200_000) + '"', t = Date.now(); assert.equal(red(slashes), slashes); assert.ok(Date.now() - t < 2000, `a 200K backslash run took ${Date.now() - t} ms`);
});
test('URL userinfo with an empty user (the Redis and Celery form)', () => {
  assert.equal(red('redis://:hunter2hunter@cache:6379/0'), 'redis://:[REDACTED:url]@cache:6379/0');
  assert.equal(red('redis://:pw@host:6379'), 'redis://:[REDACTED:url]@host:6379');
  assert.equal(red('REDIS_URL=redis://:hunter2hunter@cache:6379/0'), 'REDIS_URL=redis://:[REDACTED:url]@cache:6379/0');
  assert.equal(red('REDIS_PASSWORD_URL=rediss://:Zx9kLmQ2vB7pR4@my-redis.cache.amazonaws.com:6380'), 'REDIS_PASSWORD_URL=rediss://:[REDACTED:url]@my-redis.cache.amazonaws.com:6380');
  for (const same of ['redis://:${PW}@host', 'http://:8080/x@y', 'http://:3000 and a@b', 'http://localhost:8080,admin@example.com', 'proxy=http://10.0.0.1:3128;no_proxy=me@example.com']) assert.equal(red(same), same, same);
});
test('the url pattern is linear on a long run of letters, dots, hyphens or plus signs', () => {
  const hyphens = 'a-b-'.repeat(437_500), dots = 'sub1.example-site.co.'.repeat(50_000); // 1.75M and 1.05M chars with no separator
  let t = Date.now(); assert.equal(redactSensitive(hyphens, { oversize: 'scan' }).count, 0); assert.ok(Date.now() - t < 3000, `1.75M a-b- scanned in ${Date.now() - t} ms`);
  t = Date.now(); assert.equal(redactSensitive(dots, { oversize: 'scan' }).count, 0); assert.ok(Date.now() - t < 3000, `1.05M dotted scanned in ${Date.now() - t} ms`);
  t = Date.now(); assert.equal(red('a-b-'.repeat(250_000)), 'a-b-'.repeat(250_000)); assert.ok(Date.now() - t < 2000, `1M a-b- in the default mode took ${Date.now() - t} ms`);
  assert.equal(red('x postgres://u:pass@h y'), 'x postgres://u:[REDACTED:url]@h y');
});
test('subscript assignments and all-letter values under a YAML key', () => {
  assert.equal(red('os.environ["API_KEY"] = "abcd1234efgh"'), 'os.environ["API_KEY"] = "[REDACTED:named]"');
  assert.equal(red("config['password'] = 'hunter2hunter'"), "config['password'] = '[REDACTED:named]'");
  assert.equal(red('process.env[\\"DB_PASSWORD\\"] = \\"s3cretValue9\\"'), 'process.env[\\"DB_PASSWORD\\"] = \\"[REDACTED:named]\\"');
  assert.equal(red('IBKR_PASSWORD: MyTradingPass'), 'IBKR_PASSWORD: [REDACTED:named]');
  assert.equal(red('db_password: hunterhunter\r\nuser: gage'), 'db_password: [REDACTED:named]\r\nuser: gage');
  assert.equal(red('services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: correcthorsebattery\n      POSTGRES_USER: app'), 'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: [REDACTED:named]\n      POSTGRES_USER: app');
  assert.equal(red('- password: hunterhunter'), '- password: [REDACTED:named]');
  for (const same of ['const token = response', 'apiKey: apiKey,', 'apiKey: someIdentifier', 'token: string', 'password: required', 'a token: something else', 'secret = os.environ["APP_SECRET"]', 'x["token"] = response', '  token: AccessToken', '  password: undefined,'])
    assert.equal(red(same), same, same);
});
test('names that only contain a secret word are not secrets: tokenizers, token counts, file and type names', () => {
  for (const same of ['"tokenizer": "cl100k_base"', "tokenize='unicode61'", '"tokenUsage":"12.3k/200k"', 'tokens_file=out/tokens_2026.json', 'secretName: my-app-tls-2024', 'the tokenizer = tiktoken2 here', '--tokenizer=cl100k_base', 'tokenizer: bert-base-uncased',
    '"tokenizer_class": "GPT2TokenizerFast"', 'model_max_tokens=200k-context', 'token_limit=200k-context', 'TOKENIZERS_PARALLELISM=false1234', 'password_policy=min12chars', 'api_key_header=x-goog-api-key2'])
    assert.equal(red(same), same, same);
  // The same words as the end of a name, or followed by a qualifier that still names the secret, are redacted as before.
  for (const [input, want] of [['SECRET_KEY_BASE=abcdefgh1234', 'SECRET_KEY_BASE=[REDACTED:named]'], ['ALPACA_API_KEY_PAPER=PKabcdefgh1234', 'ALPACA_API_KEY_PAPER=[REDACTED:named]'], ['"secretKey":"abcd1234efgh"', '"secretKey":"[REDACTED:named]"'],
    ['API_KEYS=abcd1234,efgh5678', 'API_KEYS=[REDACTED:named]'], ['tokenizer_secret=abcd1234efgh', 'tokenizer_secret=[REDACTED:named]'], ['PRIVATE_KEY_B64=QUJDREVGR0g5', 'PRIVATE_KEY_B64=[REDACTED:named]']])
    assert.equal(red(input), want, input);
});
