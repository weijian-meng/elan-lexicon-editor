const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const ts = require('typescript');
const source = fs.readFileSync('ui/src/elanText.ts', 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const api = { exports: {} };
new Function('module', 'exports', compiled)(api, api.exports);
const { resolveDeclaredElanField, setElanTextAt } = api.exports;

test('ELAN entry declarations resolve named values, empty fields and absent fields', () => {
  const entry = { field: [
    { $: { name: 'devanagari' }, _: 'मेमे' },
    { $: { name: 'phonetic_notes' } },
  ] };
  for (const [name, value] of [['devanagari', 'मेमे'], ['phonetic_notes', ''], ['language', '']]) {
    assert.deepEqual(resolveDeclaredElanField(entry, { name, level: 'entry' }), {
      name, fieldName: 'field', customName: name, value,
    });
  }
});

test('sense declarations use the same named representation and preserve attributes on edit', () => {
  const sense = { field: [{ $: { name: 'language', lang: 'en' }, _: 'grv' }] };
  const binding = resolveDeclaredElanField(sense, { name: 'language', level: 'sense' });
  assert.equal(binding.value, 'grv');
  assert.equal(binding.fieldName, 'field');
  setElanTextAt(sense.field, 0, 'new');
  assert.deepEqual(sense.field[0], { $: { name: 'language', lang: 'en' }, _: 'new' });
  assert.equal(sense.language, undefined);
});

test('preserves legacy direct fields but prefers named values when both exist', () => {
  const entry = { devanagari: ['legacy'] };
  assert.equal(resolveDeclaredElanField(entry, { name: 'devanagari' }).fieldName, 'devanagari');
  entry.field = { $: { name: 'devanagari' }, _: 'मेमे' };
  assert.equal(resolveDeclaredElanField(entry, { name: 'devanagari' }).value, 'मेमे');
  assert.equal(resolveDeclaredElanField(entry, { name: 'field', nameAttr: 'devanagari' }).value, 'मेमे');
});

function openSettings(lexicon) {
  const elements = new Map();
  function element(tag) {
    return {
      tag,
      parent: null,
      children: [],
      set innerHTML(_) { this.children = []; },
      appendChild(child) { child.parent = this; this.children.push(child); },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
      querySelector(selector) { return this.children.find(child => child.tag === selector); },
      querySelectorAll(selector) { return this.children.filter(child => '.' + child.className === selector); },
      addEventListener(name, handler) { this[name] = handler; },
    };
  }
  function getElementById(id) {
    if (id === 'fieldsTree' || id === 'configDialog') return null;
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  const document = {
    getElementById,
    querySelectorAll: () => [],
    createElement: element,
  };
  const config = { exports: {} };
  const configSource = fs.readFileSync('ui/src/ConfigDialog.ts', 'utf8');
  const compiledConfig = ts.transpileModule(configSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function('exports', 'require', 'document', compiledConfig)(config.exports, () => api.exports, document);
  let changeCount = 0;
  config.exports.init({ getLexicon: () => lexicon, onChange: () => changeCount++ });
  config.exports.show();
  const list = getElementById('customFieldsList');
  return {
    get changeCount() { return changeCount; },
    get rows() { return list.children; },
    save: () => getElementById('saveConfigBtn').click(),
    add(name) {
      getElementById('addCustomFieldBtn').click();
      list.children.at(-1).querySelector('input').value = name;
    },
    input: getElementById,
  };
}

test('saving settings preserves hyphens in existing and new custom field names', () => {
  const existing = { $: { name: 'variant-source', level: 'entry' }, _: '' };
  const customFields = { 'field-spec': [existing] };
  const entry = {
    variant: ['yuli'],
    field: [{ $: { name: 'variant-source' }, _: '[yuli: notebook]' }],
  };
  const lexicon = { header: [{ 'custom-fields': [customFields] }], entry: [entry] };
  const settings = openSettings(lexicon);
  for (const name of ['variant-devanagari', 'other field', '-leading']) settings.add(name);
  settings.save();

  assert.deepEqual(customFields['field-spec'].map(spec => spec.$.name), [
    'variant-source', 'variant-devanagari', 'other_field', '_leading',
  ]);
  assert.equal(resolveDeclaredElanField(entry, customFields['field-spec'][0].$).value, '[yuli: notebook]');
  assert.equal(settings.changeCount, 1);
});

test('saving unchanged settings leaves the header intact and reports no edit', () => {
  const headers = [
    { name: ['Example'] },
    { name: ['Example'], 'custom-fields': [{ 'field-spec': {
      $: { name: 'भाषा', level: 'all' }, _: 'Field description',
    } }] },
  ];
  for (const header of headers) {
    const before = structuredClone(header);
    const settings = openSettings({ header: [header] });
    settings.add('');
    settings.save();
    assert.deepEqual(header, before);
    assert.equal(settings.changeCount, 0);
  }
});

test('saving an edited info field reports the change and preserves existing header data', () => {
  const header = { name: ['Example'], author: [{ $: { lang: 'en' }, _: 'Original' }] };
  const settings = openSettings({ header });
  settings.input('configAuthor').value = 'Edited';
  settings.save();
  assert.deepEqual(header, { name: ['Example'], author: [{ $: { lang: 'en' }, _: 'Edited' }] });
  assert.equal(settings.changeCount, 1);
});

test('saving a level change and removal preserves the surviving field metadata', () => {
  const customFields = { 'field-spec': [
    { $: { name: 'remove-me', level: 'entry' }, _: '' },
    { $: { name: 'variant-source', level: 'entry', extra: 'kept' }, _: 'Field description' },
  ] };
  const settings = openSettings({ header: { 'custom-fields': [customFields] } });
  settings.rows[0].querySelector('button').onclick();
  settings.rows[0].querySelector('select').value = 'sense';
  settings.save();
  assert.deepEqual(customFields['field-spec'], [
    { $: { name: 'variant-source', level: 'sense', extra: 'kept' }, _: 'Field description' },
  ]);
  assert.equal(settings.changeCount, 1);
});
