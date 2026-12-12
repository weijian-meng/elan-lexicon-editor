const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function compile(name) {
  return ts.transpileModule(fs.readFileSync(`ui/src/${name}.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const elanText = { exports: {} };
new Function('exports', compile('elanText'))(elanText.exports);
const compiled = compile('EntryEditor');
const main = compile('main');

function element() {
  return {
    children: [], classList: { add() {}, remove() {}, toggle() {} },
    set innerHTML(_) { this.children = []; },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {}, addEventListener() {}, querySelectorAll() { return []; },
    validity: { customError: false },
    setCustomValidity(error) {
      this.validationMessage = error;
      this.validity.customError = !!error;
    },
    reportValidity() {},
    input(value) { this.value = value; this.oninput({ target: this }); },
  };
}

const desc = {
  type: 'keyed-list', attachTo: 'variant', editable: true,
  recordSeparator: '; ', recordDelimiters: ['[', ']'], kvSeparator: ':',
};

function harness(entry, parsers = { 'variant-devanagari': desc, 'variant-source': desc }, confirmChange = async () => true) {
  const elements = new Map();
  const alerts = [];
  const context = {
    exports: {},
    document: {
      body: element(), createElement: element,
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, element());
        return elements.get(id);
      },
    },
    require: name => name === './confirmDelete' ? { confirmChange } : elanText.exports,
    console: { log() {} },
    alert: message => alerts.push(message),
    setTimeout() {}, clearTimeout() {},
  };
  vm.runInNewContext(compiled, context);
  const editor = context.exports;
  editor.init({ getLexicon: () => ({ entry: [entry] }) });
  editor.setViewConfig({ parsers });
  editor.load(entry);

  const readRow = (index, field) => {
    const group = elements.get(`${field === 'variant' ? 'variants' : field}Container`).children[index];
    const [row, metadata] = group.children;
    return {
      form: row.children[0], remove: () => row.children[1].onclick(),
      metadata: metadata.children.map(row => row.children[1]),
    };
  };
  return {
    add: () => elements.get('addVariantBtn').onclick(),
    undo: () => elements.get('undoEntryBtn').onclick(),
    redo: () => elements.get('redoEntryBtn').onclick(),
    undoButton: elements.get('undoEntryBtn'),
    redoButton: elements.get('redoEntryBtn'),
    revertButton: elements.get("discardChangesBtn"),
    discard: () => elements.get('discardChangesBtn').onclick(),
    row: (index = 0, field = 'variant') => readRow(index, field),
    reload: () => editor.load(entry),
    select: other => editor.load(other),
    senses: elements.get("sensesContainer"),
    editor,
    alerts,
  };
}

const named = (name, value) => ({ $: { name }, _: value });
const devanagari = value => named('variant-devanagari', value);
const source = value => named('variant-source', value);

test('adding and deleting blank variants never creates metadata or inherits a deleted value', () => {
  const entry = {};
  const app = harness(entry);
  app.add();
  assert.equal(entry.field, undefined);
  assert.equal(app.row().metadata[0].readOnly, false);
  app.row().metadata[0].input('deleted draft');
  assert.equal(entry.field, undefined);
  app.row().remove();
  assert.equal(entry.field, undefined);

  app.add();
  assert.equal(app.row().metadata[0].value, '');
  app.row().form.input('yuli');
  app.row().metadata[0].input('युलि');
  assert.deepEqual(structuredClone(entry.field), [devanagari('[yuli: युलि]')]);
  app.row().remove();
  app.add();
  assert.equal(app.row().metadata[0].value, '');
  app.row().form.input('yuli');
  assert.equal(app.row().metadata[0].value, '');
  assert.deepEqual(structuredClone(entry.field), [devanagari('')]);
});

test('drafts follow their own row after deleting a neighbor and switching entries', () => {
  const entry = { variant: ['other'], field: [source('[lost: older]')] };
  const app = harness(entry);
  app.add();
  app.row(1).metadata[0].input('युलि');
  app.add();
  app.row(2).metadata[0].input('छ्यो');
  app.row(2).metadata[1].input('notes');
  app.row(0).remove();
  app.select({ variant: [''] });
  assert.equal(app.row().metadata[0].value, '');
  app.reload();
  assert.equal(app.row().metadata[0].value, 'युलि');
  assert.equal(app.row(1).metadata[0].value, 'छ्यो');

  app.row(1).form.input('lost');
  assert.match(app.row(1).form.validationMessage, /unmatched/);
  assert.deepEqual(entry.field, [source('[lost: older]')]);
  assert.equal(app.row(1).metadata[0].value, 'छ्यो');
  app.row(1).form.input('chyo');
  app.row().form.input('yuli');
  assert.deepEqual(structuredClone(entry.field), [
    source('[lost: older]; [chyo: notes]'),
    devanagari('[chyo: छ्यो]; [yuli: युलि]'),
  ]);
  assert.equal(app.editor.findEntryWithMetadataDraft(), undefined);
});

test('saving waits for a draft spelling even when a different entry is selected', async () => {
  const entry = { 'lexical-unit': ['yurkali'], variant: [''] };
  const app = harness(entry);
  app.row().metadata[0].input('युलि');
  app.select({ variant: ['different entry'] });
  const commands = [];
  const alerts = [];
  const context = {
    exports: {},
    document: { addEventListener() {}, getElementById() {} },
    console: { log() {}, error() {} },
    alert: message => alerts.push(message),
    entry,
    require(name) {
      if (name === './EntryEditor') return app.editor;
      if (name === './elanText') return elanText.exports;
      if (name === '@tauri-apps/api/core') return {
        async invoke(command, args) {
          commands.push(command);
          if (command === 'build_xml_command') return JSON.stringify(args.data);
          if (command === 'save_file_command') return { status: 'saved', version: 'updated' };
        },
      };
      return {};
    },
  };
  vm.runInNewContext(main + `
    currentLexicon = { entry: [entry] };
    currentFilePath = '/lexicon.xml';
    updateActionAvailability = () => {};
    exports.save = handleSaveFile;
  `, context);
  assert.equal(await context.exports.save(), false);
  assert.deepEqual(commands, []);
  assert.match(alerts[0], /yurkali/);
  assert.equal(entry.field, undefined);

  app.reload();
  app.row().form.input('yuli');
  assert.equal(await context.exports.save(), true);
  assert.deepEqual(commands.slice(0, 2), ['build_xml_command', 'save_file_command']);
});

test('discarding an entry draft clears the pending save check', async () => {
  const entry = { variant: [''] };
  const app = harness(entry);
  app.row().metadata[0].input('युलि');
  app.reload();
  await app.discard();
  assert.equal(app.row().metadata[0].value, '');
  assert.equal(app.editor.findEntryWithMetadataDraft(), undefined);
  assert.equal(entry.field, undefined);
});

test('renaming a variant moves both fields and later edits use the new spelling', () => {
  const entry = {
    variant: [{ $: { lang: 'grv' }, _: 'yuli' }, 'other'],
    field: [devanagari('[yuli: युलि]; [other: अरु]'), source('[yuli: notes]; [other: text]')],
  };
  const app = harness(entry);
  app.row().form.input('  yulii  ');
  app.row().metadata[0].input('युली');
  assert.deepEqual(entry.variant[0], { $: { lang: 'grv' }, _: '  yulii  ' });
  assert.deepEqual(entry.field, [
    devanagari('[yulii: युली]; [other: अरु]'), source('[yulii: notes]; [other: text]'),
  ]);
  app.reload();
  assert.equal(app.row().metadata[0].value, 'युली');
  app.row().remove();
  assert.deepEqual(entry.field, [devanagari('[other: अरु]'), source('[other: text]')]);
  app.row().metadata[0].input('');
  assert.deepEqual(entry.field, [devanagari(''), source('[other: text]')]);
});

test('keyless legacy values stay unassigned and untouched by unrelated edits', () => {
  const entry = {
    variant: ['khaini'],
    field: [devanagari('[: खइनि]; [khaini: खइनि]; [: ]; [: ]; [: ]')],
  };
  const app = harness(entry);
  assert.equal(app.row().metadata[0].value, 'खइनि');
  app.add();
  assert.equal(app.row(1).metadata[0].value, '');
  app.row(1).form.input('new');
  app.row(1).metadata[0].input('न्यु');
  assert.deepEqual(entry.field, [devanagari('[: खइनि]; [khaini: खइनि]; [new: न्यु]')]);
});

test('renames cannot take a sibling or orphan key, and a conflict leaves every field intact', () => {
  const entry = {
    variant: ['yuli', 'other'],
    field: [devanagari('[yuli: युलि]'), source('[yuli: notes]; [lost: older]')],
  };
  const before = structuredClone(entry);
  const app = harness(entry);
  const { form } = app.row();
  form.input('other');
  assert.match(form.validationMessage, /unique/);
  form.input('lost');
  assert.match(form.validationMessage, /unmatched/);
  form.onblur();
  assert.equal(form.value, 'yuli');
  assert.deepEqual(entry, before);
});

test('existing duplicate variants or records never silently pick an owner', () => {
  for (const [variant, raw] of [
    [['yuli', 'yuli'], '[yuli: युलि]'],
    [['yuli'], '[yuli: युलि]; [yuli: फरक]'],
  ]) {
    const entry = { variant, field: [devanagari(raw)] };
    const app = harness(entry);
    assert.equal(app.row().metadata[0].readOnly, true);
    assert.equal(app.row().metadata[0].value, '');
    app.row().remove();
    assert.match(app.alerts[0], /ambiguous/);
    assert.deepEqual(entry, { variant, field: [devanagari(raw)] });
  }
});

test('malformed records are preserved and separator text cannot create extra records', () => {
  const entry = { variant: ['yuli'], field: [devanagari('[yuli: युलि]'), source('broken record')] };
  const app = harness(entry);
  app.row().form.input('new');
  assert.match(app.row().form.validationMessage, /stored format/);
  assert.deepEqual(entry.variant, ['yuli']);
  assert.deepEqual(entry.field, [devanagari('[yuli: युलि]'), source('broken record')]);

  const meta = app.row().metadata[0];
  meta.input('one; [other: two]');
  assert.match(meta.validationMessage, /separator/);
  assert.equal(entry.field[0]._, '[yuli: युलि]');
  meta.input('one: two');
  assert.equal(entry.field[0]._, '[yuli: one: two]');
});

test('phonetic attachments and legacy direct fields use the same safe lifecycle', () => {
  const entry = { phonetic: ['yuli'], 'phonetic-source': ['yuli: notes'] };
  const app = harness(entry, { 'phonetic-source': { ...desc, attachTo: 'phonetic' } });
  app.row(0, 'phonetic').form.input('yulii');
  assert.deepEqual(entry['phonetic-source'], ['[yulii: notes]']);
  assert.equal(entry.field, undefined);
  app.row(0, 'phonetic').remove();
  assert.deepEqual(entry['phonetic-source'], ['']);
});


test('native examples keep translations and references with their own sense and example', () => {
  const example = {
    text: { $: { lang: 'ne' }, _: 'original' },
    translation: { $: { lang: 'en' }, _: 'first' },
    'source-ref': 'notebook', 'fragment-ref': ['clip1', 'clip2'],
  };
  const entry = { sense: [{ example }, {}] };
  const app = harness(entry, {});
  const section = i => app.senses.children[i].children[1].children.find(el => el.className === 'example-section');
  const group = (i, j) => section(i).children[j + 1];
  const translations = (i, j) => group(i, j).children[2];
  const addExample = i => section(i).children[0].children[1].onclick();
  const translationRow = (i, j, k) => translations(i, j).children[1].children[k].children[0];
  assert.equal(group(0, 0).children[1].children[0].value, 'original');
  assert.equal(translationRow(0, 0, 0).children[0].value, 'first');
  group(0, 0).children[1].children[0].input('updated');
  translationRow(0, 0, 0).children[0].input('revised');
  translations(0, 0).children[0].children[1].onclick();
  translationRow(0, 0, 1).children[0].input('second');
  assert.deepEqual(structuredClone(entry.sense[0].example), [{
    text: [{ $: { lang: 'ne' }, _: 'updated' }],
    translation: [{ $: { lang: 'en' }, _: 'revised' }, 'second'],
    'source-ref': 'notebook', 'fragment-ref': ['clip1', 'clip2'],
  }]);
  addExample(0);
  addExample(1);
  group(1, 0).children[1].children[0].input('updated');
  app.reload();
  assert.equal(group(1, 0).children[1].children[0].value, 'updated');
  assert.equal(translations(1, 0).children[1].children.length, 0);
  translationRow(0, 0, 1).children[1].onclick();
  group(0, 1).children[3].onclick();
  assert.equal(entry.sense[0].example.length, 1);
  assert.deepEqual(structuredClone(entry.sense[0].example[0].translation), [{ $: { lang: 'en' }, _: 'revised' }]);
  group(1, 0).children[3].onclick();
  assert.equal(entry.sense[1].example, undefined);
});

test('Revert survives selection changes and only restores the chosen entry', async () => {
  const entry = { variant: ['first'] };
  const other = { variant: ['second'] };
  const app = harness(entry);
  app.row().form.input('one');
  app.select(other);
  app.row().form.input('two');
  app.reload();
  assert.equal(app.revertButton.disabled, false);
  await app.discard();
  assert.equal(app.row().form.value, 'first');
  assert.equal(app.revertButton.disabled, true);
  assert.equal(other.variant[0], 'two');
  assert.equal(app.editor.hasEntryChanges(), true);
  app.select(other);
  await app.discard();
  assert.equal(app.editor.hasEntryChanges(), false);
});

test('Cancel and a delayed confirmation after switching entries leave edits intact', async () => {
  let decide;
  const entry = { variant: ['original'] };
  const app = harness(entry, undefined, () => new Promise(resolve => { decide = resolve; }));
  app.row().form.input('edited');
  const cancel = app.discard();
  decide(false);
  await cancel;
  assert.equal(app.row().form.value, 'edited');
  const pending = app.discard();
  const other = { variant: ['other'] };
  app.select(other);
  decide(true);
  await pending;
  assert.equal(entry.variant[0], 'edited');
  assert.equal(app.row().form.value, 'other');
});

test('Revert returns to the last successful save even with edits during save', async () => {
  const app = harness({ variant: ['initial'] });
  app.row().form.input('saved');
  const finish = app.editor.prepareSave();
  app.row().form.input('later');
  finish();
  assert.equal(app.revertButton.disabled, false);
  await app.discard();
  assert.equal(app.row().form.value, 'saved');
  app.row().form.input('next');
  app.editor.prepareSave()();
  assert.equal(app.revertButton.disabled, true);
});

test('Undo and Redo preserve drafts separately from XML and restore structural steps', () => {
  const entry = {};
  const app = harness(entry);
  app.add();
  app.row().metadata[0].input('युलि');
  app.row().form.input('yuli');
  assert.deepEqual(structuredClone(entry.field), [devanagari('[yuli: युलि]')]);
  app.undo();
  assert.equal(entry.field, undefined);
  assert.equal(app.editor.findEntryWithMetadataDraft(), entry);
  assert.equal(app.row().metadata[0].value, 'युलि');
  app.undo();
  assert.equal(app.editor.findEntryWithMetadataDraft(), undefined);
  assert.equal(app.row().metadata[0].value, '');
  app.undo();
  assert.deepEqual(entry, {});
  assert.equal(app.undoButton.disabled, true);
  assert.equal(app.editor.hasEntryChanges(), false);
  app.redo();
  app.redo();
  assert.equal(app.editor.findEntryWithMetadataDraft(), entry);
  app.redo();
  assert.equal(app.editor.findEntryWithMetadataDraft(), undefined);
  assert.deepEqual(structuredClone(entry.field), [devanagari('[yuli: युलि]')]);
  assert.equal(app.redoButton.disabled, true);
});

test('histories are independent across entries and a new edit replaces only its own redo branch', () => {
  const a = { variant: ['a'] };
  const b = { variant: ['b'] };
  const app = harness(a);
  app.row().form.input('edited a');
  app.undo();
  app.select(b);
  assert.equal(app.redoButton.disabled, true);
  app.row().form.input('edited b');
  app.undo();
  app.row().form.input('replacement');
  assert.equal(app.redoButton.disabled, true);
  app.reload();
  app.redo();
  assert.equal(a.variant[0], 'edited a');
  assert.equal(b.variant[0], 'replacement');
  app.undo();
  assert.equal(app.editor.hasEntryChanges(), true);
  app.select(b);
  app.undo();
  assert.equal(app.editor.hasEntryChanges(), false);
});

test('successful save cuts off older steps while edits made during the write remain undoable', () => {
  const app = harness({ variant: ['original'] });
  app.row().form.input('saved');
  const finish = app.editor.prepareSave();
  app.add();
  app.row(1).form.input('new');
  finish();
  app.undo();
  assert.equal(app.row(1).form.value, '');
  app.undo();
  assert.equal(app.row().form.value, 'saved');
  assert.equal(app.undoButton.disabled, true);
  assert.equal(app.editor.hasEntryChanges(), false);
  app.redo();
  app.editor.prepareSave()();
  assert.equal(app.undoButton.disabled, true);
  assert.equal(app.redoButton.disabled, true);
});

test('typing the original spelling restores its timestamp without adding empty fields', () => {
  const entry = { $: { id: 'e', dateModified: 'old' }, variant: ['original'] };
  const before = structuredClone(entry);
  const app = harness(entry);
  app.row().form.input('changed');
  app.row().form.input('original');
  assert.deepEqual(entry, before);
  assert.equal(app.editor.hasEntryChanges(), false);
  app.undo();
  assert.equal(app.row().form.value, 'changed');
  app.redo();
  assert.equal(app.editor.hasEntryChanges(), false);
});

test('local recovery preserves draft metadata and still blocks XML save until a spelling is supplied', () => {
  const entry = { variant: [''] };
  const original = harness(entry);
  original.row().metadata[0].input('युलि');
  const saved = JSON.parse(JSON.stringify({ entry, ...original.editor.recoveryData() }));
  assert.equal(saved.entry.field, undefined);
  const restored = harness(saved.entry);
  restored.editor.restoreDrafts([saved.entry], saved.drafts);
  restored.reload();
  assert.equal(restored.row().metadata[0].value, 'युलि');
  assert.equal(restored.editor.findEntryWithMetadataDraft(), saved.entry);
  restored.row().form.input('yuli');
  assert.equal(restored.editor.findEntryWithMetadataDraft(), undefined);
  assert.deepEqual(structuredClone(saved.entry.field), [devanagari('[yuli: युलि]')]);
});
