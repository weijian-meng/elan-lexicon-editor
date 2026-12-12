const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");
const vm = require("node:vm");

const code = ts.transpileModule(fs.readFileSync("ui/src/DisplayOptions.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function dialog(storage) {
  const elements = {};
  function element() {
    return {
      dataset: {}, style: {}, options: [{ value: "100" }, { value: "150" }],
      classList: { add() {}, remove() {} },
      addEventListener(name, handler) { this[name] = handler; },
      querySelectorAll() { return []; },
      appendChild() {}, setAttribute() {},
    };
  }
  const lookup = id => elements[id] ??= element();
  const root = { dataset: {}, style: { setProperty(key, value) { this[key] = value; } } };
  const document = {
    documentElement: root, getElementById: lookup, querySelector: selector => lookup(selector.slice(1)),
    createElement: element, addEventListener() {}, removeEventListener() {},
  };
  const table = {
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
  options.show();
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
