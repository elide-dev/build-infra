const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');

const sha = 'a'.repeat(40);
const repo = 'elide-dev/toolchain';
const subject = {digest: {gitCommit: sha}, annotations: {source_refs: ['refs/heads/main']}};

const sourceType = 'https://github.com/slsa-framework/source-tool/source-provenance/v1';
function bundle(item, predicateType = 'https://slsa.dev/verification_summary/v1') {
  const statement = JSON.stringify({subject: [item], predicateType});
  return JSON.stringify({dsseEnvelope: {
    payloadType: 'application/vnd.in-toto+json', signatures: [{}],
    payload: Buffer.from(statement).toString('base64'),
  }});
}

function run(t, changes = {}) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'source-gate-'));
  t.after(() => fs.rmSync(dir, {recursive: true}));
  const file = name => path.join(dir, name);
  // Stub only the verifier process to test policy arguments and error handling.
  fs.writeFileSync(file('verifier'), '#!/bin/sh\necho "$@" >> calls\ntest "$1" != "$FAIL"\n', {mode: 0o755});
  fs.writeFileSync(file('source'), changes.source ?? bundle(subject, sourceType));
  fs.writeFileSync(file('summary'), changes.summary ?? bundle(subject));
  const result = spawnSync('python3', ['-I', path.join(__dirname, 'verify.py')], {
    cwd: dir, encoding: 'utf8', env: {
      PATH: process.env.PATH, VERIFIER: file('verifier'), FAIL: changes.fail ?? '',
      PROVENANCE: file('source'), VSA: file('summary'), GITHUB_OUTPUT: file('output'),
      GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, DEFAULT_BRANCH: 'main',
    },
  });
  const read = name => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : '';
  return {result, calls: read('calls'), outputs: read('output')};
}

test('pins trust, revision, policy and both level checks', t => {
  const {result, calls, outputs} = run(t);
  assert.equal(result.status, 0, result.stderr);
  const [source, vsa] = calls.trim().split('\n');
  for (const line of [source, vsa]) {
    assert.ok(line.includes('--require-signatures'));
    assert.ok(line.includes('--subject gitCommit:' + sha));
    assert.match(line, /sigstore::https:\/\/token\.actions\.githubusercontent\.com::https:\/\/github\.com\/slsa-framework\/actions\/\.github\/workflows\/compute_slsa_source\.yml@[a-f0-9]{40} /);
  }
  assert.ok(source.endsWith('--expected-repo https://github.com/' + repo + ' --expected-branch refs/heads/main --level 4'));
  assert.ok(vsa.includes('--resource git+https://github.com/' + repo));
  assert.ok(vsa.endsWith('--policy https://github.com/slsa-framework/source-policies/blob/main/policy/github.com/' + repo + '/source-policy.json --level SLSA_SOURCE_LEVEL_4'));
  const sourceHash = createHash('sha256').update(bundle(subject, sourceType)).digest('hex');
  const hash = createHash('sha256').update(bundle(subject)).digest('hex');
  assert.equal(outputs, 'commit=' + sha + '\nprovenance-sha256=' + sourceHash + '\nvsa-sha256=' + hash + '\n');
});

test('no outputs on verifier failures or ambiguous and mismatched evidence', t => {
  for (const opts of [{fail: 'source'}, {fail: 'vsa'}, {summary: '{}'},
    {summary: bundle(subject) + '\n' + bundle(subject)},
    {summary: bundle({...subject, annotations: {source_refs: ['refs/heads/dev']}})},
    {source: bundle(subject)}, {source: bundle({digest: {gitCommit: 'b'.repeat(40)}}, sourceType)}]) {
    const {result, outputs, calls} = run(t, opts);
    assert.notEqual(result.status, 0);
    assert.equal(outputs, '');
    if (!opts.fail) assert.equal(calls, '');
    if (opts.fail === 'source') assert.ok(!calls.includes('\nvsa '));
  }
});

test('selects an unambiguous branch pair from a mixed Git note', t => {
  const source = JSON.parse(bundle(subject, sourceType));
  const statement = JSON.parse(Buffer.from(source.dsseEnvelope.payload, 'base64'));
  statement.predicate = {branch: 'refs/heads/main'};
  source.dsseEnvelope.payload = Buffer.from(JSON.stringify(statement)).toString('base64');
  const record = JSON.stringify(source);
  const other = bundle({...subject, annotations: {source_refs: ['refs/heads/other']}});
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'source-notes-'));
  t.after(() => fs.rmSync(dir, {recursive: true}));
  const extract = (records, ok) => {
    const temp = fs.mkdtempSync(path.join(dir, 'case-'));
    fs.writeFileSync(path.join(temp, 'source-note.jsonl'), records.join('\n'));
    const result = spawnSync('python3', ['-I', path.join(__dirname, 'notes.py')], {
      env: {PATH: process.env.PATH, RUNNER_TEMP: temp, DEFAULT_BRANCH: 'main'}, encoding: 'utf8',
    });
    assert.equal(result.status === 0, ok, result.stderr);
    if (ok) {
      for (const [label, expected] of [['source', record], ['summary', bundle(subject)]]) {
        assert.equal(fs.readFileSync(path.join(temp, 'source-evidence', label + '.sigstore.json'), 'utf8'), expected);
      }
    }
  };
  extract([record, other, '', bundle(subject), record], true);
  extract([record, other], false);
  extract([bundle(subject)], false);
  extract([record, bundle(subject), bundle({...subject, digest: {gitCommit: 'other'}})], false);
});

test('rules check rejects partial protection and visible bypasses', t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'source-rules-'));
  t.after(() => fs.rmSync(dir, {recursive: true}));
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
case "$*" in
  *rules/branches/main) echo "$RULES";;
  *rulesets/1*) echo "$TAGS";;
  *rulesets*) echo '[[{"target":"tag","enforcement":"active","id":1}]]';;
  *) exit 1;;
esac
`, {mode: 0o755});
  const rules = [{type: 'deletion'}, {type: 'non_fast_forward'}, {type: 'pull_request', parameters: {
    required_approving_review_count: 1, require_code_owner_review: true,
    dismiss_stale_reviews_on_push: true, require_last_push_approval: true,
  }}];
  const tags = {conditions: {ref_name: {include: ['~ALL'], exclude: []}}, bypass_actors: [],
    rules: ['update', 'deletion', 'non_fast_forward'].map(type => ({type}))};
  function check(branch, tag, ok) {
    const result = spawnSync('bash', [path.join(__dirname, 'readiness.sh')], {env: {
      PATH: dir + ':' + process.env.PATH, DEFAULT_BRANCH: 'main', GITHUB_REPOSITORY: repo,
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary'), RULES: JSON.stringify(branch), TAGS: JSON.stringify(tag),
    }, encoding: 'utf8'});
    assert.equal(result.status === 0, ok, result.stderr);
  }
  check(rules, tags, true);
  check(rules.slice(1), tags, false);
  check(rules.slice(0, 2), tags, false);
  check(rules, {...tags, bypass_actors: [{}]}, false);
  check(rules, {...tags, conditions: {ref_name: {include: ['refs/tags/v*'], exclude: []}}}, false);
});
