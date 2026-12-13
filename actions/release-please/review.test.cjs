const {test} = require('node:test');
const assert = require('node:assert/strict');
const {requireReview} = require('./review.cjs');

const sha = 'a'.repeat(40);
const repo = 'elide-dev/test';
const pr = {
  number: 123, user: {id: 1}, base: {repo: {full_name: repo}, ref: 'main'},
  head: {sha: 'b'.repeat(40)}, merged_at: '2026-01-01T01:00:00Z', merge_commit_sha: sha,
};
const approval = {
  user: {type: 'User', id: 2}, id: 7, commit_id: pr.head.sha,
  state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z',
};
function check(prs, reviews) {
  requireReview(repo, 'main', sha, path => {
    if (path === 'repos/' + repo + '/commits/' + sha + '/pulls?per_page=100') return prs;
    assert.equal(path, 'repos/' + repo + '/pulls/123/reviews?per_page=100');
    return reviews;
  });
}

test('requires the exact default-branch merge', () => {
  for (const prs of [[], [pr, pr], [{...pr, merged_at: null}], [{...pr, merge_commit_sha: 'other'}],
    [{...pr, base: {...pr.base, ref: 'develop'}}]]) {
    assert.throws(() => check(prs, [approval]), /one merged release PR/);
  }
});

test('requires a current independent human vote on the final head', () => {
  check([pr], [approval, {...approval, state: 'COMMENTED'}]);
  for (const reviews of [[], [approval, {...approval, state: 'CHANGES_REQUESTED'}],
    [{...approval, state: 'DISMISSED'}], [{...approval, commit_id: 'old'}],
    [{...approval, user: {type: 'Bot', id: 3}}], [{...approval, user: {type: 'User', id: 1}}],
    [{...approval, submitted_at: '2026-01-02T00:00:00Z'}]]) {
    assert.throws(() => check([pr], reviews), /independent approval/);
  }
});

test('binds the release candidate to both the event and verified source', () => {
  const {requireVerifiedCommit} = require('./review.cjs');
  requireVerifiedCommit(sha, sha, sha);
  const other = 'b'.repeat(40);
  for (const args of [[sha, sha, ''], [other, sha, sha], [sha, other, sha], [sha, sha, other], ['', '', '']]) {
    assert.throws(() => requireVerifiedCommit(...args), /verified Source L4 commit/);
  }
});
