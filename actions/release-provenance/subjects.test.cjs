const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {spawnSync} = require('node:child_process');

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), 'subjects-'));
  t.after(() => fs.rmSync(cwd, {recursive: true}));
  const file = name => path.join(cwd, name);
  fs.mkdirSync(file('dist'));
  fs.writeFileSync(file('dist/a.jar'), 'abc');
  const env = {
    MODE: 'attest', ASSETS: 'dist', EVIDENCE: 'proof', PREFIX: 'test',
    REBUILD: '', SIGNER: '', SIGNING_RUNNER: 'github-hosted',
    RUNNER_TEMP: cwd, GITHUB_OUTPUT: file('output'), PATH: cwd + ':' + process.env.PATH,
    GITHUB_REPOSITORY: 'elide-dev/example', GITHUB_REF: 'refs/tags/v1', GITHUB_SHA: 'a'.repeat(40),
  };
  function run(overrides = {}, ok = true) {
    const result = spawnSync('python3', ['-I', path.join(__dirname, 'subjects.py')],
      {cwd, env: {...env, ...overrides}, encoding: 'utf8'});
    assert.equal(result.status === 0, ok, result.stderr);
  }
  return {file, run};
}

const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

test('hashes bytes and requires matching independent file sets', t => {
  const {file, run} = fixture(t);
  fs.cpSync(file('dist'), file('other'), {recursive: true});
  run({REBUILD: 'other'});
  const sums = fs.readFileSync(file('output'), 'utf8').trim().split('=')[1];
  assert.equal(fs.readFileSync(sums, 'utf8'), digest + '  a.jar\n');
  run({REBUILD: 'dist'}, false);
  fs.writeFileSync(file('other/b'), 'extra');
  run({REBUILD: 'other'}, false);
  fs.unlinkSync(file('other/b'));
  fs.writeFileSync(file('other/a.jar'), 'different');
  run({REBUILD: 'other'}, false);
});

test('rejects unsafe inputs before signing', t => {
  const {file, run} = fixture(t);
  for (const bad of [{SIGNING_RUNNER: 'self-hosted'}, {MODE: 'other'}, {PREFIX: '../x'},
    {EVIDENCE: 'dist/proof'}]) run(bad, false);
  fs.unlinkSync(file('dist/a.jar'));
  run({}, false);
  for (const name of ['bad\nname', 'test.sigstore.json', '-arg', '.hidden']) {
    fs.writeFileSync(file('dist/' + name), 'x');
    run({}, false);
    fs.unlinkSync(file('dist/' + name));
  }
  fs.symlinkSync('/etc/hosts', file('dist/link'));
  run({}, false);
  assert.equal(fs.existsSync(file('output')), false);
});

test('requires authenticated exact subjects, envelope and workflow identity', t => {
  const {file, run} = fixture(t);
  fs.mkdirSync(file('proof'));
  fs.writeFileSync(file('proof/test.sigstore.json'), '{"dsseEnvelope":{}}');
  fs.writeFileSync(file('proof/test.intoto.jsonl'), '{}');
  fs.writeFileSync(file('gh'), '#!/bin/sh\nprintf "%s\\n" "$@" > args\ncat response\nexit "$EXIT"\n', {mode: 0o755});
  const subject = [{name: 'a.jar', digest: {sha256: digest}}];
  fs.writeFileSync(file('response'), JSON.stringify([{verificationResult: {statement: {subject}}}]));
  const verify = {MODE: 'verify', SIGNER: 'build.yml', EXIT: '0'};
  run(verify);
  const args = fs.readFileSync(file('args'), 'utf8').trim().split('\n');
  assert.deepEqual(args.slice(3), ['--bundle', 'proof/test.sigstore.json', '--repo',
    'elide-dev/example', '--format', 'json', '--signer-workflow',
    'elide-dev/example/.github/workflows/build.yml', '--signer-digest', 'a'.repeat(40),
    '--source-digest', 'a'.repeat(40), '--source-ref', 'refs/tags/v1',
    '--predicate-type', 'https://slsa.dev/provenance/v1', '--deny-self-hosted-runners']);
  run({...verify, EXIT: '1'}, false);
  run({...verify, SIGNER: ''}, false);
  fs.writeFileSync(file('dist/extra'), 'abc');
  run(verify, false);
  fs.unlinkSync(file('dist/extra'));
  fs.writeFileSync(file('dist/a.jar'), 'changed');
  run(verify, false);
  fs.writeFileSync(file('dist/a.jar'), 'abc');
  fs.writeFileSync(file('proof/test.intoto.jsonl'), '{"changed":true}');
  run(verify, false);
});

test('qualify requires two signed builds over exactly the reviewed inputs and bytes', t => {
  const {file, run} = fixture(t);
  fs.cpSync(file('dist'), file('other'), {recursive: true});
  fs.mkdirSync(file('proof'));
  fs.writeFileSync(file('gh'), '#!/bin/sh\ncat "$5"\nexit "$EXIT"\n', {mode: 0o755});
  const policy = {
    workflow: 'elide-dev/example/.github/workflows/build.yml', revision: 'c'.repeat(40),
    builder: 'https://example.org/builder', buildType: 'https://example.org/offline',
    inputs: {'https://example.org/compiler': digest}, externalParameters: {platform: 'linux'},
  };
  const env = {MODE: 'qualify', REBUILD: 'other', BUILDER_POLICY: JSON.stringify(policy), EXIT: '0'};
  function write(name, id, extra = {}) {
    const statement = {
      subject: [{name: 'a.jar', digest: {sha256: digest}}],
      predicate: {
        buildDefinition: {
          buildType: policy.buildType, externalParameters: policy.externalParameters,
          resolvedDependencies: [
            {uri: 'git+https://github.com/elide-dev/example@refs/tags/v1', digest: {gitCommit: 'a'.repeat(40)}},
            {uri: 'https://example.org/compiler', digest: {sha256: digest}},
          ], ...extra,
        },
        runDetails: {builder: {id: policy.builder}, metadata: {invocationId: id}},
      },
    };
    fs.writeFileSync(file('proof/' + name + '.sigstore.json'), JSON.stringify([{verificationResult: {statement}}]));
  }
  write('primary', '1');
  write('rebuild', '2');
  run(env);
  run({...env, EXIT: '1'}, false);
  run({...env, BUILDER_POLICY: ''}, false);
  run({...env, REBUILD: ''}, false);
  write('rebuild', '1');
  run(env, false);
  for (const change of [{resolvedDependencies: []}, {buildType: 'other'}, {externalParameters: {}}]) {
    write('rebuild', '2', change);
    run(env, false);
  }
  write('rebuild', '2');
  fs.writeFileSync(file('other/a.jar'), 'tampered');
  run(env, false);
});
