// Lexicon Table Module

import { discoverDiffFields } from "./diffFields";
import { ElanTextValue, getElanText, getElanTextValues } from "./elanText";

export interface LexiconEntry {
  $: { id: string; dateCreated?: string; dateModified?: string };
  "lexical-unit"?: ElanTextValue | ElanTextValue[];
  "morph-type"?: ElanTextValue | ElanTextValue[];
  variant?: ElanTextValue | ElanTextValue[];
  sense?: LexiconSense[];
  [key: string]: any;
}

export interface LexiconSense {
  $: { id: string; order?: string };
  "grammatical-category"?: ElanTextValue | ElanTextValue[];
  gloss?: ElanTextValue | ElanTextValue[];
  [key: string]: any;
}

interface ColumnDefinition {
  scope: "entry" | "sense";
  fieldName?: string;
  exampleChild?: boolean;
  id: string;
  label: string;
  className?: string;
  getValues: (entry: LexiconEntry) => any[];
}

interface DisplayConfig {
  columns: string[];
  expandMultiValue: boolean;
}

let tbodyEl: HTMLElement | null = null;
let headerRowEl: HTMLElement | null = null;
let headerCells: HTMLElement[] = [];
let onSelect: ((entry: LexiconEntry) => void) | null = null;

let storedEntries: LexiconEntry[] = [];
let selectedEntryId: string | null = null;
let lexicalOrderDefinition: string[] = [];
let lexicalOrderMap = new Map<string, number>();
let lexicalOrderMatchers: string[] = [];

const DEFAULT_COLUMNS = [
  "lexical-unit",
  "variants",
  "morph-type",
  "grammatical-category",
  "gloss",
];

const COLUMN_DEFINITIONS: ColumnDefinition[] = [
  {
    id: "lexical-unit",
    scope: "entry",
    label: "Lexical Unit",
    className: "col-lexical-unit",
    getValues(entry) {
      if (!entry || !entry["lexical-unit"]) return [];
      return getElanTextValues(entry["lexical-unit"]);
    },
  },
  {
    id: "variants",
    scope: "entry",
    label: "Variants",
    className: "col-variants",
    getValues(entry) {
      if (!entry || !entry.variant) return [];
      return getElanTextValues(entry.variant);
    },
  },
  {
    id: "morph-type",
    scope: "entry",
    label: "Morph Type",
    className: "col-morph-type",
    getValues(entry) {
      if (!entry || !entry["morph-type"]) return [];
      return getElanTextValues(entry["morph-type"]);
    },
  },
  {
    id: "grammatical-category",
    scope: "sense",
    label: "Grammatical Category",
    className: "col-grammatical-category",
    getValues(entry) {
      const senses = (entry && entry.sense) || [];
      const values: string[] = [];
      senses.forEach((sense) => {
        if (!sense) return;
        values.push(...getElanTextValues(sense["grammatical-category"]));
      });
      return values;
    },
  },
  {
    id: "gloss",
    scope: "sense",
    label: "Gloss",
    className: "col-gloss",
    getValues(entry) {
      const senses = (entry && entry.sense) || [];
      const values: string[] = [];
      senses.forEach((sense) => {
        if (!sense) return;
        values.push(...getElanTextValues(sense.gloss));
      });
      return values;
    },
  },
];

const columnMap = new Map(COLUMN_DEFINITIONS.map((def) => [def.id, def]));

export function discoverColumns(lexicon: any) {
  columnMap.clear();
  COLUMN_DEFINITIONS.forEach(def => columnMap.set(def.id, def));
  const fields = discoverDiffFields([lexicon]);
  for (const key of ["phonetic", "note"]) fields.entry.add(key);
  for (const key of ["definition", "comment", "internal-note", "example"]) fields.sense.add(key);
  for (const scope of ["entry", "sense"] as const) {
    for (const key of fields[scope]) {
      if (scope === "entry" && ["lexical-unit", "variant", "morph-type"].includes(key)) continue;
      if (scope === "sense" && ["grammatical-category", "gloss"].includes(key)) continue;
      if (scope === "sense" && key === "example") {
        for (const child of ["text", "translation"]) {
          const id = "sense:example:" + child;
          columnMap.set(id, { id, scope, exampleChild: true, label: child === "text" ? "Example text" : "Example translations",
            getValues: entry => toArray(entry.sense).flatMap(sense =>
              toArray(sense.example).flatMap(example => getElanTextValues(example?.[child]))) });
        }
        continue;
      }
      const name = key.match(/^field \[name=(.*)\]$/)?.[1];
      const id = scope + ":" + key;
      columnMap.set(id, { id, scope, fieldName: name || key, label: (scope === "entry" ? "Entry · " : "Sense · ") + (name || key),
        getValues(entry) {
          const nodes = scope === "entry" ? [entry] : toArray(entry.sense);
          return nodes.flatMap(node => {
            if (name) {
              const named = toArray(node.field).filter(field => field?.$?.name === name);
              return named.length ? named : getElanTextValues(node[name]);
            }
            return getElanTextValues(node[key] ?? node.$?.[key]);
          });
        } });
    }
  }
}

export function resetDisplayConfig(config?: Partial<DisplayConfig>) {
  const columns = sanitizeColumns(config?.columns ?? []);
  applyDisplayConfig({ columns: columns.length ? columns : DEFAULT_COLUMNS,
    expandMultiValue: config?.expandMultiValue === true });
}

let displayConfig: DisplayConfig = {
  columns: DEFAULT_COLUMNS.slice(),
  expandMultiValue: false,
};

const sortState = {
  field: "lexical-unit",
  direction: "asc",
};

export function init(opts: {
  tbody: HTMLElement | null;
  headerRow?: HTMLElement | null;
  onSelect?: (entry: LexiconEntry) => void;
}) {
  tbodyEl = opts && opts.tbody ? opts.tbody : null;
  headerRowEl =
    opts && opts.headerRow
      ? opts.headerRow
      : document.querySelector(".lexicon-table thead tr");
  onSelect =
    opts && typeof opts.onSelect === "function" ? opts.onSelect : null;

  renderHeader();
  updateHeaderIndicators();
}

export function render(
  entries: LexiconEntry[],
  selectedId: string | null,
  options?: { sortOrder?: string }
) {
  if (!tbodyEl) return;

  storedEntries = Array.isArray(entries) ? entries.slice() : [];
  selectedEntryId = selectedId || null;

  applySortOrder(options && options.sortOrder);
  applySortAndRender();
}

export function setDisplayConfig(config: Partial<DisplayConfig>) {
  if (!config || typeof config !== "object") return;

  const next: DisplayConfig = {
    columns: displayConfig.columns.slice(),
    expandMultiValue: displayConfig.expandMultiValue,
  };

  if (Object.prototype.hasOwnProperty.call(config, "columns")) {
    const sanitized = sanitizeColumns(config.columns);
    if (sanitized.length > 0) {
      next.columns = sanitized;
    } else if (next.columns.length === 0) {
      next.columns = DEFAULT_COLUMNS.slice();
    }
  }

  if (Object.prototype.hasOwnProperty.call(config, "expandMultiValue")) {
    next.expandMultiValue = !!config.expandMultiValue;
  }

  const added = next.columns.find(id => !displayConfig.columns.includes(id));
  applyDisplayConfig(next);
  if (added) {
    headerCells.find(cell => cell.dataset.field === added)?.scrollIntoView({
      block: "nearest", inline: "nearest",
    });
  }
}

function applyDisplayConfig(nextConfig: DisplayConfig) {
  displayConfig = {
    columns:
      Array.isArray(nextConfig.columns) && nextConfig.columns.length > 0
        ? nextConfig.columns.slice()
        : DEFAULT_COLUMNS.slice(),
    expandMultiValue: !!nextConfig.expandMultiValue,
  };

  ensureSortField();
  renderHeader();
  applySortAndRender();
}

function sanitizeColumns(columns: any): string[] {
  if (!Array.isArray(columns)) return displayConfig.columns.slice();

  const requested = columns
    .map((column: any) => normalizeField(column))
    .filter(Boolean);

  const seen = new Set();
  const result: string[] = [];
  columnMap.forEach((def) => {
    if (requested.includes(def.id) && !seen.has(def.id)) {
      result.push(def.id);
      seen.add(def.id);
    }
  });

  return result;
}

export function getDisplayConfig() {
  return {
    columns: displayConfig.columns.slice(),
    expandMultiValue: displayConfig.expandMultiValue,
  };
}

export function getAvailableColumns() {
  return Array.from(columnMap.values()).map((def) => ({
    id: def.id,
    label: def.label,
    scope: def.scope,
    fieldName: def.fieldName,
    exampleChild: def.exampleChild,
    defaultSelected: DEFAULT_COLUMNS.includes(def.id),
  }));
}

function renderHeader() {
  if (!headerRowEl) return;

  const table = headerRowEl.closest("table");
  if (table) {
    const columns = displayConfig.columns;
    table.toggleAttribute("data-default-columns",
      columns.length === DEFAULT_COLUMNS.length && DEFAULT_COLUMNS.every(id => columns.includes(id)));
    table.style.minWidth = columns.length > DEFAULT_COLUMNS.length ? `${columns.length * 9}rem` : "";
  }
  headerRowEl.innerHTML = "";
  headerCells = [];

  displayConfig.columns.forEach((columnId) => {
    const def = columnMap.get(columnId);
    if (!def) return;

    const th = document.createElement("th");
    th.textContent = def.label;
    th.dataset.field = def.id;
    th.classList.add("sortable");
    if (def.className) th.classList.add(def.className);
    th.addEventListener("click", () => handleHeaderClick(def.id));

    headerRowEl!.appendChild(th);
    headerCells.push(th);
  });

  updateHeaderIndicators();
}

function ensureSortField() {
  if (!displayConfig.columns.includes(sortState.field)) {
    sortState.field =
      displayConfig.columns.length > 0 ? displayConfig.columns[0] : "";
    sortState.direction = "asc";
  }
}

function applySortOrder(sortOrderDefinition?: string) {
  const definition =
    typeof sortOrderDefinition === "string" ? sortOrderDefinition : "";
  const tokens = definition
    .split(/[\s,]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);

  lexicalOrderDefinition = [];
  lexicalOrderMap = new Map();
  lexicalOrderMatchers = [];

  tokens.forEach((token) => {
    if (!lexicalOrderMap.has(token)) {
      lexicalOrderMap.set(token, lexicalOrderMap.size);
      lexicalOrderDefinition.push(token);
    }
  });

  lexicalOrderMatchers = lexicalOrderDefinition
    .slice()
    .sort((a, b) => b.length - a.length);
}

function applySortAndRender() {
  if (!tbodyEl) return;

  ensureSortField();

  tbodyEl.innerHTML = "";
  tbodyEl.dataset.viewMode = displayConfig.expandMultiValue
    ? "expanded"
    : "collapsed";

  const sortedEntries = storedEntries
    .slice()
    .sort(createComparator(sortState.field));
  if (sortState.direction === "desc") {
    sortedEntries.reverse();
  }

  sortedEntries.forEach((entry) => {
    try {
      const row = document.createElement("tr");
      const entryId = (entry && entry.$ && entry.$.id) || "";
      row.dataset.entryId = entryId;

      displayConfig.columns.forEach((columnId) => {
        const def = columnMap.get(columnId);
        if (!def) return;
        const cell = document.createElement("td");
        if (def.className) cell.classList.add(def.className);
        const values = cleanValues(getColumnValues(entry, def.id));
        if (displayConfig.expandMultiValue) {
          for (const value of values) {
            const line = document.createElement("div");
            line.textContent = value;
            cell.appendChild(line);
          }
        } else {
          cell.textContent = values.join(" | ");
        }
        row.appendChild(cell);
      });

      if (selectedEntryId && entryId === selectedEntryId) {
        row.classList.add("selected");
      }

      if (onSelect) {
        row.addEventListener("click", () => onSelect!(entry));
      }

      tbodyEl!.appendChild(row);
    } catch (e) {
      console.error("Error rendering row:", e);
    }
  });

  updateHeaderIndicators();
}

function handleHeaderClick(field: string) {
  if (!field) return;
  const normalizedField = normalizeField(field);
  if (!displayConfig.columns.includes(normalizedField)) return;

  if (sortState.field === normalizedField) {
    sortState.direction = sortState.direction === "asc" ? "desc" : "asc";
  } else {
    sortState.field = normalizedField;
    sortState.direction = "asc";
  }
  applySortAndRender();
}

function createComparator(field: string) {
  const normalizedField = normalizeField(field);
  return (a: LexiconEntry, b: LexiconEntry) => {
    const valueA = getColumnValue(a, normalizedField);
    const valueB = getColumnValue(b, normalizedField);

    const comparison = compareValues(valueA, valueB, normalizedField);
    if (comparison !== 0) return comparison;

    const fallback = compareValues(
      getColumnValue(a, "lexical-unit"),
      getColumnValue(b, "lexical-unit"),
      "lexical-unit"
    );
    if (fallback !== 0) return fallback;

    const idA = (a && a.$ && a.$.id) || "";
    const idB = (b && b.$ && b.$.id) || "";
    return idA.localeCompare(idB);
  };
}

function compareValues(valueA: any, valueB: any, field: string) {
  const a = (valueA || "").toString();
  const b = (valueB || "").toString();

  if (field === "lexical-unit" && lexicalOrderDefinition.length > 0) {
    const customOrderComparison = compareWithCustomOrder(a, b);
    if (customOrderComparison !== 0) return customOrderComparison;
  }

  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

function compareWithCustomOrder(a: string, b: string) {
  const keyA = buildCustomOrderKey(a);
  const keyB = buildCustomOrderKey(b);

  const length = Math.max(keyA.length, keyB.length);
  for (let i = 0; i < length; i++) {
    const valA = keyA[i];
    const valB = keyB[i];
    if (valA === undefined) return valB === undefined ? 0 : -1;
    if (valB === undefined) return 1;
    if (valA !== valB) return valA - valB;
  }
  return 0;
}

function buildCustomOrderKey(value: string) {
  const lowerValue = (value || "").toLowerCase();
  const key: number[] = [];

  for (let i = 0; i < lowerValue.length;) {
    let matched = false;
    for (let j = 0; j < lexicalOrderMatchers.length; j++) {
      const token = lexicalOrderMatchers[j];
      if (token && lowerValue.startsWith(token, i)) {
        key.push(lexicalOrderMap.get(token)!);
        i += token.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      key.push(lexicalOrderDefinition.length + lowerValue.charCodeAt(i));
      i += 1;
    }
  }

  return key;
}

function getColumnValue(entry: LexiconEntry, field: string) {
  const values = getColumnValues(entry, field);
  return cleanValues(values).join(" | ");
}

function getColumnValues(entry: LexiconEntry, field: string) {
  const normalizedField = normalizeField(field);
  const def = columnMap.get(normalizedField);
  if (!def || typeof def.getValues !== "function") return [];
  try {
    const values = def.getValues(entry);
    return Array.isArray(values) ? values : toArray(values);
  } catch (e) {
    console.error("Failed to resolve values for field", normalizedField, e);
    return [];
  }
}

function cleanValues(values: any[]): string[] {
  return values.map(value => getElanText(value).trim()).filter(Boolean);
}

function toArray(value: any) {
  if (Array.isArray(value)) return value.slice();
  if (value === undefined || value === null) return [];
  return [value];
}

function normalizeField(field: any) {
  if (!field) return "";
  return String(field);
}

function updateHeaderIndicators() {
  if (!Array.isArray(headerCells)) return;
  headerCells.forEach((th) => {
    if (!th || !th.dataset) return;
    const field = normalizeField(th.dataset.field);
    if (field === sortState.field) {
      th.dataset.sortDirection = sortState.direction;
    } else {
      delete th.dataset.sortDirection;
    }
  });
}
