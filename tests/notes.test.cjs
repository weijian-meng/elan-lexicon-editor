const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'lexicon-notes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', GITHUB_REF_TYPE: '', GITHUB_REF_NAME: '' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const notes = (...args) => execFileSync(process.execPath, [join(__dirname, '../scripts/notes.cjs'), ...args],
    { cwd, env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  const commit = msg => git('commit', '--allow-empty', '-qm', msg);
  return { git, commit, notes, cwd, env };
}

test('release excludes the previous tag and development work, including on a tagged merge', t => {
  const { git, commit, notes, cwd, env } = repo(t);
  commit('Initial version');
  git('tag', 'v1.0.0-beta.9');
  git('switch', '-qc', 'work');
  commit('feat(editor): add undo\n\nRelease-note: fix: Preserve typing groups.');
  commit('test: check undo');
  git('switch', '-q', 'main');
  git('merge', '-q', '--no-ff', 'work', '-m', 'Merge work');
  git('tag', '-a', 'v1.0.0-beta.10', '-m', 'Beta 10');
  assert.match(notes(), /No changes in this range/);
  env.GITHUB_OUTPUT = join(cwd, 'output');
  env.GITHUB_STEP_SUMMARY = join(cwd, 'summary');
  env.GITHUB_REF_NAME = 'v1.0.0-beta.10';
  const body = notes('--release');
  assert.match(body, /### Added\s+- Add undo/);
  assert.match(body, /### Fixed\s+- Preserve typing groups/);
  assert.doesNotMatch(body, /Initial version|Merge work|check undo/);
  assert.equal(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'), body);
  const output = readFileSync(env.GITHUB_OUTPUT, 'utf8');
  const delimiter = output.split('\n')[0].split('<<')[1];
  assert.equal(output, 'notes<<' + delimiter + '\n' + body + delimiter + '\nprerelease=true\n');
});

test('unreleased notes cover untagged history, arbitrary ranges and breaking changes', t => {
  const { commit, notes } = repo(t);
  commit('Add original view');
  assert.match(notes('--release'), /Add original view/);
  commit('chore: update fixtures');
  commit('feat(xml)!: replace format\n\nBREAKING CHANGE: Convert old files first.');
  commit('Fix last bug');
  const all = notes();
  assert.match(all, /Add original view/);
  assert.match(all, /### Development\s+- Update fixtures/);
  assert.match(all, /### Fixed\s+- Fix last bug/);
  const range = notes('HEAD~2', 'HEAD~1');
  assert.match(range, /### Breaking changes\s+- Replace format/);
  assert.match(range, /Convert old files first/);
  assert.doesNotMatch(range, /original view|fixtures|last bug/);
});

test('only a prerelease suffix marks a version as a GitHub prerelease', t => {
  const { commit, notes, cwd, env } = repo(t);
  commit('Initial release');
  for (const [tag, expected] of [
    ['v0.4.0-beta.1', true], ['v0.4.0-rc.1', true], ['v0.4.0', false], ['v0.4.0+mac-arm', false],
  ]) {
    env.GITHUB_REF_NAME = tag;
    env.GITHUB_OUTPUT = join(cwd, tag);
    notes('--release');
    assert.ok(readFileSync(env.GITHUB_OUTPUT, 'utf8').endsWith('prerelease=' + expected + '\n'));
  }
});
