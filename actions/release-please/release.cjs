const {execFileSync} = require('node:child_process');
const {appendFileSync} = require('node:fs');
const path = require('node:path');
const {GitHub, Manifest} = require('release-please');

async function run() {
  const {GITHUB_REPOSITORY, GITHUB_REF_NAME, GH_TOKEN, GITHUB_OUTPUT} = process.env;
  const [owner, repo] = GITHUB_REPOSITORY.split('/');
  const github = await GitHub.create({owner, repo, token: GH_TOKEN});
  if (GITHUB_REF_NAME !== github.repository.defaultBranch) {
    throw new Error('Release job requires the default branch');
  }

  // Sign the exact candidate chosen by Manifest.createReleases(). Doing
  // another discovery pass could pick up a different PR merged in between.
  const publish = github.createRelease.bind(github);
  github.createRelease = async (release, options) => {
    if (process.env.REQUIRE_SOURCE_L4 === 'true') {
      require('./review.cjs').requireVerifiedCommit(release.sha, process.env.GITHUB_SHA, process.env.VERIFIED_COMMIT);
    }
    if (process.env.REQUIRE_RELEASE_REVIEW === 'true') {
      require('./review.cjs').requireReview(GITHUB_REPOSITORY, GITHUB_REF_NAME, release.sha);
    }
    execFileSync('/bin/bash', [
      path.join(__dirname, 'sign-tag.sh'), `https://github.com/${owner}/${repo}.git`,
      release.tag.toString(), release.sha,
    ], {
      stdio: 'inherit',
      env: {
        PATH: '/usr/bin:/bin',
        HOME: process.env.HOME,
        GIT_TERMINAL_PROMPT: '0',
        GH_TOKEN,
        TAG_SIGNING_FORMAT: process.env.TAG_SIGNING_FORMAT,
        TAG_SIGNING_FINGERPRINT: process.env.TAG_SIGNING_FINGERPRINT,
        TAG_SIGNING_PASSPHRASE: process.env.TAG_SIGNING_PASSPHRASE,
        TAG_SIGNING_KEY: process.env.TAG_SIGNING_KEY,
      },
    });
    return publish(release, {...options, forceTag: false});
  };

  const manifest = () => Manifest.fromManifest(github, GITHUB_REF_NAME,
    process.env.CONFIG_FILE, process.env.MANIFEST_FILE);
  const created = (await (await manifest()).createReleases()).filter(Boolean);
  const releases = created.map(({path, tagName, version, sha, draft}) =>
    ({path, tag_name: tagName, version, sha, draft}));
  const root = releases.find(release => release.path === '.');
  const prs = (await (await manifest()).createPullRequests()).filter(Boolean);
  const outputs = {
    release_created: Boolean(root),
    tag_name: root?.tag_name ?? '',
    version: root?.version ?? '',
    release_sha: root?.sha ?? '',
    releases_created: releases.length > 0,
    releases: JSON.stringify(releases),
    prs_created: prs.length > 0,
    prs: JSON.stringify(prs.map(({number, headBranchName, baseBranchName}) =>
      ({number, headBranchName, baseBranchName}))),
  };
  for (const [name, value] of Object.entries(outputs)) {
    appendFileSync(GITHUB_OUTPUT, `${name}=${value}\n`);
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
