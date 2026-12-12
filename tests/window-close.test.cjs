const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

const compiled = ts.transpileModule(fs.readFileSync('ui/src/main.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function harness(modified = true) {
  const calls = [];
  let onClose, answer;
  const appWindow = {
    async onCloseRequested(listener) { onClose = listener; },
    async destroy() { calls.push('destroy'); },
  };
  const context = {
    exports: {}, document: { addEventListener() {} },
    require: () => ({
      getCurrentWebviewWindow: () => appWindow,
      showUnsavedChanges: () => calls.push('review'),
    }),
    prompt: () => new Promise(resolve => { calls.push('prompt'); answer = resolve; }),
    closeFile: () => calls.push('closeFile'),
    save: async () => true,
    modified,
  };
  vm.runInNewContext(compiled + `
    isModified = modified;
    confirmClose = prompt;
    performCloseFile = closeFile;
    handleSaveFile = async () => {
      const result = await save();
      if (result === true) isModified = false;
      return !!result;
    };
    initWindowClose();
    exports.file = () => requestClose("file");
  `, context);
  return {
    calls,
    file: context.exports.file,
    window: () => onClose({ preventDefault() { calls.push('prevent'); } }),
    answer: async choice => { answer(choice); await new Promise(resolve => setImmediate(resolve)); },
    saveResult: result => { context.save = async () => result; },
  };
}

test('unmodified windows close normally and toolbar Close only closes the file', async () => {
  const app = harness(false);
  app.window();
  assert.deepEqual(app.calls, []);
  await app.file();
  assert.deepEqual(app.calls, ['closeFile']);
});

for (const [choice, outcome] of [['cancel', []], ['review', ['review']], ['discard', ['destroy']], ['save', ['destroy']]]) {
  test('native close with unsaved changes: ' + choice, async () => {
    const app = harness();
    app.window();
    app.window();
    await app.answer(choice);
    assert.deepEqual(app.calls, ['prevent', 'prompt', 'prevent', ...outcome]);
  });
}

test('failed saves and newer edits block window close, then toolbar discard only closes file', async () => {
  const app = harness();
  for (const result of [false, 'newer edits']) {
    app.saveResult(result);
    app.window();
    await app.answer('save');
  }
  const pending = app.file();
  await app.answer('discard');
  await pending;
  assert.deepEqual(app.calls, ['prevent', 'prompt', 'prevent', 'prompt', 'prompt', 'closeFile']);
});
