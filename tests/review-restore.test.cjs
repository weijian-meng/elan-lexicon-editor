const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const vm = require('node:vm');

function compile(name) {
  return ts.transpileModule(fs.readFileSync(`ui/src/${name}.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const compiled = compile('DiffViewer');
const elanText = {};
new Function('exports', compile('elanText'))(elanText);
const sense = (id, value) => ({ $: { id }, gloss: [value] });
const entry = (id, value, senses = []) => ({ $: { id }, 'lexical-unit': [value], sense: senses });
const empty = {
  summary: { entries_added: 0, entries_removed: 0, entries_modified: 0 },
  entries: { added: [], removed: [], modified: [] },
};

function element() {
  const handlers = {};
  return {
    children: [], classList: { add() {}, remove() {} },
    set innerHTML(_) { this.children = []; },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { handlers[name] = callback; },
    event(name) { return handlers[name]?.({ target: this }); },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function harness({ path = "/test/lexicon.xml", leftType, baseline, working, diff, confirmChange = async () => true }) {
  const ids = new Map();
  const calls = [];
  const changes = [];
  let revision = 0;
  let source = baseline;
  let current = working;
  const get = id => {
    if (!ids.has(id)) ids.set(id, element());
    return ids.get(id);
  };
  function select(id, value, text = value) {
    Object.assign(get(id), { value, selectedOptions: [{ text }] });
  }
  select('diffLeftSource', leftType, leftType === 'head' ? 'Last Commit' : 'Last Saved');
  select('diffRightSource', 'working', 'Working');
  const context = {
    exports: {},
    structuredClone,
    document: { getElementById: get, createElement: element, querySelectorAll: () => [] },
    require(name) {
      if (name === './confirmDelete') return { confirmChange };
      if (name === './elanText') return elanText;
      return { invoke: async (command, payload) => {
        calls.push([command, structuredClone(payload)]);
        if (command === 'get_lexicon_from_source') return { lexicon: structuredClone(source) };
        if (command === 'diff') return calls.filter(([call]) => call === 'diff').length === 1 ? diff : empty;
        throw new Error(command);
      } };
    },
  };
  vm.runInNewContext(compiled, context);
  context.exports.init({
    getLexicon: () => current, getCurrentFile: () => path, getRevision: () => revision,
    onChange: (before, after) => { revision++; changes.push([before, after]); },
  });
  const result = () => get('diffResults');
  const walk = function* (node) {
    yield node;
    for (const child of node.children) yield* walk(child);
  };
  const button = label => [...walk(result())].find(node => node.textContent === label && node.onclick);
  return {
    reviewUnsaved() {
      get('diffLeftSource').options = ['empty', 'disk', 'head', 'working'].map(value => ({ value }));
      get('diffRightSource').options = ['working', 'disk', 'head'].map(value => ({ value }));
      select('diffRightSource', 'head', 'Last Commit');
      context.exports.showUnsavedChanges();
    },
    calls, changes, button, run: () => get('diffRunBtn').event('click'),
    replaceSource: next => { source = next; },
    replaceWorking: next => { current = next; },
    switchSource() {
      select('diffLeftSource', 'disk', 'Last Saved');
      get('diffLeftSource').event('change');
    },
    text: () => [...walk(result())].map(node => node.textContent || '').join(' '),
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

for (const leftType of ['disk', 'head']) {
  test(`${leftType}: removing an added entry uses the displayed baseline and refreshes the comparison`, async () => {
    const added = entry('new', 'new');
    const baseline = { entry: [] };
    const working = { entry: [added] };
    const confirmations = [];
    const app = harness({ leftType, baseline, working, diff: {
      summary: { entries_added: 1, entries_removed: 0, entries_modified: 0 },
      entries: { added: ['new'], added_details: [added] },
    }, confirmChange: async (...args) => { confirmations.push(args); return true; } });
    await settleAfter(app.run());
    app.replaceSource({ entry: [entry('new', 'new external baseline')] });
    app.button('Remove from working').onclick();
    await settle();
    assert.deepEqual(working.entry, []);
    assert.deepEqual(app.changes, [[added, undefined]]);
    assert.equal(confirmations.length, 0);
    assert.deepEqual(app.calls.map(([command]) => command), ['get_lexicon_from_source', 'diff', 'diff']);
    assert.equal(app.calls[0][1].source.type, leftType === 'head' ? 'git' : 'disk');
    assert.deepEqual(app.calls[2][1].left, { type: 'object', data: { lexicon: baseline } });
    assert.match(app.text(), /No changes/);
  });
}

async function settleAfter(trigger) {
  await trigger;
  await settle();
}

test('restoring a removed entry inserts a clone in baseline order', async () => {
  const removed = entry('missing', 'old', [sense('s', 'keep')]);
  const next = entry('next', 'next');
  const working = { entry: [next] };
  const app = harness({ leftType: 'disk', working, baseline: { entry: [removed, next] }, diff: {
    summary: { entries_removed: 1 }, entries: { removed: ['missing'], removed_details: [removed] },
  } });
  await settleAfter(app.run());
  app.button('Restore entry').onclick();
  await settle();
  assert.deepEqual(working.entry, [removed, next]);
  assert.notEqual(working.entry[0], removed);
  assert.deepEqual(app.changes, [[undefined, working.entry[0]]]);
});

test('restoring a modified entry reports both objects for editor synchronization', async () => {
  const previous = entry('changed', 'working');
  const baseline = { entry: [entry('changed', 'baseline', [sense('s', 'baseline gloss')])] };
  const working = { entry: [previous] };
  const app = harness({ leftType: 'disk', baseline, working, diff: {
    summary: { entries_modified: 1 }, entries: { modified: [{ id: 'changed', lexical_unit: 'baseline' }] },
  } });
  await settleAfter(app.run());
  app.button('Restore entry').onclick();
  await settle();
  assert.deepEqual(working, baseline);
  assert.equal(app.changes[0][0], previous);
  assert.equal(app.changes[0][1], working.entry[0]);
});

for (const change of ['added', 'removed', 'modified']) {
  test(`${change} sense action leaves the parent and sibling edits intact`, async () => {
    const before = sense('target', 'baseline');
    const after = sense('target', 'working');
    const sibling = sense('sibling', 'keep this edit');
    const parent = entry('e', 'keep this too', change === 'removed' ? [sibling] : [after, sibling]);
    const baseline = { entry: [entry('e', 'baseline', change === 'added' ? [sibling] : [before, sibling])] };
    const working = { entry: [parent] };
    const item = change === 'modified' ? { id: 'target', changes: [] } : 'target';
    const app = harness({ leftType: 'head', baseline, working, diff: {
      summary: { entries_modified: 1 }, entries: { modified: [{ id: 'e', senses: { [change]: [item] } }] },
    } });
    await settleAfter(app.run());
    app.button(change === 'added' ? 'Remove sense' : 'Restore sense').onclick();
    await settle();
    assert.deepEqual(parent.sense, change === 'added' ? [sibling] : [before, sibling]);
    assert.deepEqual(parent['lexical-unit'], ['keep this too']);
    assert.equal(working.entry[0], parent);
    assert.deepEqual(app.changes, [[parent, parent]]);
  });
}

for (const interruption of ['cancel', 'switch source', 'switch document']) {
  test(`pending Last Commit confirmation: ${interruption} leaves working entries intact`, async () => {
    const changed = entry('changed', 'edited');
    const working = { entry: [changed] };
    const decision = deferred();
    const app = harness({
      leftType: 'head',
      baseline: { entry: [entry('changed', 'committed')] },
      working,
      confirmChange: () => decision.promise,
      diff: {
        summary: { entries_modified: 1 },
        entries: { modified: [{ id: 'changed', lexical_unit: 'committed' }] },
      },
    });
    await settleAfter(app.run());
    app.button('Restore entry').onclick();
    if (interruption === 'switch source') app.switchSource();
    if (interruption === 'switch document') app.replaceWorking({ entry: [entry('changed', 'different file')] });
    decision.resolve(interruption !== 'cancel');
    await settle();
    assert.deepEqual(working.entry, [changed]);
    assert.deepEqual(app.changes, []);
    if (interruption === 'switch document') assert.match(app.text(), /Run the comparison again/);
  });
}

for (const path of ['/test/file.xml', null]) {
  test(`Review from Close compares working edits against ${path ? 'disk' : 'an empty lexicon'} automatically`, async () => {
    const working = { entry: [entry('id', 'edited')] };
    const baseline = { entry: [entry('id', 'saved')] };
    const app = harness({ path, leftType: 'head', baseline, working, diff: empty });
    app.reviewUnsaved();
    await settle();
    if (path) assert.deepEqual(app.calls[0][1].source, { type: 'disk', path });
    else assert.equal(app.calls.length, 1);
    const [command, { left, right }] = app.calls.at(-1);
    assert.equal(command, 'diff');
    assert.deepEqual(left.data.lexicon, path ? baseline : { entry: [] });
    assert.deepEqual(right.data.lexicon, working);
    assert.deepEqual(app.changes, []);
  });
}
