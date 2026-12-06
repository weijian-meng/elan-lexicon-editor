// Config dialog component for lexicon header, fields tree, and custom fields

import { LexiconEntry } from "./LexiconTable";
import { ElanTextObject, getFirstElanText, setFirstElanText, toElanTextArray } from "./elanText";

type CustomFieldSpec = ElanTextObject & { $: Record<string, string> };

const headerInputs = {
  configName: "name",
  configLanguage: "language",
  configDescription: "description",
  configAuthor: "author",
  configVersion: "version",
  sortOrder: "sort-order",
};

const initialHeaderValues = new WeakMap<HTMLInputElement | HTMLTextAreaElement, string>();
const originalFieldRows = new WeakMap<HTMLElement, {
  spec: CustomFieldSpec;
  name: string;
  level: string;
}>();

type LexiconHeader = {
  name?: any;
  language?: any;
  description?: any;
  author?: any;
  version?: any;
  "sort-order"?: any;
  "custom-fields"?: [{ "field-spec"?: any | any[] }];
  [key: string]: any;
};

type Lexicon = {
  header: LexiconHeader | LexiconHeader[];
  entry?: LexiconEntry[];
};

export interface ConfigDialogOptions {
  getLexicon: () => Lexicon | null;
  onChange: () => void;
}

let getLexicon: (() => Lexicon | null) | null = null;
let onChange: (() => void) | null = null;

// DOM refs
let dialogEl: HTMLElement | null = null,
  tabs: NodeListOf<HTMLElement> | null = null,
  sections: NodeListOf<HTMLElement> | null = null,
  fieldsTree: HTMLElement | null = null,
  customFieldsList: HTMLElement | null = null,
  addCustomFieldBtn: HTMLElement | null = null,
  cancelBtn: HTMLElement | null = null,
  saveBtn: HTMLElement | null = null;

function $(id: string): HTMLElement | null {
  return document.getElementById(id);
}

export function init(options: ConfigDialogOptions) {
  getLexicon =
    options && typeof options.getLexicon === "function"
      ? options.getLexicon
      : null;
  onChange =
    options && typeof options.onChange === "function" ? options.onChange : null;

  dialogEl = $("configDialog");
  fieldsTree = $("fieldsTree");
  customFieldsList = $("customFieldsList");
  addCustomFieldBtn = $("addCustomFieldBtn");
  cancelBtn = $("cancelConfigBtn");
  saveBtn = $("saveConfigBtn");
  tabs = document.querySelectorAll("#configDialog .config-tab");
  sections = document.querySelectorAll("#configDialog .config-section");

  // Tabs
  if (tabs && sections) {
    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.tab;
        tabs!.forEach((t) => t.classList.remove("active"));
        sections!.forEach((s) => s.classList.remove("active"));
        tab.classList.add("active");
        const section = document.getElementById(`${target}Section`);
        if (section) section.classList.add("active");
      });
    });
  }

  if (addCustomFieldBtn)
    addCustomFieldBtn.addEventListener("click", handleAddCustomField);
  if (cancelBtn) cancelBtn.addEventListener("click", hide);
  if (saveBtn) saveBtn.addEventListener("click", handleSaveConfig);
}

export function show() {
  const lexicon = getLexicon ? getLexicon() : null;
  if (!lexicon) {
    alert("Please create or open a lexicon first.");
    return;
  }

  const header = Array.isArray(lexicon.header)
    ? lexicon.header[0]
    : lexicon.header;
  if (!header) return;

  for (const [id, key] of Object.entries(headerInputs)) {
    const input = $(id) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!input) continue;
    input.value = getFirstElanText(header[key]);
    initialHeaderValues.set(input, input.value);
  }

  renderFieldsTree(header);
  renderCustomFields(header);
  if (dialogEl) dialogEl.classList.remove("hidden");
}

export function hide() {
  if (dialogEl) dialogEl.classList.add("hidden");
}

function renderFieldsTree(header: LexiconHeader) {
  if (!fieldsTree) return;
  fieldsTree.innerHTML = "";

  const entryNode = createTreeItem("entry", "root");
  fieldsTree.appendChild(entryNode);

  const entryFields = ["lexical-unit", "morph-type"];
  entryFields.forEach((f) => {
    const el = createTreeItem(f, "entry");
    entryNode.querySelector(".tree-item-children")!.appendChild(el);
  });

  const senseNode = createTreeItem("sense", "entry");
  entryNode.querySelector(".tree-item-children")!.appendChild(senseNode);
  const senseFields = ["grammatical-category", "gloss"];
  senseFields.forEach((f) => {
    const el = createTreeItem(f, "sense");
    senseNode.querySelector(".tree-item-children")!.appendChild(el);
  });

  if (header["custom-fields"] && header["custom-fields"][0]) {
    const container = header["custom-fields"][0];
    if (Array.isArray(container["field-spec"])) {
      container["field-spec"].forEach((field) => {
        if (field && field.$) {
          const el = createTreeItem(
            `${field.$.name} (custom)`,
            field.$.level || "entry"
          );
          if (field.$.level === "sense") {
            senseNode.querySelector(".tree-item-children")!.appendChild(el);
          } else {
            entryNode.querySelector(".tree-item-children")!.appendChild(el);
          }
        }
      });
    } else if (container["field-spec"] && container["field-spec"].$) {
      const field = container["field-spec"];
      const el = createTreeItem(
        `${field.$.name} (custom)`,
        field.$.level || "entry"
      );
      if (field.$.level === "sense") {
        senseNode.querySelector(".tree-item-children")!.appendChild(el);
      } else {
        entryNode.querySelector(".tree-item-children")!.appendChild(el);
      }
    }
  }
}

function createTreeItem(name: string, level: string) {
  const div = document.createElement("div");
  div.className = "tree-item";
  const content = document.createElement("div");
  content.className = "tree-item-content";
  const icon = document.createElement("span");
  icon.className = "tree-item-icon";
  icon.onclick = () => {
    const children = div.querySelector(
      ".tree-item-children"
    ) as HTMLElement | null;
    if (children) {
      children.style.display =
        children.style.display === "none" ? "block" : "none";
      icon.textContent = children.style.display === "none" ? "▶" : "▼";
    }
  };
  const label = document.createElement("span");
  label.className = "tree-item-label";
  label.textContent = name;
  content.appendChild(icon);
  content.appendChild(label);
  div.appendChild(content);
  if (level !== "leaf") {
    const children = document.createElement("div");
    children.className = "tree-item-children";
    div.appendChild(children);
  }
  return div;
}

function getCustomFieldSpecs(header: LexiconHeader): CustomFieldSpec[] {
  return toElanTextArray(header["custom-fields"]?.[0]?.["field-spec"]).filter(
    (field): field is CustomFieldSpec => !!(field && typeof field === "object" && field.$)
  );
}

function renderCustomFields(header: LexiconHeader) {
  if (!customFieldsList) return;
  customFieldsList.innerHTML = "";
  for (const spec of getCustomFieldSpecs(header)) {
    customFieldsList.appendChild(createCustomFieldElement(spec));
  }
}

function createCustomFieldElement(spec?: CustomFieldSpec) {
  const div = document.createElement("div");
  div.className = "custom-field";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.value = spec?.$.name || "";
  nameInput.placeholder = "Field name";
  const levelSelect = document.createElement("select");
  levelSelect.innerHTML = '<option value="entry">Entry</option><option value="sense">Sense</option>';
  levelSelect.value = spec?.$.level === "sense" ? "sense" : "entry";
  if (spec) {
    originalFieldRows.set(div, { spec, name: nameInput.value, level: levelSelect.value });
  }
  const removeButton = document.createElement("button");
  removeButton.textContent = "Remove";
  removeButton.className = "button danger";
  removeButton.onclick = () => div.remove();
  div.appendChild(nameInput);
  div.appendChild(levelSelect);
  div.appendChild(removeButton);
  return div;
}

function handleAddCustomField() {
  if (!customFieldsList) return;
  customFieldsList.appendChild(createCustomFieldElement());
}

function saveCustomFields(header: LexiconHeader): boolean {
  if (!customFieldsList) return false;
  const previous = getCustomFieldSpecs(header);
  const next: CustomFieldSpec[] = [];
  for (const row of Array.from(customFieldsList.querySelectorAll<HTMLElement>(".custom-field"))) {
    const name = row.querySelector("input")?.value || "";
    const level = row.querySelector("select")?.value || "entry";
    const original = originalFieldRows.get(row);
    // ELAN field names can contain hyphens after the first character.
    const fieldName = original && name === original.name
      ? original.spec.$.name
      : name.replace(/[^a-zA-Z0-9_-]|^-/g, "_");
    if (original && fieldName === original.spec.$.name && level === original.level) {
      next.push(original.spec);
      continue;
    }
    if (!fieldName) continue;
    const attributes: Record<string, string> = { ...original?.spec.$, name: fieldName };
    if (!original || level !== original.level) attributes.level = level;
    next.push({ ...(original?.spec ?? { _: "" }), $: attributes });
  }

  if (previous.length === next.length && previous.every((spec, index) => spec === next[index])) {
    return false;
  }
  if (!header["custom-fields"]) header["custom-fields"] = [{}];
  if (!header["custom-fields"][0]) header["custom-fields"][0] = {};
  header["custom-fields"][0]["field-spec"] = next;
  return true;
}

function handleSaveConfig() {
  const lexicon = getLexicon ? getLexicon() : null;
  if (!lexicon) return;
  const header = Array.isArray(lexicon.header)
    ? lexicon.header[0]
    : lexicon.header;
  if (!header) return;

  let changed = saveCustomFields(header);
  for (const [id, key] of Object.entries(headerInputs)) {
    const input = $(id) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!input || input.value === initialHeaderValues.get(input)) continue;
    if (input.value === getFirstElanText(header[key])) continue;
    setFirstElanText(header, key, input.value);
    changed = true;
  }

  if (changed) onChange?.();
  hide();
}
