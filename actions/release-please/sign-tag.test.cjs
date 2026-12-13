const test = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {mkdtempSync, readFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');

test('creates a verifiable tag and refuses conflicting or substituted tags on retry', t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'release-test-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  const key = name => {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(cwd, name)]);
    return readFileSync(path.join(cwd, name), 'utf8');
  };
  const secret = key('release');
  const remote = path.join(cwd, 'origin.git');
  git('init', '--bare', remote);
  git('init', '-b', 'main', '.');
  git('config', 'user.name', 'Example');
  git('config', 'user.email', 'example@example.org');
  git('config', 'commit.gpgsign', 'false');
  git('commit', '--allow-empty', '-m', 'release');
  const sha = git('rev-parse', 'HEAD');
  git('push', remote, 'main');
  const sign = (tag, commit = sha, privateKey = secret) => execFileSync('bash', [
    path.join(__dirname, 'sign-tag.sh'), remote, tag, commit,
  ], {cwd, stdio: 'pipe', env: {...process.env, TAG_SIGNING_KEY: privateKey}});

  sign('core/v1.2.3');
  const ref = 'refs/tags/core/v1.2.3';
  const original = git('--git-dir', remote, 'rev-parse', ref);
  assert.equal(git('--git-dir', remote, 'rev-parse', ref + '^{}'), sha);
  sign('core/v1.2.3');
  assert.throws(() => sign('core/v1.2.3', '0'.repeat(40)));
  assert.throws(() => sign('core/v1.2.3', sha, key('untrusted')));
  git('--git-dir', remote, 'update-ref', 'refs/tags/alias', original);
  assert.throws(() => sign('alias'));
  git('--git-dir', remote, 'update-ref', 'refs/tags/lightweight', sha);
  assert.throws(() => sign('lightweight'));
  assert.equal(git('--git-dir', remote, 'rev-parse', ref), original);
});

test('signs and retries elidebot OpenPGP tags using a passphrase-protected signing subkey', t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'elidebot-test-'));
  const env = {...process.env, GNUPGHOME: cwd, TAG_SIGNING_FORMAT: 'openpgp', TAG_SIGNING_PASSPHRASE: 'test fixture'};
  const opts = {cwd, env, encoding: 'utf8', stdio: 'pipe'};
  t.after(() => {
    execFileSync('gpgconf', ['--kill', 'gpg-agent'], opts);
    rmSync(cwd, {recursive: true, force: true});
  });
  const git = (...args) => execFileSync('git', args, opts).trim();
  const gpg = (...args) => execFileSync('gpg', ['--batch', '--pinentry-mode', 'loopback',
    '--passphrase', env.TAG_SIGNING_PASSPHRASE, ...args], opts);
  const fingerprints = () => gpg('--with-colons', '--list-secret-keys').split('\n')
    .filter(record => record.startsWith('fpr:')).map(record => record.split(':')[9]);
  gpg('--quick-generate-key', 'elidebot <elidebot@elide.dev>', 'ed25519', 'cert', '1d');
  const [primary] = fingerprints();
  gpg('--quick-add-key', primary, 'ed25519', 'sign', '1d');
  env.TAG_SIGNING_FINGERPRINT = fingerprints()[1];
  env.TAG_SIGNING_KEY = gpg('--armor', '--export-secret-subkeys', primary);
  const remote = path.join(cwd, 'remote.git');
  git('init', '--bare', remote);
  git('init', '-b', 'main', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-m', 'release');
  const commit = git('rev-parse', 'HEAD');
  git('push', remote, 'main');
  const sign = () => execFileSync('bash', [path.join(__dirname, 'sign-tag.sh'), remote, 'v1', commit], opts);
  sign();
  assert.equal(git('--git-dir', remote, 'for-each-ref', '--format=%(taggername) %(taggeremail)', 'refs/tags/v1'),
    'elidebot <elidebot@elide.dev>');
  git('--git-dir', remote, 'verify-tag', 'v1');
  sign();
  env.TAG_SIGNING_FINGERPRINT = primary;
  assert.throws(sign);
});
