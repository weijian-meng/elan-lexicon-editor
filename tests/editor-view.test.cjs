const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");
const vm = require("node:vm");

const code = ts.transpileModule(fs.readFileSync("ui/src/DisplayOptions.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function dialog(storage, customTable, attachments) {
  const elements = {};
  function element() {
    return {
      dataset: {}, style: {}, options: [{ value: "100" }, { value: "150" }],
      classList: { add() {}, remove() {} },
      addEventListener(name, handler) { this[name] = handler; },
      querySelectorAll() { return []; },
      children: [], appendChild(child) { this.children.push(child); }, setAttribute() {},
      set innerHTML(_) { this.children = []; },
    };
  }
  const lookup = id => elements[id] ??= element();
  const root = { dataset: {}, style: { setProperty(key, value) { this[key] = value; } } };
  const document = {
    documentElement: root, getElementById: lookup, querySelector: selector => lookup(selector.slice(1)),
    createElement: element, addEventListener() {}, removeEventListener() {},
  };
  const table = customTable || {
    getAvailableColumns: () => [{ id: "unit", defaultSelected: true }],
    getDisplayConfig: () => ({ columns: ["unit"], expandMultiValue: false }),
    setDisplayConfig: () => assert.fail("Editor preferences should not rewrite table preferences"),
  };
  const options = {};
  vm.runInNewContext(code, {
    document, require: () => table, exports: options,
    localStorage: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  });
  options.init();
  options.show(attachments);
  return { root, elements, options };
}

test("editor view persists independently from table settings and shares the global scale", () => {
  const storage = new Map();
  for (const view of ["tree", "hybrid"]) {
    const { elements } = dialog(storage);
    elements.displayEditorView.value = view;
    elements.displayTextSize.value = "150";
    elements.displayOptionsApplyBtn.click();
    const reopened = dialog(storage);
    assert.equal(reopened.root.dataset.editorView, view);
    assert.equal(reopened.elements.displayEditorView.value, view);
    assert.equal(reopened.root.style["--lexicon-text-scale"], "1.5");
  }
});

test("cancel, restore defaults and unknown layouts keep a usable editor", () => {
  const storage = new Map([["entryEditorView", "unknown"]]);
  const { elements, options, root } = dialog(storage);
  assert.equal(elements.displayEditorView.value, "legacy");
  elements.displayEditorView.value = "tree";
  elements.displayOptionsApplyBtn.click();
  options.show();
  elements.displayOptionsRestoreBtn.click();
  elements.displayOptionsCancelBtn.click();
  options.show();
  assert.equal(elements.displayEditorView.value, "tree");
  elements.displayOptionsRestoreBtn.click();
  elements.displayOptionsApplyBtn.click();
  assert.equal(root.dataset.editorView, undefined);
  assert.equal(storage.has("entryEditorView"), false);
});

test("parent selection cascades, child overrides persist and only real columns are applied", () => {
  const columns = [
    { id: "variants", label: "Variants", scope: "entry", defaultSelected: true },
    { id: "entry:field [name=alt]", fieldName: "alt", scope: "entry" },
    { id: "entry:source", fieldName: "source", scope: "entry" },
    { id: "sense:example:text", scope: "sense", exampleChild: true },
    { id: "sense:example:translation", scope: "sense", exampleChild: true },
  ];
  let applied;
  const { elements } = dialog(new Map(), {
    getAvailableColumns: () => columns,
    getDisplayConfig: () => ({ columns: ["variants"], expandMultiValue: false }),
    setDisplayConfig: config => { applied = Array.from(config.columns); },
  }, new Map([
    ["alt", { parent: "variant", label: "Script" }],
    ["source", { parent: "variant", label: "Source" }],
  ]));
  const checks = {};
  function collect(el) {
    if (el.className === "column-row") {
      const [input, caption] = el.children.at(-1).children;
      checks[caption.textContent] = input;
    }
    el.children.forEach(collect);
  }
  collect(elements.displayColumnsList);
  function set(name, checked) {
    checks[name].checked = checked;
    checks[name].change();
  }
  assert.equal(checks.Entry.indeterminate, true);
  set("Entry", false);
  elements.displayOptionsApplyBtn.click();
  assert.equal(elements.displayColumnsError.style.display, "block");
  assert.equal(applied, undefined);
  set("Variants", true);
  assert.equal(checks.Script.checked, true);
  assert.equal(checks.Source.checked, true);
  set("Source", false);
  assert.equal(checks.Variants.checked, true);
  set("Sense", true);
  assert.equal(checks.Examples.checked, true);
  set("Text", false);
  assert.equal(checks.Examples.indeterminate, true);
  assert.equal(checks.Sense.indeterminate, true);
  elements.displayOptionsApplyBtn.click();
  assert.deepEqual(applied, ["variants", "entry:field [name=alt]", "sense:example:translation"]);
  elements.displayOptionsRestoreBtn.click();
  assert.equal(checks.Sense.indeterminate, false);
  assert.equal(checks.Translations.checked, false);
});
