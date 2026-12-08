const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function compile(path) {
  return ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const textApi = { exports: {} };
new Function('exports', compile('ui/src/elanText.ts'))(textApi.exports);
const compiled = compile('ui/src/SearchBar.ts');

function element() {
  const listeners = {};
  const classes = new Set(['hidden']);
  return {
    value: '', checked: false, dataset: {}, children: [],
    classList: {
      contains: name => classes.has(name),
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
    },
    set innerHTML(value) { this.children = []; },
    appendChild(child) { this.children.push(child); },
    addEventListener(name, listener) { listeners[name] = listener; },
    setAttribute() {}, focus() {},
    fire(name) { listeners[name](); },
  };
}

function harness(lexicon) {
  const elements = Object.fromEntries([
    'searchInput', 'searchCaseToggle', 'searchRegexToggle', 'searchWordToggle',
    'searchFieldsBtn', 'searchFieldsPopover', 'searchFieldsList',
    'searchSelectAllFields', 'searchDeselectAllFields',
  ].map(id => [id, element()]));
  const context = {
    exports: {}, require: () => textApi.exports,
    document: {
      getElementById: id => elements[id], createElement: element,
      addEventListener() {}, removeEventListener() {},
    },
  };
  vm.createContext(context);
  vm.runInContext(compiled, context);
  let matcher = null;
  context.exports.init({ getLexicon: () => lexicon, onFilterChange: value => { matcher = value; } });
  elements.searchFieldsBtn.fire('click');
  const checkboxes = () => elements.searchFieldsList.children.map(label => label.children[0]);
  function toggle(name, checked) {
    const checkbox = checkboxes().find(input => input.dataset.fieldName === name);
    assert.ok(checkbox, `Missing field checkbox: ${name}`);
    checkbox.checked = checked;
    checkbox.fire('change');
  }
  return {
    elements, toggle,
    fields: () => checkboxes().map(input => input.dataset.fieldName),
    checkedFields: () => checkboxes().filter(input => input.checked).map(input => input.dataset.fieldName),
    selectAll() { elements.searchSelectAllFields.fire('click'); },
    deselectAll() { elements.searchDeselectAllFields.fire('click'); },
    select(...names) {
      elements.searchDeselectAllFields.fire('click');
      for (const name of names) toggle(name, true);
    },
    search(query) { elements.searchInput.value = query; elements.searchInput.fire('input'); },
    matches: entry => matcher === null || matcher(entry),
  };
}

const named = (name, text) => ({ $: { name }, _: text });

test('selector discovers declared and undeclared custom names without a container option', () => {
  const app = harness({
    header: [{ 'custom-fields': [{ 'field-spec': [
      { $: { name: 'empty', level: 'entry' } },
      { $: { name: 'field', nameAttr: 'legacy-declaration', level: 'sense' } },
    ] }] }],
    entry: [{
      'lexical-unit': ['word'], field: [named('language', 'entry text')],
      sense: { field: named('source', 'sense text') },
    }],
  });
  assert.deepEqual(app.fields(), ['lexical-unit', 'empty', 'language', 'legacy-declaration', 'source']);
});

test('custom fields search independently across entry and sense values', () => {
  const entry = {
    field: [named('language', 'entry language'), named('source', 'entry source')],
    sense: [
      { field: named('language', 'sense language') },
      { field: [named('language', 'second sense'), named('source', 'sense source')] },
    ],
  };
  const app = harness({ entry: [entry] });
  app.select('language');
  for (const query of ['entry language', 'sense language', 'second sense']) {
    app.search(query);
    assert.equal(app.matches(entry), true, query);
  }
  for (const query of ['entry source', 'sense source']) {
    app.search(query);
    assert.equal(app.matches(entry), false, query);
  }
  app.toggle('language', false);
  app.toggle('source', true);
  app.search('sense source');
  assert.equal(app.matches(entry), true);
  app.search('sense language');
  assert.equal(app.matches(entry), false);
});

test('unchecking one custom field excludes only that field', () => {
  const entry = { field: [named('language', 'selected value'), named('source', 'excluded value')] };
  const app = harness({ entry: [entry] });
  app.toggle('source', false);
  app.search('selected value');
  assert.equal(app.matches(entry), true);
  app.search('excluded value');
  assert.equal(app.matches(entry), false);
  app.toggle('language', false);
  app.search('selected value');
  assert.equal(app.matches(entry), false);
});

test('all-fields search includes custom values but excludes names and XML attributes', () => {
  const entry = {
    $: { id: 'entry-id' }, 'lexical-unit': ['headword'],
    field: [named('custom-name', 'entry value')],
    sense: { field: named('sense-name', 'sense value') },
  };
  const app = harness({ entry: [entry] });
  for (const query of ['headword', 'entry value', 'sense value']) {
    app.search(query);
    assert.equal(app.matches(entry), true, query);
  }
  for (const query of ['entry-id', 'custom-name', 'sense-name']) {
    app.search(query);
    assert.equal(app.matches(entry), false, query);
  }
});

test('legacy direct custom fields and standard fields still share entry/sense scope', () => {
  const entry = {
    language: ['legacy entry'], note: ['entry note'],
    sense: { field: named('language', 'named sense'), note: ['sense note'] },
  };
  const app = harness({ entry: [entry] });
  app.select('language');
  for (const query of ['legacy entry', 'named sense']) {
    app.search(query);
    assert.equal(app.matches(entry), true);
  }
  app.search('note');
  assert.equal(app.matches(entry), false);
  app.select('note');
  for (const query of ['entry note', 'sense note']) {
    app.search(query);
    assert.equal(app.matches(entry), true);
  }
});

test('a custom field actually named field remains selectable without selecting siblings', () => {
  const entry = { field: [named('field', 'actual field'), named('other', 'other value')] };
  const app = harness({ entry: [entry] });
  app.select('field');
  app.search('actual field');
  assert.equal(app.matches(entry), true);
  app.search('other value');
  assert.equal(app.matches(entry), false);
});

test('unnamed field text remains searchable without selecting named fields', () => {
  const entry = { field: ['unlabelled text', named('other', 'sibling text')] };
  const app = harness({ entry: [entry] });
  app.select('field');
  app.search('unlabelled text');
  assert.equal(app.matches(entry), true);
  app.search('sibling text');
  assert.equal(app.matches(entry), false);
});

test('native example text and repeated translations are searchable in separate scopes', () => {
  const entry = {
    'lexical-unit': ['headword'],
    sense: [{
      gloss: ['sense-gloss'],
      example: [
        {
          $: { id: 'example-id' },
          text: { $: { lang: 'grv' }, _: 'original example sentence' },
          translation: [
            { $: { lang: 'en' }, _: 'first translated sentence' },
            { $: { lang: 'ne' }, _: 'दोस्रो वाक्य' },
          ],
        },
        { text: ['another example'], translation: 'another translation' },
      ],
    }, { example: 'legacy plain example' }],
  };
  const app = harness({ entry: [entry] });
  assert.deepEqual(app.fields(), ['lexical-unit', 'gloss', 'example', 'translation']);
  for (const query of ['original example', 'first translated', 'दोस्रो वाक्य', 'another translation']) {
    app.search(query);
    assert.equal(app.matches(entry), true, query);
  }
  app.search('example-id');
  assert.equal(app.matches(entry), false);

  app.select('translation');
  app.search('दोस्रो वाक्य');
  assert.equal(app.matches(entry), true);
  app.search('original example');
  assert.equal(app.matches(entry), false);

  app.select('example');
  app.search('legacy plain example');
  assert.equal(app.matches(entry), true);
  app.search('first translated');
  assert.equal(app.matches(entry), false);
});

test('nested text fields and named custom children are discovered without exposing containers', () => {
  const entry = {
    sense: [{ extension: { container: [{ field: named('dialect', 'nested value'), comment: ['nested comment'] }] } }],
  };
  const app = harness({ entry: [entry] });
  assert.deepEqual(app.fields(), ['comment', 'dialect']);
  app.select('dialect');
  app.search('nested value');
  assert.equal(app.matches(entry), true);
  app.search('nested comment');
  assert.equal(app.matches(entry), false);
});

test('select all and deselect all update the active filter and leave individual fields editable', () => {
  const entry = { 'lexical-unit': ['headword'], sense: { example: { text: 'original', translation: ['translated'] } } };
  const app = harness({ entry: [entry] });
  app.search('translated');
  assert.equal(app.matches(entry), true);
  app.deselectAll();
  assert.deepEqual(app.checkedFields(), []);
  assert.equal(app.matches(entry), false);
  app.toggle('translation', true);
  assert.equal(app.matches(entry), true);
  app.selectAll();
  assert.deepEqual(app.checkedFields(), app.fields());
  app.toggle('translation', false);
  assert.equal(app.matches(entry), false);
  app.toggle('translation', true);
  assert.equal(app.matches(entry), true);
});
