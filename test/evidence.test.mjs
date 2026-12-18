import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../dist/index.js', import.meta.url));
async function setup(t, stateName = 'private') {
  const root = mkdtempSync(join(tmpdir(), 'sj-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const state = join(root, stateName);
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const put = (name, text) => writeFileSync(join(cwd, name), text);
  git('init', '-q');
  put('demo.txt', 'old\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  const run = async (mode, expected, task = 'T-1', env = {}) => {
    const result = await promisify(execFile)(process.execPath, [bin, 'evidence', mode, state, task], {
      cwd, env: { ...process.env, SECONDJUDGE_ENHANCED_VERIFICATION: 'true',
        SECONDJUDGE_PROVIDER: 'invalid', TEST_PRIVATE_SENTINEL: 'hidden', ...env },
    }).catch(err => err);
    assert.equal(result.code ?? 0, expected, result.stderr || result.stdout);
    return result.stdout + result.stderr;
  };
  await run('init', 0);
  const config = join(state, 'policy.json');
  const policy = { ...JSON.parse(readFileSync(config, 'utf8')), request: 'Update demo', claims: ['demo now says new'],
    checks: [[process.execPath, '-e', 'if (process.env.TEST_PRIVATE_SENTINEL) process.exit(3); console.log("observed result")']] };
  const save = () => writeFileSync(config, JSON.stringify(policy));
  save();
  put('demo.txt', 'new\n');
  return { root, cwd, put, git, run, policy, save, receipt: join(state, 'receipt.json') };
}

const gateAnswers = {
  correctness: { score: 2, confidence: .95 }, spec_match: { score: 2, confidence: .95 },
  test_gap: { score: 0, confidence: .95 }, blast_radius: { score: 0, confidence: .95 }, safe_to_apply: { noul: .95 },
  claim_0: { choice: 'verified', confidence: .95, probabilities: { verified: .95, contradicted: .03, unsupported: .02 } },
};

async function endpoint(t, fixture) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    requests.push({ raw, url: req.url, auth: req.headers.authorization });
    if (server.redirect) res.writeHead(307, { Location: '/elsewhere' });
    res.end(JSON.stringify({ answers: server.answers }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  fixture.policy.local = { port: server.address().port, model: 'fixture' };
  fixture.save();
  server.answers = structuredClone(gateAnswers);
  return { server, requests };
}

async function cloudEndpoint(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    requests.push({ raw, body: JSON.parse(raw || '{}'), url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'mock-model', answers: structuredClone(gateAnswers) }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { server, requests, baseURL: `http://127.0.0.1:${server.address().port}` };
}

test('offline proof retains hashes only and never approves claims; detects tampering and policy edits', async t => {
  const { run, receipt, policy, save } = await setup(t);
  assert.match(await run('run', 2), /No model called/);
  await run('verify', 2);
  await run('verify', 1, 'T-2');
  const raw = readFileSync(receipt, 'utf8');
  assert.doesNotMatch(raw, /observed result|demo.txt|demo now/);
  writeFileSync(receipt, raw.replace('checks_only', 'approved'));
  assert.match(await run('verify', 1), /invalid receipt/);
  writeFileSync(receipt, raw);
  policy.claims = ['other claim']; save();
  assert.match(await run('verify', 1), /changed/);
});

test('local review binds staged and new files, actual check output and exact external copies; verify is offline', async t => {
  const f = await setup(t);
  f.git('add', 'demo.txt');
  f.put('added.txt', 'brand new file');
  writeFileSync(join(f.root, 'copy.txt'), 'new\n');
  f.policy.files = [{ root: f.root, file: 'copy.txt', matches: 'demo.txt' }];
  const { requests } = await endpoint(t, f);
  assert.match(await f.run('run', 0), /approved by local review/);
  await f.run('verify', 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/decisions');
  assert.equal(requests[0].auth, undefined);
  const { state } = JSON.parse(requests[0].raw);
  assert.match(state.diff, /brand new file/);
  assert.match(state.diff, /\+new/);
  // Exact copies of diff and check output are referenced once instead of sent twice.
  assert.equal(state.evidence[0].ref, "diff");
  assert.equal(state.evidence[1].ref, "tests");
  assert.match(state.tests, /exit 0:\nobserved result/);
  assert.match(state.evidence[2].text, /copy.txt SHA256/);
  assert.match(state.evidence_reference_rule, /Evidence items with ref/);
  f.put('added.txt', 'different');
  assert.match(await f.run('verify', 1), /changed/);
  f.put('added.txt', 'brand new file');
  writeFileSync(join(f.root, 'copy.txt'), 'outdated');
  assert.match(await f.run('verify', 1), /differs/);
  assert.equal(requests.length, 1);
});

test('a failed rerun invalidates approval even when the check prints PASS; concurrent edits fail', async t => {
  const f = await setup(t);
  const { requests } = await endpoint(t, f);
  await f.run('run', 0);
  const previous = f.policy.checks;
  f.policy.checks = [[process.execPath, '-e', 'console.log("PASS");process.exit(4)']]; f.save();
  assert.match(await f.run('run', 1), /exit 4/);
  f.policy.checks = previous; f.save();
  await f.run('verify', 1);
  f.policy.checks = [[process.execPath, '-e', 'require("fs").writeFileSync("demo.txt","later");console.log("ok")']]; f.save();
  assert.match(await f.run('run', 1), /changed/);
  assert.equal(requests.length, 1);
});

test('private, oversized, binary and linked inputs never reach the endpoint', async t => {
  const f = await setup(t);
  const { requests } = await endpoint(t, f);
  for (const [name, bytes] of [['.env.local', 'synthetic'], ['log', 'x'.repeat(51000)], ['data', Buffer.from([0,1])]]) {
    f.put(name, bytes);
    await f.run('run', 1);
    rmSync(join(f.cwd, name));
  }
  f.policy.files = [{ root: f.root, file: '../demo.txt' }]; f.save();
  await f.run('run', 1);
  symlinkSync(f.cwd, join(f.root, 'link'), 'junction');
  f.policy.files = [{ root: f.root, file: 'link/demo.txt' }]; f.save();
  await f.run('run', 1);
  f.policy.files = [];
  f.policy.checks = [[process.execPath, '-e', 'console.log("password"+"=synthetic_value")']]; f.save();
  const msg = await f.run('run', 1);
  assert.match(msg, /Sensitive/);
  assert.doesNotMatch(msg, /synthetic_value/);
  assert.equal(requests.length, 0);
});

test('rejects incomplete review, unsupported claims, redirects and arbitrary provider URLs', async t => {
  const f = await setup(t);
  const { requests, server } = await endpoint(t, f);
  server.answers.claim_0 = { choice: 'unsupported', confidence: .95, probabilities: { unsupported: .95, verified: .03, contradicted: .02 } };
  await f.run('run', 1);
  server.answers = {};
  await f.run('run', 1);
  server.redirect = true;
  await f.run('run', 1);
  f.policy.local.url = 'https://example.invalid'; f.save();
  await f.run('run', 1);
  assert.equal(requests.length, 3);
});


test('explicit local MCP provider ignores cloud routing and rejects invalid ports and redirects', async t => {
  const f = await setup(t);
  const { server, requests } = await endpoint(t, f);
  const url = new URL('../dist/provider.js', import.meta.url).href;
  const script = `import {askDecisionModel} from ${JSON.stringify(url)};
    const result = await askDecisionModel({sample:'local'}, {}, 'fixture');
    console.log(result.provider);`;
  const call = (port) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, SECONDJUDGE_PROVIDER: 'local', SECONDJUDGE_LOCAL_PORT: String(port),
      SECONDJUDGE_API_BASE_URL: 'https://example.invalid', SECONDJUDGE_API_KEY: ['fixture', 'only'].join('-') },
  });
  assert.match((await call(f.policy.local.port)).stdout, /local/);
  await assert.rejects(call('80/path'));
  server.redirect = true;
  await assert.rejects(call(f.policy.local.port));
  assert.equal(requests.length, 2);
  assert.equal(requests[0].auth, undefined);
});

test('zero discovered tests and help flags cannot produce an approval exit code', async t => {
  const f = await setup(t);
  f.policy.checks = [[process.execPath, '-e', 'console.log("# tests 0")']];
  const { requests } = await endpoint(t, f);
  assert.match(await f.run('run', 1), /no tests/i);
  await f.run('verify', 1, '--help');
  assert.equal(requests.length, 0);
});

test('partial staging blocks review when the tested and staged versions differ', async t => {
  const f = await setup(t);
  const { requests } = await endpoint(t, f);
  f.git('add', 'demo.txt');
  f.put('demo.txt', 'edited after staging\n');
  assert.match(await f.run('run', 1), /staged and working/i);
  assert.equal(requests.length, 0);
  f.git('add', 'demo.txt');
  await f.run('run', 0);
  f.git('restore', '--staged', 'demo.txt');
  assert.match(await f.run('verify', 1), /changed/);
});

test('an authentic approval expires after 15 minutes and future receipts fail', async t => {
  const f = await setup(t);
  const { requests } = await endpoint(t, f);
  await f.run('run', 0);
  const { at } = JSON.parse(JSON.parse(readFileSync(f.receipt, 'utf8')).payload);
  const module = new URL('../dist/evidence.js', import.meta.url).href;
  for (const delta of [-1, 900001]) {
    const script = `import { evidenceCli } from ${JSON.stringify(module)};
      Date.now = () => ${at + delta};
      process.exitCode = await evidenceCli(['verify', ${JSON.stringify(join(f.root, 'private'))}, 'T-1']);`;
    const err = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
      cwd: f.cwd, env: { ...process.env, SECONDJUDGE_ENHANCED_VERIFICATION: 'true' },
    }).catch(e => e);
    assert.equal(err.code, 1);
    assert.match(err.stderr, /expired/);
  }
  assert.equal(requests.length, 1);
});

test('Enhanced Verification is disabled by default and stays local without explicit cloud permission', async t => {
  const f = await setup(t);
  const env = { ...process.env };
  delete env.SECONDJUDGE_ENHANCED_VERIFICATION;
  const disabled = await promisify(execFile)(process.execPath, [bin, 'evidence', 'verify', join(f.root, 'private'), 'T-1'], {
    cwd: f.cwd, env,
  }).catch(err => err);
  assert.equal(disabled.code, 1);
  assert.match(disabled.stderr, /Enhanced Verification is disabled/);
  assert.match(await f.run('run', 1, 'T-1', { SECONDJUDGE_ENHANCED_VERIFICATION: 'maybe' }), /SECONDJUDGE_ENHANCED_VERIFICATION must be/);
  assert.match(await f.run('run', 1, 'T-1', { SECONDJUDGE_EVIDENCE_SHARING: 'public' }), /SECONDJUDGE_EVIDENCE_SHARING must be local or cloud/);
  const { requests, baseURL } = await cloudEndpoint(t);
  assert.match(await f.run('run', 2, 'T-1', {
    SECONDJUDGE_EVIDENCE_SHARING: 'local', SECONDJUDGE_PROVIDER: 'openrouter',
    SECONDJUDGE_OPENROUTER_BASE_URL: baseURL, OPENROUTER_API_KEY: 'sk-or-fixture-key',
  }), /No model called/);
  assert.equal(requests.length, 0);
});

test('explicit cloud review uses the configured provider and requires ZDR on OpenRouter', async t => {
  const f = await setup(t);
  const { requests, baseURL } = await cloudEndpoint(t);
  const env = {
    SECONDJUDGE_PROVIDER: 'openrouter', SECONDJUDGE_OPENROUTER_BASE_URL: baseURL,
    OPENROUTER_API_KEY: 'sk-or-fixture-key', SECONDJUDGE_EVIDENCE_SHARING: 'cloud',
    SECONDJUDGE_REQUIRE_ZDR: 'true',
  };
  assert.match(await f.run('run', 0, 'T-1', env), /approved by cloud review \(openrouter\/mock-model\)/);
  await f.run('verify', 0, 'T-1', env);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/alpha/decisions');
  assert.equal(requests[0].auth, 'Bearer sk-or-fixture-key');
  assert.deepEqual(requests[0].body.provider, { zdr: true });
  assert.match(requests[0].body.state.diff, /\+new/);
  assert.match(JSON.stringify(requests[0].body.state), /demo now says new/);
  const raw = readFileSync(f.receipt, 'utf8');
  assert.equal(JSON.parse(JSON.parse(raw).payload).review, 'cloud');
  assert.doesNotMatch(raw, /sk-or-fixture-key|observed result|demo\.txt|demo now/);
  assert.match(await f.run('verify', 1, 'T-1', { ...env, SECONDJUDGE_EVIDENCE_SHARING: 'local' }), /invalid receipt/);
  assert.equal(requests.length, 1);

  await f.run('run', 0, 'T-1', { ...env, SECONDJUDGE_REQUIRE_ZDR: 'false' });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.provider, undefined);
});

test('ZDR requirement fails closed before transfer for unsupported routes and unverified Vercel retention', async t => {
  const f = await setup(t);
  const { requests, baseURL } = await cloudEndpoint(t);
  const common = { SECONDJUDGE_EVIDENCE_SHARING: 'cloud', SECONDJUDGE_REQUIRE_ZDR: 'true' };
  assert.match(await f.run('run', 1, 'T-1', {
    ...common, SECONDJUDGE_PROVIDER: 'compatible', SECONDJUDGE_API_KEY: 'fixture-key', SECONDJUDGE_API_BASE_URL: baseURL,
  }), /SECONDJUDGE_REQUIRE_ZDR=true is not supported for provider "compatible"/);
  assert.match(await f.run('run', 1, 'T-1', {
    ...common, SECONDJUDGE_PROVIDER: 'vercel', AI_GATEWAY_API_KEY: 'fixture-key',
  }), /SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION=true/);
  assert.equal(requests.length, 0);
  const { zdrEnforcementError } = await import(new URL('../dist/config.js', import.meta.url));
  assert.equal(zdrEnforcementError('vercel', {
    SECONDJUDGE_REQUIRE_ZDR: 'true', SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION: 'true',
  }), null);
  assert.equal(zdrEnforcementError('openrouter', { SECONDJUDGE_REQUIRE_ZDR: 'true' }), null);
});

test('cloud approval is invalidated when ZDR, requested model, provider or endpoint changes', async t => {
  const f = await setup(t);
  const { requests, baseURL } = await cloudEndpoint(t);
  const env = {
    SECONDJUDGE_PROVIDER: 'openrouter', SECONDJUDGE_OPENROUTER_BASE_URL: baseURL,
    OPENROUTER_API_KEY: 'sk-or-fixture-key', SECONDJUDGE_EVIDENCE_SHARING: 'cloud',
    SECONDJUDGE_REQUIRE_ZDR: 'false', SECONDJUDGE_MCP_MODEL: 'jev-1.16.0',
  };
  assert.match(await f.run('run', 0, 'T-1', env), /approved by cloud review/);
  assert.equal(requests[0].body.provider, undefined);
  assert.match(await f.run('verify', 1, 'T-1', { ...env, SECONDJUDGE_REQUIRE_ZDR: 'true' }), /Review settings changed/);
  assert.match(await f.run('verify', 1, 'T-1', { ...env, SECONDJUDGE_MCP_MODEL: 'other-model' }), /Review settings changed/);
  assert.match(await f.run('verify', 1, 'T-1', {
    SECONDJUDGE_PROVIDER: 'compatible', SECONDJUDGE_API_KEY: 'fixture-key',
    SECONDJUDGE_API_BASE_URL: baseURL, SECONDJUDGE_EVIDENCE_SHARING: 'cloud', SECONDJUDGE_REQUIRE_ZDR: 'false',
  }), /Review settings changed/);
  assert.match(await f.run('verify', 1, 'T-1', { ...env, SECONDJUDGE_OPENROUTER_BASE_URL: baseURL + '/elsewhere' }), /Review settings changed/);
  assert.equal(requests.length, 1);
  await f.run('verify', 0, 'T-1', env);
});

test('commit verification rejects untracked required files and verifies the committed tree cleanly', async t => {
  const f = await setup(t);
  f.policy.target = 'commit';
  f.policy.checks = [[process.execPath, '-e',
    'require("fs").readFileSync("demo.txt"); require("fs").readFileSync("required.txt"); console.log("observed result")']];
  f.save();
  const { requests } = await endpoint(t, f);
  assert.match(await f.run('run', 1), /Commit verification requires all changes to be staged/);
  f.git('add', 'demo.txt');
  f.put('required.txt', 'required for the check');
  assert.match(await f.run('run', 1), /Commit verification requires no untracked files/);
  f.git('add', 'required.txt');
  await f.run('run', 0);
  await f.run('verify', 0);
  f.git('-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'change');
  await f.run('verify', 1);
  await f.run('run', 0);
  await f.run('verify', 0);
  assert.equal(requests.length, 2);
});

test('OpenCode Done verifies signed approval offline and blocks missing, checks-only, stale and tampered receipts', async t => {
  const f = await setup(t, 'T-1');
  const board = join(f.root, 'separate board');
  const tasks = join(board, 'backlog', 'tasks');
  mkdirSync(tasks, { recursive: true });
  const note = '🧑‍⚖️ Second Judge: ✅ Checked and approved (secondjudge_gate; 1/1 statements confirmed)';
  writeFileSync(join(tasks, 't-1 - Demo.md'), '---\nid: T-1\nstatus: In Progress\n---\n' + note);
  const settings = {
    HOME: f.root, USERPROFILE: f.root, SECONDJUDGE_ENHANCED_VERIFICATION: 'true',
    SECONDJUDGE_EVIDENCE_CLI: bin, SECONDJUDGE_EVIDENCE_ROOT: f.root,
    SECONDJUDGE_BACKLOG_ROOT: board, SECONDJUDGE_EVIDENCE_REPO: f.cwd,
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    process.env[key] = value;
  }
  const { default: plugin } = await import('../examples/opencode-gate/secondjudge-gate.js');
  const hooks = new Map();
  await plugin.setup({ directory: board, tool: { hook: (name, fn) => hooks.set(name, fn) } });
  const done = (command = 'backlog task edit t-1 --status="Done"') =>
    hooks.get('execute.before')({ tool: 'shell', sessionID: 'fixture', input: { command } });
  await assert.rejects(done('backlog task edit T-2 -s Done'), /blocked/);
  await assert.rejects(done('backlog task edit T-1 -sDone'), /separate command/);
  await assert.rejects(done('backlog task edit T-1 -s=Done'), /signed approval/);
  delete process.env.SECONDJUDGE_EVIDENCE_CLI;
  await assert.rejects(done(), /signed approval/);
  process.env.SECONDJUDGE_EVIDENCE_CLI = bin;
  await assert.rejects(done('backlog task edit T-1 -s Done; echo ok'), /separate command/);
  await assert.rejects(done(), /signed approval/);
  await f.run('run', 2);
  await assert.rejects(done(), /signed approval/);
  const { server, requests } = await endpoint(t, f);
  await f.run('run', 0);
  server.close();
  await done();
  const taskFile = join(tasks, 't-1 - Demo.md');
  const original = readFileSync(taskFile, 'utf8');
  writeFileSync(taskFile, original.replace('id: T-1', 'id: T-2'));
  await assert.rejects(done(), /signed approval/);
  writeFileSync(taskFile, original);
  const duplicate = join(tasks, 'T-1 - Duplicate.md');
  writeFileSync(duplicate, original);
  await assert.rejects(done(), /signed approval/);
  rmSync(duplicate);
  process.env.SECONDJUDGE_EVIDENCE_REPO = board;
  await assert.rejects(done(), /signed approval/);
  process.env.SECONDJUDGE_EVIDENCE_REPO = f.cwd;
  const busy = join(f.root, 'T-1', 'busy');
  mkdirSync(busy);
  await assert.rejects(done(), /signed approval/);
  rmSync(busy, { recursive: true });
  await done('backlog task edit T-1 -s Done');
  assert.equal(requests.length, 1);
  f.put('demo.txt', 'changed again\n');
  await assert.rejects(done(), /signed approval/);
  f.put('demo.txt', 'new\n');
  writeFileSync(f.receipt, '{}');
  await assert.rejects(done(), /signed approval/);
});

test('retention requires one matching Done task with valid, sufficiently old dates', async t => {
  const { closedBy } = await import('../dist/task-retention.js');
  const root = mkdtempSync(join(tmpdir(), 'sj-board-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tasks = join(root, '.backlog', 'tasks');
  mkdirSync(tasks, { recursive: true });
  const check = () => closedBy(root, 'T-1', Date.parse('2026-05-08T00:00:00Z'));
  const header = 'id: T-1\nstatus: Done\nupdated_date: 2026-05-08T00:00:00Z';
  const write = text => writeFileSync(join(tasks, 't-1.md'), '---\n' + text + '\n---\nstatus: Done');
  assert.equal(check(), false);
  for (const text of ['id: T-1\nstatus: Done', header.replace('T-1', 'T-10'), header.replace('Done', 'Blocked'),
    header + '\nstatus: Waiting', header.replace('05-08', '02-30'), header + '\ncompleted_date: 2026-05-09T00:00:00Z']) {
    write(text);
    assert.equal(check(), false, text);
  }
  write(header);
  assert.equal(check(), true);
  writeFileSync(join(tasks, 'T-1 - Duplicate.md'), '---\n' + header + '\n---');
  assert.equal(check(), false);
});

test('evidence clean removes only expired recognized private state and supports dry-run', async t => {
  const f = await setup(t);
  const parent = join(f.root, 'store');
  const dirs = [['old', 'C-1'], ['recent', 'C-2'], ['busy', 'C-3'], ['unknown', 'C-4']];
  mkdirSync(parent, { recursive: true });
  for (const [folder, task] of dirs) {
    const result = await promisify(execFile)(process.execPath, [bin, 'evidence', 'init', join(parent, folder), task], {
      cwd: f.cwd, env: { ...process.env, SECONDJUDGE_ENHANCED_VERIFICATION: 'true' },
    }).catch(error => error);
    assert.equal(result.code ?? 0, 0, result.stderr);
  }
  const oldTime = new Date(Date.now() - 8 * 86_400_000);
  const tasks = join(f.cwd, 'backlog', 'tasks');
  mkdirSync(tasks, { recursive: true });
  const update = (task, status, date = oldTime.toISOString()) => writeFileSync(join(tasks, task + ' - Demo.md'),
    "---\nid: " + task + "\nstatus: " + status + "\nupdated_date: '" + date + "'\n---\n");
  for (const [, task] of dirs) update(task, 'Done');
  const age = name => {
    for (const file of readdirSync(join(parent, name))) utimesSync(join(parent, name, file), oldTime, oldTime);
  };
  age('old');
  age('busy');
  mkdirSync(join(parent, 'busy', 'busy'));
  writeFileSync(join(parent, 'unknown', 'notes.txt'), 'keep');
  age('unknown');
  const clean = async (args, expected = 0, settings = {}) => {
    const result = await promisify(execFile)(process.execPath, [bin, 'evidence', 'clean', parent, ...args], {
      cwd: f.cwd, env: { ...process.env, SECONDJUDGE_ENHANCED_VERIFICATION: 'true', SECONDJUDGE_BACKLOG_ROOT: f.cwd, SECONDJUDGE_EVIDENCE_REPO: f.cwd, ...settings },
    }).catch(error => error);
    assert.equal(result.code ?? 0, expected, result.stderr || result.stdout);
    return result.stdout + result.stderr;
  };
  const other = { SECONDJUDGE_BACKLOG_ROOT: f.root, SECONDJUDGE_EVIDENCE_REPO: f.root };
  assert.match(await clean([], 1, other), /reviewed repository/);
  assert.match(await clean([], 0, { ...other, SECONDJUDGE_EVIDENCE_REPO: f.cwd }), /removed 0 expired/);
  for (const [status, date] of [['In Progress'], ['Waiting'], ['Done', new Date().toISOString()], ['Done', 'unknown']]) {
    update('C-1', status, date);
    assert.match(await clean([]), /removed 0 expired/);
    assert.ok(existsSync(join(parent, 'old', 'policy.json')));
  }
  update('C-1', 'Done');
  assert.match(await clean(['--older-than', '7d', '--dry-run']), /would remove 1 expired private state directory; kept 3/);
  update('C-1', 'In Progress');
  assert.match(await clean([]), /removed 0 expired/);
  update('C-1', 'Done');
  assert.equal(existsSync(join(parent, 'old')), true);
  assert.match(await clean(['--older-than', '7d']), /removed 1 expired private state directory; kept 3/);
  assert.equal(existsSync(join(parent, 'old')), false);
  assert.ok(existsSync(join(parent, 'recent')));
  assert.ok(existsSync(join(parent, 'busy')));
  assert.ok(existsSync(join(parent, 'unknown')));
  assert.match(await clean(['--older-than', '0d']), /removed 1 expired private state directory; kept 2/);
  assert.equal(existsSync(join(parent, 'recent')), false);
  assert.match(await clean(['--older-than', 'week'], 1), /older-than/);
});
