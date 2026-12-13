const test = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');

test('signs qualified files, including nested paths, and rejects linked inputs', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'asset-sign-'));
  const env = {...process.env, GNUPGHOME: path.join(root, 'keyring')};
  const opts = {env, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8'};
  t.after(() => {
    try {
      execFileSync('gpgconf', ['--kill', 'gpg-agent'], opts);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
  mkdirSync(env.GNUPGHOME, {mode: 0o700});
  const gpg = (...args) => execFileSync('gpg', ['--batch', ...args], opts);
  env.SIGNING_PASSPHRASE = 'fixture passphrase';
  const unlock = ['--pinentry-mode', 'loopback', '--passphrase', env.SIGNING_PASSPHRASE];
  gpg(...unlock, '--quick-generate-key', 'Test <test@example.org>', 'ed25519', 'sign', '1d');
  env.SIGNING_FINGERPRINT = gpg('--with-colons', '--list-secret-keys')
    .split('\n').find(record => record.startsWith('fpr:')).split(':')[9];
  env.SIGNING_KEY = gpg(...unlock, '--armor', '--export-secret-keys', env.SIGNING_FINGERPRINT);
  const assets = path.join(root, 'assets');
  const file = path.join(assets, 'build', 'archive 1.zip');
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, 'release candidate');
  const sign = destination => execFileSync('bash', [
    path.join(__dirname, 'sign-assets.sh'), assets, path.join(root, destination),
  ], opts);
  sign('signed');
  const signature = path.join(root, 'signed', 'signatures', 'build', 'archive 1.zip.asc');
  gpg('--verify', signature, file);
  writeFileSync(file, 'modified');
  assert.throws(() => gpg('--verify', signature, file));
  symlinkSync(file, path.join(assets, 'alias'));
  assert.throws(() => sign('linked'));
});
