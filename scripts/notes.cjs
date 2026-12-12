// Generate Markdown from committed history. Requires Git and Node, no npm install.
const { execFileSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trimEnd();
}

function resolve(ref) {
  return git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
}

function previousTag(head, release) {
  if (git('rev-parse', '--is-shallow-repository') === 'true') {
    throw new Error('Fetch full history and tags first (git fetch --unshallow --tags).');
  }
  // Start at the parent for a release so its own tag cannot mask the changes.
  const start = release ? git('log', '-1', '--format=%P', head).split(' ')[0] : head;
  if (!start) return '';
  const tag = git('describe', '--tags', '--first-parent', '--abbrev=0', '--always',
    '--match', 'v[0-9]*', start);
  return tag.startsWith('v') ? tag : '';
}

function generate(args) {
  const release = args.includes('--release');
  const refs = args.filter(arg => arg !== '--release');
  if (refs.length > 2 || refs.some(arg => arg.startsWith('-'))) {
    throw new Error('Usage: npm run notes -- [--release] [base [head]]');
  }
  const head = resolve(refs[1] || 'HEAD');
  const base = refs[0] || previousTag(head, release);
  const range = base ? resolve(base) + '..' + head : head;
  const log = git('log', '--reverse', '--topo-order', '--no-merges', '-z',
    '--format=%h%x00%s%x00%b', range, '--');
  const fields = log.split('\0');
  const groups = new Map(['Breaking changes', 'Added', 'Changed', 'Fixed', 'Removed', 'Development']
    .map(title => [title, []]));

  function add(line, hash, breaking = false) {
    const match = line.match(/^(\w+)(?:\([^)]+\))?(!)?:\s+(.+)$/);
    const type = match?.[1];
    const text = match?.[3] || line;
    let group = 'Changed';
    if (breaking || match?.[2]) group = 'Breaking changes';
    else if (type === 'feat' || /^Add\b/.test(line)) group = 'Added';
    else if (type === 'fix' || /^Fix\b/.test(line)) group = 'Fixed';
    else if (type === 'remove' || /^Remove\b/.test(line)) group = 'Removed';
    else if (/^(build|chore|ci|docs|refactor|style|test)$/.test(type) || /^Bump version\b/i.test(line)) group = 'Development';
    if (release && group === 'Development') return;
    const label = text[0].toUpperCase() + text.slice(1);
    groups.get(group).push('- ' + label + (release ? '' : ' (' + hash + ')'));
  }

  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [hash, subject, body] = fields.slice(i, i + 3);
    const breaking = body.match(/^BREAKING[ -]CHANGE: (.+)$/m);
    add(subject, hash, !!breaking);
    if (breaking) add(breaking[1], hash, true);
    for (const note of body.matchAll(/^Release-note: (.+)$/gm)) add(note[1], hash);
  }

  const title = release ? "What's changed" : refs.length ? 'Changes' : 'Unreleased changes';
  const lines = ['## ' + title];
  if (!release) lines.push('', 'From `' + (base || 'initial commit') + '` through `' + head.slice(0, 7) + '`.');
  for (const [title, items] of groups) {
    if (items.length) lines.push('', '### ' + title, '', ...items);
  }
  if (![...groups.values()].some(items => items.length)) {
    lines.push('', release ? 'No user-facing changes recorded.' : 'No changes in this range.');
  }
  return lines.join('\n') + '\n';
}

try {
  const notes = generate(process.argv.slice(2));
  process.stdout.write(notes);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, notes);
  if (process.env.GITHUB_OUTPUT && process.argv.includes('--release')) {
    const tag = process.env.GITHUB_REF_NAME;
    if (process.env.GITHUB_REF_TYPE === 'tag' && tag !== 'v' + require('../package.json').version) {
      throw new Error('Release tag does not match package.json: ' + tag);
    }
    // A hyphen in build metadata alone does not indicate a prerelease.
    const prerelease = (tag || '').split('+')[0].includes('-');
    const end = randomUUID();
    appendFileSync(process.env.GITHUB_OUTPUT, 'notes<<' + end + '\n' + notes + end + '\nprerelease=' + prerelease + '\n');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
