const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

function element() {
  return {
    children: [], dataset: {}, classList: { add() {} },
    set innerHTML(_) { this.children = []; },
    appendChild(child) { this.children.push(child); },
    addEventListener() {}, closest() { return null; },
  };
}

test('custom and native example columns render expanded values and restore the compact view', () => {
  function load(name) {
    const source = fs.readFileSync('ui/src/' + name + '.ts', 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exports = {};
    new Function('exports', 'require', 'document', js)(exports, load, { createElement: element });
    return exports;
  }
  const table = load('LexiconTable');
  const body = element();
  const entry = { $: { id: 'one' }, field: [{ $: { name: 'Source-A' }, _: 'book' }],
    sense: [{ example: [{ text: 'a', translation: ['first', 'second'] }] }] };
  table.init({ tbody: body, headerRow: element() });
  table.discoverColumns({ entry: [entry] });
  const columns = ['entry:field [name=Source-A]', 'sense:example:translation'];
  table.resetDisplayConfig({ columns, expandMultiValue: true });
  table.render([entry], null);
  const expanded = body.children[0].children;
  assert.deepEqual(expanded.map(cell => cell.children.map(line => line.textContent)), [['book'], ['first', 'second']]);
  table.setDisplayConfig({ expandMultiValue: false });
  assert.deepEqual(body.children[0].children.map(cell => cell.textContent), ['book', 'first | second']);
  table.discoverColumns({ entry: [] });
  table.resetDisplayConfig();
  assert.equal(table.getAvailableColumns().some(c => c.id === columns[0]), false);
  assert.equal(table.getDisplayConfig().expandMultiValue, false);
});
