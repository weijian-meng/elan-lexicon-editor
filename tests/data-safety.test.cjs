const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function compile(name) {
  return ts.transpileModule(fs.readFileSync('ui/src/' + name + '.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

const main = compile('main');
const recovery = compile('Recovery');
function harness({ answers = [], saves = [], opened = null, previous = null } = {}) {
  const calls = [];
  const dialogs = [];
  const alerts = [];
  let timer;
  const invoke = async (name, args) => {
    calls.push({ name, args });
    switch (name) {
      case 'start_recovery': return args.fresh ? null : previous;
      case 'open_file': return opened;
      case 'parse_xml_command': throw new Error('Bad XML');
      case 'save_file_dialog_command': return '/copy.xml';
      case 'build_xml_command': return '<lexicon/>';
      case 'save_file_command': return saves.shift();
      case 'write_recovery': return;
      default: throw new Error('Unexpected ' + name);
    }
  };
  const api = {};
  const context = {
    exports: {}, console: { error() {} },
    setTimeout(callback) { timer = callback; return 1; }, clearTimeout() { timer = null; },
    alert(message) { alerts.push(message); },
    document: { addEventListener() {}, getElementById() { return null; } },
    choose(...args) { dialogs.push(args); return answers.shift(); },
    require(name) {
      if (name === './Recovery') return api;
      if (name === './EntryEditor') return {
        findEntryWithMetadataDraft() {}, prepareSave() { return () => {}; },
        hasMetadataDraft: () => false, recoveryData: () => ({ drafts: [], viewConfig: null }),
        restoreDrafts() {}, resetUndoHistory() {}, clear() {}, setViewConfig() {},
      };
      if (name === './DiffViewer') return { showUnsavedChanges() { calls.push({ name: 'review' }); } };
      if (name === './LexiconTable') return { resetDisplayConfig() {}, discoverColumns() {} };
      if (name === './SearchBar') return { reset() {} };
      if (name === './elanText') return { getFirstElanText: () => 'Test' };
      return { invoke };
    },
  };
  vm.runInNewContext(recovery, { ...context, exports: api });
  vm.runInNewContext(main + `
    currentLexicon = { entry: [] };
    isModified = true;
    currentFilePath = "/original.xml";
    diskVersion = "original";
    askSafety = choose;
    confirmClose = choose;
    renderEntries = updateActionAvailability = () => {};
    setIsModified = value => { isModified = value; };
    exports.save = handleSaveFile;
    exports.open = handleOpenFile;
    exports.create = handleNewLexicon;
    exports.start = startRecovery;
    exports.state = () => [currentFilePath, diskVersion, isModified];
    exports.recovery = () => recovery;
  `, context);
  return { ...context.exports, calls, dialogs, alerts, fire() { timer(); } };
}

test('external changes never overwrite the source and a new copy establishes its own version', async () => {
  const app = harness({ answers: ['copy'], saves: [
    { status: 'conflict' }, { status: 'saved', version: 'copy' }, { status: 'saved', version: 'next' },
  ] });
  assert.equal(await app.save(), true);
  assert.deepEqual([...app.state()], ['/copy.xml', 'copy', false]);
  await app.save();
  const writes = app.calls.filter(c => c.name === 'save_file_command');
  assert.deepEqual(writes.map(c => [c.args.filePath, c.args.expectedVersion]), [
    ['/original.xml', 'original'], ['/copy.xml', null], ['/copy.xml', 'copy'],
  ]);
});

test('review and cancel both retain unsaved edits when saving encounters a conflict', async () => {
  for (const choice of ['cancel', 'review']) {
    const app = harness({ answers: [choice], saves: [{ status: 'conflict' }] });
    assert.equal(await app.save(), false);
    assert.deepEqual([...app.state()], ['/original.xml', 'original', true]);
    assert.equal(app.calls.some(c => c.name === 'review'), choice === 'review');
  }
});

test('only explicit confirmation retries the same snapshot with incomplete content allowed', async () => {
  const app = harness({ answers: ['save'], saves: [{ status: 'incomplete', message: 'Missing gloss' },
    { status: 'saved', version: 'next' }] });
  assert.equal(await app.save(), true);
  const writes = app.calls.filter(c => c.name === 'save_file_command');
  assert.deepEqual(writes.map(c => c.args.allowIncomplete), [false, true]);
  assert.equal(writes[0].args.content, writes[1].args.content);
});

test('New and Open both support review, cancellation and failed save without replacement', async () => {
  for (const action of ['create', 'open']) {
    for (const choice of ['review', 'cancel', 'save']) {
      const app = harness({ answers: [choice, 'cancel'], saves: [{ status: 'incomplete' }] });
      await app[action]();
      assert.equal(app.calls.some(c => c.name === 'open_file'), false);
      assert.equal(app.calls.some(c => c.name === 'review'), choice === 'review');
      assert.deepEqual([...app.state()], ['/original.xml', 'original', true]);
    }
  }
});

test('canceled picker or invalid replacement leaves the original open even after discard', async () => {
  for (const opened of [null, { filePath: '/invalid.xml', content: '<bad>' }]) {
    const app = harness({ answers: ['discard'], opened });
    await app.open();
    assert.deepEqual([...app.state()], ['/original.xml', 'original', true]);
    assert.equal(app.alerts.length, opened ? 1 : 0);
  }
});

test('recovery snapshots are throttled and cleared in order, then restored with the old disk version', async () => {
  const app = harness();
  await app.start();
  const session = app.recovery();
  session.schedule();
  session.schedule();
  app.fire();
  await session.clear();
  const writes = app.calls.filter(c => c.name === 'write_recovery');
  assert.equal(writes.length, 2);
  assert.equal(writes[1].args.data, null);
  const previous = writes[0].args.data;
  const restored = harness({ previous, answers: ['recover'] });
  await restored.start();
  assert.deepEqual([...restored.state()], ['/original.xml', 'original', true]);
  assert.deepEqual(restored.alerts, []);
  assert.equal(restored.calls.length, 1);
  const later = harness({ previous, answers: ['cancel'] });
  await later.start();
  assert.deepEqual(later.calls.map(c => c.args.fresh), [false, true]);
  const discard = harness({ previous, answers: ['discard'] });
  await discard.start();
  assert.equal(discard.calls[1].args.data, null);
});
