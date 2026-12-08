// Search bar controller: free-text query with optional case-sensitive,
// whole-word, and regex matching, plus per-field scoping for the entry list filter.

import { getElanText, toElanTextArray } from "./elanText";

export type EntryMatcher = (entry: any) => boolean;

export interface SearchBarConfig {
  getLexicon: () => any;
  // Called whenever the effective filter changes. `null` means "no filter"
  // (empty query, or an invalid regex pattern while typing).
  onFilterChange: (matcher: EntryMatcher | null) => void;
}

// Human-friendly labels for well-known ELAN lexicon fields. Custom fields
// fall back to their raw field name.
const KNOWN_FIELD_LABELS: Record<string, string> = {
  "lexical-unit": "Lexical Unit",
  variant: "Variants",
  "morph-type": "Morph Type",
  phonetic: "Phonetic",
  note: "Note",
  "grammatical-category": "Grammatical Category",
  gloss: "Gloss",
  definition: "Definition",
  example: "Example Text",
  translation: "Translation",
};

const KNOWN_FIELD_ORDER = Object.keys(KNOWN_FIELD_LABELS);

let inputEl: HTMLInputElement | null = null;
let caseToggleEl: HTMLButtonElement | null = null;
let regexToggleEl: HTMLButtonElement | null = null;
let wordToggleEl: HTMLButtonElement | null = null;
let fieldsBtnEl: HTMLButtonElement | null = null;
let popoverEl: HTMLElement | null = null;
let selectAllFieldsEl: HTMLButtonElement | null = null;
let deselectAllFieldsEl: HTMLButtonElement | null = null;
let fieldsListEl: HTMLElement | null = null;

let getLexiconFn: (() => any) | null = null;
let onFilterChangeFn: ((matcher: EntryMatcher | null) => void) | null = null;

let query = "";
let caseSensitive = false;
let useRegex = false;
let wholeWord = false;
let allFields = true;
// Field names selected for scoped search. Only used when `allFields` is false.
// Field names are matched at both entry and sense level (e.g. a "note"
// checkbox searches entry notes and sense notes).
let selectedFields = new Set<string>();

let isInitialized = false;

export function init(config: SearchBarConfig) {
  if (isInitialized) return;

  inputEl = document.getElementById("searchInput") as HTMLInputElement | null;
  caseToggleEl = document.getElementById(
    "searchCaseToggle"
  ) as HTMLButtonElement | null;
  regexToggleEl = document.getElementById(
    "searchRegexToggle"
  ) as HTMLButtonElement | null;
  wordToggleEl = document.getElementById(
    "searchWordToggle"
  ) as HTMLButtonElement | null;
  fieldsBtnEl = document.getElementById(
    "searchFieldsBtn"
  ) as HTMLButtonElement | null;
  popoverEl = document.getElementById("searchFieldsPopover");
  selectAllFieldsEl = document.getElementById("searchSelectAllFields") as HTMLButtonElement | null;
  deselectAllFieldsEl = document.getElementById("searchDeselectAllFields") as HTMLButtonElement | null;
  fieldsListEl = document.getElementById("searchFieldsList");

  if (
    !inputEl ||
    !caseToggleEl ||
    !regexToggleEl ||
    !wordToggleEl ||
    !fieldsBtnEl ||
    !popoverEl ||
    !selectAllFieldsEl ||
    !deselectAllFieldsEl ||
    !fieldsListEl
  ) {
    console.warn("Search bar markup missing required elements.");
    return;
  }

  getLexiconFn = config && typeof config.getLexicon === "function" ? config.getLexicon : null;
  onFilterChangeFn =
    config && typeof config.onFilterChange === "function"
      ? config.onFilterChange
      : null;

  inputEl.addEventListener("input", () => {
    query = inputEl!.value;
    notifyFilterChange();
  });

  inputEl.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && inputEl!.value) {
      event.stopPropagation();
      reset();
    }
  });

  caseToggleEl.addEventListener("click", () => {
    caseSensitive = !caseSensitive;
    syncCaseToggle();
    notifyFilterChange();
    inputEl!.focus();
  });

  regexToggleEl.addEventListener("click", () => {
    useRegex = !useRegex;
    syncRegexToggle();
    notifyFilterChange();
    inputEl!.focus();
  });

  wordToggleEl.addEventListener("click", () => {
    wholeWord = !wholeWord;
    syncWordToggle();
    notifyFilterChange();
    inputEl!.focus();
  });

  fieldsBtnEl.addEventListener("click", () => {
    if (popoverEl!.classList.contains("hidden")) openPopover();
    else closePopover();
  });

  selectAllFieldsEl.addEventListener("click", () => setAllFields(true));
  deselectAllFieldsEl.addEventListener("click", () => setAllFields(false));

  isInitialized = true;
  syncCaseToggle();
  syncRegexToggle();
  syncWordToggle();
  syncFieldsButton();
}

// Clears the query and restores default options (plain text, all fields).
export function reset() {
  if (!isInitialized) return;
  query = "";
  caseSensitive = false;
  useRegex = false;
  wholeWord = false;
  allFields = true;
  selectedFields = new Set<string>();
  if (inputEl) inputEl.value = "";
  syncCaseToggle();
  syncRegexToggle();
  syncWordToggle();
  syncFieldsButton();
  closePopover();
  notifyFilterChange();
}

export function setEnabled(enabled: boolean) {
  if (!isInitialized) return;
  if (inputEl) inputEl.disabled = !enabled;
  if (caseToggleEl) caseToggleEl.disabled = !enabled;
  if (regexToggleEl) regexToggleEl.disabled = !enabled;
  if (wordToggleEl) wordToggleEl.disabled = !enabled;
  if (fieldsBtnEl) fieldsBtnEl.disabled = !enabled;
  if (!enabled) closePopover();
}

function syncCaseToggle() {
  if (!caseToggleEl) return;
  caseToggleEl.classList.toggle("active", caseSensitive);
  caseToggleEl.setAttribute("aria-pressed", caseSensitive ? "true" : "false");
}

function syncRegexToggle() {
  if (!regexToggleEl) return;
  regexToggleEl.classList.toggle("active", useRegex);
  regexToggleEl.setAttribute("aria-pressed", useRegex ? "true" : "false");
}

function syncWordToggle() {
  if (!wordToggleEl) return;
  wordToggleEl.classList.toggle("active", wholeWord);
  wordToggleEl.setAttribute("aria-pressed", wholeWord ? "true" : "false");
}

function syncFieldsButton() {
  if (!fieldsBtnEl) return;
  fieldsBtnEl.classList.toggle("active", !allFields);
  fieldsBtnEl.setAttribute("aria-pressed", !allFields ? "true" : "false");
}

function openPopover() {
  if (!popoverEl) return;
  renderFieldsList();
  popoverEl.classList.remove("hidden");
  fieldsBtnEl?.setAttribute("aria-expanded", "true");
  document.addEventListener("mousedown", handleDocumentMouseDown);
  document.addEventListener("keydown", handleDocumentKeydown);
}

function closePopover() {
  if (!popoverEl || popoverEl.classList.contains("hidden")) return;
  popoverEl.classList.add("hidden");
  fieldsBtnEl?.setAttribute("aria-expanded", "false");
  document.removeEventListener("mousedown", handleDocumentMouseDown);
  document.removeEventListener("keydown", handleDocumentKeydown);
}

function handleDocumentMouseDown(event: MouseEvent) {
  const target = event.target as Node | null;
  if (!target) return;
  if (popoverEl && popoverEl.contains(target)) return;
  if (fieldsBtnEl && fieldsBtnEl.contains(target)) return;
  closePopover();
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    closePopover();
    fieldsBtnEl?.focus();
  }
}

function setAllFields(checked: boolean) {
  allFields = checked;
  selectedFields.clear();
  renderFieldsList();
  syncFieldsButton();
  notifyFilterChange();
}

function renderFieldsList() {
  if (!fieldsListEl) return;

  const fields = getAvailableFields();
  fieldsListEl.innerHTML = "";
  if (selectAllFieldsEl) selectAllFieldsEl.disabled = fields.length === 0;
  if (deselectAllFieldsEl) deselectAllFieldsEl.disabled = fields.length === 0;

  fields.forEach((field) => {
    const label = document.createElement("label");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = allFields || selectedFields.has(field.name);
    checkbox.dataset.fieldName = field.name;
    checkbox.addEventListener("change", () => {
      if (allFields) selectedFields = new Set(fields.map(item => item.name));
      if (checkbox.checked) selectedFields.add(field.name);
      else selectedFields.delete(field.name);
      allFields = fields.every(item => selectedFields.has(item.name));
      if (allFields) selectedFields.clear();
      syncFieldsButton();
      notifyFilterChange();
    });

    const text = document.createElement("span");
    text.textContent = field.label;

    label.appendChild(checkbox);
    label.appendChild(text);
    fieldsListEl!.appendChild(label);
  });
}

// Walk stored XML elements for both field discovery and value matching.
// Container elements such as senses group their children. Native example
// <text> keeps the Example Text scope, and <translation> has its own scope.
function forEachSearchField(entry: any, visit: (name: string, text: string) => void) {
  function walkChildren(node: any, parentTag?: string) {
    if (!node || typeof node !== "object") return;
    for (const [tag, values] of Object.entries(node)) {
      if (tag === "$" || tag === "_") continue;
      for (const value of Array.isArray(values) ? values : [values]) {
        const element = value && typeof value === "object" ? value : null;
        if (tag === "sense") {
          walkChildren(element, tag);
          continue;
        }
        const customName = tag === "field" ? element?.$?.name : undefined;
        const name = typeof customName === "string" && customName
          ? customName
          : parentTag === "example" && tag === "text" ? "example" : tag;
        const text = getElanText(value);
        if (!element || "_" in element || Object.keys(element).every(key => key === "$")) {
          visit(name, text);
        }
        walkChildren(element, tag);
      }
    }
  }

  walkChildren(entry);
}

// Include observed text fields and custom field declarations from the header.
function getAvailableFields(): { name: string; label: string }[] {
  const names = new Set<string>();
  const lexicon = getLexiconFn ? getLexiconFn() : null;

  if (lexicon) {
    const entries = toElanTextArray(lexicon.entry);
    entries.forEach((entry: any) => {
      forEachSearchField(entry, (name) => names.add(name));
    });

    for (const header of toElanTextArray(lexicon.header)) {
      if (!header || typeof header !== "object") continue;
      for (const group of toElanTextArray(header["custom-fields"])) {
        if (!group || typeof group !== "object") continue;
        for (const spec of toElanTextArray(group["field-spec"])) {
          if (!spec || typeof spec !== "object") continue;
          const declared = spec.$?.name;
          const name = declared === "field" ? spec.$?.nameAttr || declared : declared;
          if (name) names.add(name);
        }
      }
    }
  }

  const known = KNOWN_FIELD_ORDER.filter((name) => names.has(name));
  const extras = Array.from(names)
    .filter((name) => !Object.hasOwn(KNOWN_FIELD_LABELS, name))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  return known.concat(extras).map((name) => ({
    name,
    label: Object.hasOwn(KNOWN_FIELD_LABELS, name) ? KNOWN_FIELD_LABELS[name] : name,
  }));
}

function notifyFilterChange() {
  if (!inputEl) return;

  let matcher: EntryMatcher | null = null;
  let invalidPattern = false;

  if (query) {
    const fields = allFields ? null : selectedFields;

    let pattern = useRegex
      ? query
      : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    if (wholeWord) {
      pattern = `\\b(?:${pattern})\\b`;
    }

    const flags = caseSensitive ? "" : "i";
    try {
      const re = new RegExp(pattern, flags);
      matcher = (entry) =>
        getSearchTextValues(entry, fields).some((text) => re.test(text));
    } catch {
      // Pattern is invalid (common mid-typing): keep the list unfiltered
      // and flag the input instead of hiding all entries.
      invalidPattern = true;
    }
  }

  inputEl.classList.toggle("invalid", invalidPattern);
  inputEl.title = invalidPattern ? "Invalid regular expression" : "";

  if (onFilterChangeFn) onFilterChangeFn(matcher);
}

function getSearchTextValues(entry: any, fields: Set<string> | null): string[] {
  const values: string[] = [];
  forEachSearchField(entry, (name, value) => {
    if (fields && !fields.has(name)) return;
    const text = value.trim();
    if (text) values.push(text);
  });

  return values;
}
