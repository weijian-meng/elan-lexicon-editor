// Display options dialog controller.

import * as LexiconTable from "./LexiconTable";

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

  cancelBtn.addEventListener("click", hide);
  restoreBtn.addEventListener("click", handleRestoreDefaults);
  applyBtn.addEventListener("click", handleApply);
  dialogEl.addEventListener("click", handleOverlayClick);

  isInitialized = true;
}

export function show() {
  if (!isInitialized) init();
  if (!dialogEl) return;

  renderColumns();
  syncFromCurrentConfig();
  if (editorViewEl) editorViewEl.value = document.documentElement.dataset.editorView || DEFAULT_EDITOR_VIEW;
  if (textSizeEl) textSizeEl.value = textSize;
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

function renderColumns() {
  if (!columnsListEl) return;

  const available = getAvailableColumns();
  columnCheckboxes = new Map();
  columnsListEl.innerHTML = "";

  available.forEach((column) => {
    const label = document.createElement("label");
    label.setAttribute("for", `display_column_${column.id}`);

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = `display_column_${column.id}`;
    checkbox.value = column.id;
    checkbox.dataset.columnId = column.id;

    const text = document.createElement("span");
    text.textContent = column.label;

    label.appendChild(checkbox);
    label.appendChild(text);
    columnsListEl!.appendChild(label);

    columnCheckboxes.set(column.id, checkbox);
  });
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
