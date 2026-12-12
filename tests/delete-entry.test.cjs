const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function harness(confirmDelete = async () => true, save = async () => {}) {
  const source = fs.readFileSync('ui/src/main.ts', 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  let cleared = 0;
  const drafts = new WeakSet();
  const context = {
    exports: {},
    document: { addEventListener() {}, querySelectorAll: () => [], querySelector: () => null },
    alert() {}, window: {}, console: { error() {} },
    require(name) {
      if (name === './confirmDelete') return { confirmDelete };
      if (name === './elanText') return { getFirstElanText: value => value?.[0] || '' };
      if (name === './EntryEditor') return {
        clear() { cleared++; }, forgetEntry() {}, load() {},
        hasMetadataDraft: entry => drafts.has(entry),
        findEntryWithMetadataDraft: () => undefined,
        prepareSave: () => () => {},
      };
      if (name === '@tauri-apps/api/core') return {
        async invoke(command) {
          if (command === 'save_file_command') {
            await save();
            return { status: 'saved', version: 'updated' };
          }
        },
      };
      return {};
    },

  };
  vm.createContext(context);
  vm.runInContext(compiled + `
    askSafety = async () => "cancel";
    setIsModified = value => { isModified = value; };
    scheduleRenderEntries = () => {};
    renderEntries = () => {};
    updateActionAvailability = () => {};
    exports.setState = (lexicon, entry, saved = true) => {
      currentLexicon = lexicon;
      currentFilePath = saved ? '/test.xml' : null;
      selectedEntry = entry;
      resetDocumentState(saved ? snapshotDocument() : null);
      isModified = !saved;
    };
    exports.modified = () => isModified;
    exports.select = handleEntrySelect;
    exports.add = handleNewEntry;
    exports.undo = undoDelete;
    exports.save = handleSaveFile;
    exports.edited = entry => notifyChange(entry);
    exports.review = handleReviewChange;
    exports.pending = () => deletions.length;
    exports.remove = handleRemoveEntry;
    exports.selection = () => selectedEntry;
  `, context);
  return { ...context.exports, cleared: () => cleared, drafts };
}

test('Delete removes only the selected entry after confirmation and marks the document modified', async () => {
  const first = { 'lexical-unit': ['first'] };
  const second = { 'lexical-unit': ['second'] };
  const lexicon = { entry: [first, second] };
  const app = harness(async name => { assert.equal(name, 'second'); return true; });
  app.setState(lexicon, second);
  await app.remove();
  assert.deepEqual(lexicon.entry, [first]);
  assert.equal(app.selection(), null);
  assert.equal(app.cleared(), 1);
  assert.equal(app.modified(), true);
});

test('Cancel leaves the entry, selection and modified state unchanged', async () => {
  const entry = { 'lexical-unit': ['keep'] };
  const lexicon = { entry: [entry] };
  const app = harness(async () => false);
  app.setState(lexicon, entry);
  await app.remove();
  assert.deepEqual(lexicon.entry, [entry]);
  assert.equal(app.selection(), entry);
  assert.equal(app.cleared(), 0);
  assert.equal(app.modified(), false);
});

test('A pending confirmation cannot delete from a newly opened document', async () => {
  let resolve;
  const app = harness(() => new Promise(done => { resolve = done; }));
  const entry = {};
  const original = { entry: [entry] };
  const replacement = { entry: [entry] };
  app.setState(original, entry);
  const pending = app.remove();
  app.setState(replacement, entry);
  resolve(true);
  await pending;
  assert.deepEqual(original.entry, [entry]);
  assert.deepEqual(replacement.entry, [entry]);
  assert.equal(app.modified(), false);
});

test('adding then deleting a blank or edited entry restores the saved state', async () => {
  for (const value of ['', 'typed']) {
    const app = harness();
    const lexicon = { entry: [] };
    app.setState(lexicon, null);
    app.add();
    assert.equal(app.modified(), true);
    const added = app.selection();
    added['lexical-unit'][0] = value;
    app.edited(added);
    await app.remove();
    assert.equal(app.modified(), false);
    app.undo();
    assert.equal(app.selection(), added);
    assert.equal(app.modified(), true);
    assert.equal(app.selection()['lexical-unit'][0], value);
  }
});

test('Undo Delete restores multiple entries in reverse deletion order and selects each one', async () => {
  const app = harness();
  const [a, b, c] = ['a', 'b', 'c'].map(id => ({ $: { id } }));
  const lexicon = { entry: [a, b, c] };
  app.setState(lexicon, b);
  await app.remove();
  app.select(a);
  await app.remove();
  app.undo();
  assert.deepEqual(lexicon.entry, [a, c]);
  assert.equal(app.modified(), true);
  app.undo();
  assert.deepEqual(lexicon.entry, [a, b, c]);
  assert.equal(app.selection(), b);
  assert.equal(app.modified(), false);
  assert.equal(app.pending(), 0);
});

test('temporary rows cannot mask other entry changes, drafts, header edits or a never-saved document', async () => {
  const app = harness();
  const entry = { variant: ['old'] };
  const lexicon = { header: { name: 'old' }, entry: [entry] };
  app.setState(lexicon, entry);
  entry.variant[0] = 'changed';
  app.edited(entry);
  app.add();
  await app.remove();
  assert.equal(app.modified(), true);
  entry.variant[0] = 'old';
  app.edited(entry);
  assert.equal(app.modified(), false);
  app.drafts.add(entry);
  app.edited(entry);
  assert.equal(app.modified(), true);
  app.drafts.delete(entry);
  lexicon.header.name = 'changed';
  app.edited(null);
  assert.equal(app.modified(), true);
  lexicon.header.name = 'old';
  app.edited(null);
  assert.equal(app.modified(), false);
  app.setState(lexicon, entry, false);
  app.add();
  await app.remove();
  assert.equal(app.modified(), true);
});

test('Review restore clears the deletion and cannot insert a duplicate', async () => {
  const app = harness();
  const entry = { $: { id: 'a' } };
  const lexicon = { entry: [entry] };
  app.setState(lexicon, entry);
  await app.remove();
  const restored = structuredClone(entry);
  lexicon.entry.push(restored);
  app.review(undefined, restored);
  app.undo();
  assert.deepEqual(lexicon.entry, [restored]);
  assert.equal(app.modified(), false);
  assert.equal(app.pending(), 0);
});

test('only successful saves retire deletions, and edits during save remain undoable', async () => {
  let fail = true;
  let finish;
  const app = harness(undefined, async () => {
    if (fail) throw new Error('write failed');
    await new Promise(resolve => { finish = resolve; });
  });
  const a = { $: { id: 'a' } }, b = { $: { id: 'b' } };
  const lexicon = { entry: [a, b] };
  app.setState(lexicon, a);
  await app.remove();
  assert.equal(await app.save(), false);
  assert.equal(app.pending(), 1);
  fail = false;
  const saved = app.save();
  await new Promise(resolve => setImmediate(resolve));
  app.select(b);
  await app.remove();
  finish();
  assert.equal(await saved, true);
  assert.equal(app.pending(), 1);
  assert.equal(app.modified(), true);
  app.undo();
  assert.deepEqual(lexicon.entry, [b]);
  assert.equal(app.modified(), false);
  app.setState({ entry: [] }, null);
  assert.equal(app.pending(), 0);
});
