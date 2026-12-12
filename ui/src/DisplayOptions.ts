// Display options dialog controller.

import * as LexiconTable from "./LexiconTable";

type Attachments = ReturnType<typeof import("./EntryEditor").getFieldAttachments>;

const EDITOR_VIEW_KEY = "entryEditorView";
const DEFAULT_EDITOR_VIEW = "legacy";
let editorViewEl: HTMLSelectElement | null = null;

function applyEditorView(value: string) {
  const root = document.documentElement;
  if (value === "tree" || value === "hybrid") root.dataset.editorView = value;
  else delete root.dataset.editorView;
  document.getElementById("entryToggle")?.setAttribute("aria-expanded", "true");
}

const TEXT_SIZE_KEY = "lexiconTextSize";
const DEFAULT_TEXT_SIZE = "100";
let textSize = DEFAULT_TEXT_SIZE;

export interface DisplayOptionsConfig {
  onApply?: (config: { columns: string[]; expandMultiValue: boolean }) => void;
}

let dialogEl: HTMLElement | null = null;
let columnsListEl: HTMLElement | null = null;
let errorEl: HTMLElement | null = null;
let expandToggleEl: HTMLInputElement | null = null;
let textSizeEl: HTMLSelectElement | null = null;
let cancelBtn: HTMLElement | null = null;
let applyBtn: HTMLElement | null = null;
let restoreBtn: HTMLElement | null = null;
let tabButtons: HTMLElement[] = [];
let tabSections = new Map<string, HTMLElement>();
let columnCheckboxes = new Map<string, HTMLInputElement>();
let isInitialized = false;
const branches: { toggle: HTMLInputElement; children: HTMLInputElement[]; count: HTMLElement; group: boolean }[] = [];

function updateViewHint() {
  const hint = document.getElementById("editorViewHint");
  if (!hint) return;
  hint.textContent = editorViewEl?.value === "tree"
    ? "Follow the branches from the entry to its senses and nested fields."
    : editorViewEl?.value === "hybrid"
      ? "Each sense has its own card. Lines connect nested fields to their parents."
      : "Show the original editor with separate cards for field groups.";
}
let onApplyCallback:
  | ((config: { columns: string[]; expandMultiValue: boolean }) => void)
  | null = null;

export function init(options?: DisplayOptionsConfig) {
  if (isInitialized) return;

  dialogEl = document.getElementById("displayOptionsDialog");
  columnsListEl = document.getElementById("displayColumnsList");
  errorEl = document.getElementById("displayColumnsError");
  expandToggleEl = document.getElementById(
    "displayExpandToggle"
  ) as HTMLInputElement;
  editorViewEl = document.querySelector<HTMLSelectElement>("#displayEditorView");
  textSizeEl = document.querySelector<HTMLSelectElement>("#displayTextSize");
  cancelBtn = document.getElementById("displayOptionsCancelBtn");
  applyBtn = document.getElementById("displayOptionsApplyBtn");
  restoreBtn = document.getElementById("displayOptionsRestoreBtn");

  if (
    !dialogEl ||
    !columnsListEl ||
    !expandToggleEl ||
    !textSizeEl ||
    !cancelBtn ||
    !applyBtn ||
    !restoreBtn
  ) {
    console.warn("DisplayOptions dialog markup missing required elements.");
    return;
  }

  onApplyCallback =
    options && typeof options.onApply === "function" ? options.onApply : null;

  try {
    applyEditorView(localStorage.getItem(EDITOR_VIEW_KEY) || DEFAULT_EDITOR_VIEW);
    const savedSize = localStorage.getItem(TEXT_SIZE_KEY);
    if (savedSize && Array.from(textSizeEl.options).some(option => option.value === savedSize)) {
      applyTextSize(savedSize);
    }
  } catch {
    // The setting can still be changed for this session if storage is unavailable.
  }

  tabButtons = Array.from(dialogEl.querySelectorAll(".config-tab")) as HTMLElement[];
  tabSections = new Map();
  tabButtons.forEach((button) => {
    const tabName = button.dataset.tab;
    if (!tabName) return;
    const sectionId = `${tabName}Section`;
    const section = document.getElementById(sectionId);
    if (section) {
      tabSections.set(tabName, section);
    }
    button.addEventListener("click", () => activateTab(tabName));
  });

  editorViewEl?.addEventListener("change", updateViewHint);
  cancelBtn.addEventListener("click", hide);
  restoreBtn.addEventListener("click", handleRestoreDefaults);
  applyBtn.addEventListener("click", handleApply);
  dialogEl.addEventListener("click", handleOverlayClick);

  isInitialized = true;
}

export function show(attachments: Attachments = new Map()) {
  if (!isInitialized) init();
  if (!dialogEl) return;

  renderColumns(attachments);
  syncFromCurrentConfig();
  updateColumnState();
  if (editorViewEl) editorViewEl.value = document.documentElement.dataset.editorView || DEFAULT_EDITOR_VIEW;
  if (textSizeEl) textSizeEl.value = textSize;
  updateViewHint();
  activateTab("displayColumns");
  if (errorEl) errorEl.style.display = "none";

  dialogEl.classList.remove("hidden");
  document.addEventListener("keydown", handleKeydown);
}

export function hide() {
  if (!dialogEl) return;
  dialogEl.classList.add("hidden");
  if (errorEl) errorEl.style.display = "none";
  document.removeEventListener("keydown", handleKeydown);
}

function handleOverlayClick(event: MouseEvent) {
  if (event.target === dialogEl) {
    hide();
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    hide();
  }
}

function applyTextSize(size: string) {
  textSize = size;
  document.documentElement.style.setProperty("--lexicon-text-scale", String(Number(size) / 100));
}

function handleApply() {
  const selectedColumns = getSelectedColumns();
  if (selectedColumns.length === 0) {
    activateTab("displayColumns");
    if (errorEl) errorEl.style.display = "block";
    return;
  }

  if (errorEl) errorEl.style.display = "none";

  const expand = !!(expandToggleEl && expandToggleEl.checked);
  const nextView = editorViewEl?.value || DEFAULT_EDITOR_VIEW;
  if (nextView !== (document.documentElement.dataset.editorView || DEFAULT_EDITOR_VIEW)) {
    applyEditorView(nextView);
    try {
      if (nextView === DEFAULT_EDITOR_VIEW) localStorage.removeItem(EDITOR_VIEW_KEY);
      else localStorage.setItem(EDITOR_VIEW_KEY, nextView);
    } catch (error) {
      console.warn("Could not save entry editor view.", error);
    }
  }
  const nextTextSize = textSizeEl?.value || DEFAULT_TEXT_SIZE;
  if (nextTextSize !== textSize) {
    applyTextSize(nextTextSize);
    try {
      if (nextTextSize === DEFAULT_TEXT_SIZE) localStorage.removeItem(TEXT_SIZE_KEY);
      else localStorage.setItem(TEXT_SIZE_KEY, nextTextSize);
    } catch (error) {
      console.warn("Could not save lexicon text size.", error);
    }
  }

  const current = LexiconTable.getDisplayConfig();
  if (expand !== current.expandMultiValue ||
      selectedColumns.length !== current.columns.length ||
      selectedColumns.some((column, index) => column !== current.columns[index])) {
    LexiconTable.setDisplayConfig({
      columns: selectedColumns,
      expandMultiValue: expand,
    });
    onApplyCallback?.({ columns: selectedColumns, expandMultiValue: expand });
  }

  hide();
}

function handleRestoreDefaults() {
  if (editorViewEl) editorViewEl.value = DEFAULT_EDITOR_VIEW;
  if (textSizeEl) textSizeEl.value = DEFAULT_TEXT_SIZE;

  const available = getAvailableColumns();
  if (available.length === 0) return;

  available.forEach((column) => {
    const checkbox = columnCheckboxes.get(column.id);
    if (checkbox) {
      checkbox.checked = !!column.defaultSelected;
    }
  });

  updateViewHint();
  updateColumnState();
  if (expandToggleEl) {
    expandToggleEl.checked = false;
  }

  if (errorEl) errorEl.style.display = "none";
}

function getSelectedColumns() {
  const available = getAvailableColumns();
  const selected: string[] = [];
  available.forEach((column) => {
    const checkbox = columnCheckboxes.get(column.id);
    if (checkbox && checkbox.checked) {
      selected.push(column.id);
    }
  });
  return selected;
}

interface ColumnNode {
  label: string;
  id?: string;
  children: ColumnNode[];
}

const nativeLabels = new Map([
  ["entry:phonetic", "Phonetic"], ["entry:note", "Note"],
  ["entry:dateCreated", "Date created"], ["entry:dateModified", "Date modified"],
  ["sense:definition", "Definition"], ["sense:internal-note", "Internal note"],
  ["sense:comment", "Comment"], ["sense:order", "Sense order"],
  ["sense:example:text", "Text"], ["sense:example:translation", "Translations"],
]);

function columnTree(attachments: Attachments) {
  const entry: ColumnNode = { label: "Entry", children: [] };
  const sense: ColumnNode = { label: "Sense", children: [] };
  const examples: ColumnNode = { label: "Examples", children: [] };
  const columns = getAvailableColumns();
  const nodes = new Map<string, ColumnNode>();
  for (const column of columns) {
    const label = nativeLabels.get(column.id) || column.fieldName || column.label;
    nodes.set(column.id, { id: column.id, label, children: [] });
  }
  for (const column of columns) {
    let parent = column.scope === "sense" ? sense : entry;
    if (column.exampleChild) parent = examples;
    else if (parent === entry && column.fieldName) {
      const attachment = attachments.get(column.fieldName);
      const target = attachment?.parent;
      if (attachment) nodes.get(column.id)!.label = attachment.label;
      if (target === "variant") parent = nodes.get("variants") || entry;
      if (target === "phonetic") parent = nodes.get("entry:phonetic") || entry;
    }
    parent.children.push(nodes.get(column.id)!);
  }
  if (examples.children.length) sense.children.push(examples);
  return [entry, sense].filter(node => node.children.length);
}

function renderColumns(attachments: Attachments) {
  if (!columnsListEl) return;
  columnCheckboxes.clear();
  branches.length = 0;
  columnsListEl.innerHTML = "";
  columnsListEl.scrollTop = 0;
  for (const node of columnTree(attachments)) renderNode(columnsListEl, node);
}

// Return only real column inputs so grouping controls never enter the sidecar.
function renderNode(container: HTMLElement, node: ColumnNode): HTMLInputElement[] {
  const item = document.createElement("div");
  item.className = "column-node";
  const row = document.createElement("div");
  row.className = "column-row";
  const label = document.createElement("label");
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  if (node.id) {
    columnCheckboxes.set(node.id, toggle);
    toggle.dataset.columnId = node.id;
  }
  const caption = document.createElement("span");
  caption.textContent = node.label;
  label.appendChild(toggle);
  label.appendChild(caption);
  item.appendChild(row);
  container.appendChild(item);

  const children: HTMLInputElement[] = [];
  if (node.children.length) {
    const list = document.createElement("div");
    list.className = "column-children";
    const disclosure = document.createElement("button");
    disclosure.type = "button";
    disclosure.setAttribute("aria-label", node.label);
    disclosure.setAttribute("aria-expanded", "true");
    disclosure.addEventListener("click", () => {
      list.hidden = !list.hidden;
      disclosure.setAttribute("aria-expanded", String(!list.hidden));
    });
    row.appendChild(disclosure);
    item.appendChild(list);
    const count = document.createElement("span");
    count.className = "column-count";
    label.appendChild(count);
    for (const child of node.children) children.push(...renderNode(list, child));
    branches.push({ toggle, children, count, group: !node.id });
  }
  row.appendChild(label);
  toggle.addEventListener("change", () => {
    for (const child of children) child.checked = toggle.checked;
    updateColumnState();
  });
  return node.id ? [toggle, ...children] : children;
}

function updateColumnState() {
  for (const { toggle, children, count, group } of branches) {
    const selected = children.filter(input => input.checked).length;
    count.textContent = selected + " / " + children.length;
    // Variants and phonetic have their own selectable columns.
    if (group) {
      toggle.checked = selected === children.length;
      toggle.indeterminate = selected > 0 && !toggle.checked;
    }
  }
  const selected = Array.from(columnCheckboxes.values()).filter(input => input.checked).length;
  const total = document.getElementById("displayColumnCount");
  if (total) total.textContent = selected + " of " + columnCheckboxes.size;
  if (selected && errorEl) errorEl.style.display = "none";
}

function syncFromCurrentConfig() {
  if (!LexiconTable || typeof LexiconTable.getDisplayConfig !== "function")
    return;
  const config = LexiconTable.getDisplayConfig() || {};

  const columnsSet = new Set(
    Array.isArray(config.columns)
      ? config.columns
      : []
  );
  columnCheckboxes.forEach((checkbox, id) => {
    checkbox.checked = columnsSet.size === 0 ? true : columnsSet.has(id);
  });

  if (expandToggleEl) {
    expandToggleEl.checked = !!config.expandMultiValue;
  }
}

function activateTab(tabName: string) {
  tabButtons.forEach((button) => {
    if (!button || !button.dataset) return;
    if (button.dataset.tab === tabName) {
      button.classList.add("active");
    } else {
      button.classList.remove("active");
    }
  });

  tabSections.forEach((section, name) => {
    if (!section) return;
    if (name === tabName) {
      section.classList.add("active");
    } else {
      section.classList.remove("active");
    }
  });
}

function getAvailableColumns() {
  if (
    !LexiconTable ||
    typeof LexiconTable.getAvailableColumns !== "function"
  ) {
    return [];
  }
  return LexiconTable.getAvailableColumns();
}
