const {existsSync} = require('node:fs');
const {execFileSync} = require('node:child_process');

function pages(path) {
  const gh = existsSync('/usr/bin/gh') ? '/usr/bin/gh' : '/usr/local/bin/gh';
  const result = execFileSync(gh, ['api', '--paginate', '--slurp', path], {
    encoding: 'utf8',
    env: {PATH: '/usr/bin:/bin:/usr/local/bin', HOME: process.env.HOME, GH_TOKEN: process.env.GH_TOKEN},
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(result).flat();
}

function requireReview(repository, branch, sha, list = pages) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected full release commit');
  const repo = 'repos/' + repository;
  const candidates = list(repo + '/commits/' + sha + '/pulls?per_page=100')
    .filter(pr => pr.merged_at && pr.merge_commit_sha === sha &&
      pr.base.repo.full_name === repository && pr.base.ref === branch);
  if (candidates.length !== 1) throw new Error('Require one merged release PR for ' + sha);
  const [pr] = candidates;
  if (!pr.user?.id || !pr.head.sha) throw new Error('Missing PR author or head');

  // GitHub lists reviews chronologically. Comments don't supersede a vote.
  const votes = new Map();
  for (const review of list(repo + '/pulls/' + pr.number + '/reviews?per_page=100')) {
    const submitted = Date.parse(review.submitted_at);
    const merged = Date.parse(pr.merged_at);
    if (!Number.isFinite(submitted) || !Number.isFinite(merged) || submitted >= merged) continue;
    if (review.user?.type !== 'User' || !review.user.id || review.user.id === pr.user.id) continue;
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) {
      votes.set(review.user.id, review);
    }
  }
  for (const vote of votes.values()) {
    if (vote.state === 'APPROVED' && vote.commit_id === pr.head.sha) {
      console.log('Release PR #%d approved at %s (review %s)', pr.number, pr.head.sha, vote.id);
      return;
    }
  }
  throw new Error('Require independent approval of the final head before merge for PR #' + pr.number);
}

function requireVerifiedCommit(candidate, event, verified) {
  if (!/^[0-9a-f]{40}$/.test(candidate) || candidate !== event || candidate !== verified) {
    throw new Error('Release candidate does not match the verified Source L4 commit');
  }
}

module.exports = {requireReview, requireVerifiedCommit};
