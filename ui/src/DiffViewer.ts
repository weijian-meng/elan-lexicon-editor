// Diff viewer component

import { confirmChange } from "./confirmDelete";
import { getFirstElanText } from "./elanText";
import { discoverDiffFields } from "./diffFields";
import { invoke } from "@tauri-apps/api/core";
import { LexiconEntry, LexiconSense } from "./LexiconTable";

type Lexicon = {
  header?: any;
  entry?: LexiconEntry[];
};

type SourceType = "empty" | "disk" | "head" | "working";
type Source = { type: "object"; data: { lexicon: Lexicon } }
  | { type: "disk"; path: string }
  | { type: "git"; path: string; rev: string };
type Comparison = {
  lexicon: Lexicon;
  path: string | null;
  revision: number;
  leftType: SourceType;
  rightType: SourceType;
  leftLabel: string;
  rightLabel: string;
  options: ReturnType<typeof buildDiffOptions>;
  baseline?: Lexicon;
  applying: boolean;
};

export interface DiffViewerOptions {
  getLexicon: () => Lexicon | null;
  getCurrentFile: () => string | null;
  getRevision: () => number;
  onChange: (previous: LexiconEntry | undefined, current: LexiconEntry | undefined) => void;
}

let getLexicon: DiffViewerOptions["getLexicon"];
let getCurrentFile: DiffViewerOptions["getCurrentFile"];
let getRevision: DiffViewerOptions["getRevision"];
let onChange: DiffViewerOptions["onChange"];
let comparison: Comparison | null = null;
let generation = 0;
let includeEntryFields: Set<string> | null = null;
let includeSenseFields: Set<string> | null = null;
let availableEntryFields: Set<string> | null = null;
let availableSenseFields: Set<string> | null = null;
let pendingFieldAvailability: { entry: Set<string>; sense: Set<string> } | null = null;
let draftFields: { entry: Set<string>; sense: Set<string> } | null = null;

function $(id: string): HTMLElement | null {
  return document.getElementById(id);
}

export function init(options: DiffViewerOptions) {
  ({ getLexicon, getCurrentFile, getRevision, onChange } = options);
  const dlg = $("diffDialog");
  const closeBtn = $("diffCloseBtn");
  const runBtn = $("diffRunBtn");
  const selectFieldsBtn = $("diffSelectFieldsBtn");

  // Fields dialog
  const fieldsDlg = $("diffFieldsDialog");
  // const entryList = $("diffEntryFieldsList");
  // const senseList = $("diffSenseFieldsList");
  const fieldsSaveBtn = $("diffFieldsSaveBtn");
  const fieldsCancelBtn = $("diffFieldsCancelBtn");
  const fieldsSelectAllBtn = $("diffFieldsSelectAll");
  const fieldsClearBtn = $("diffFieldsClear");
  const fieldsRestoreBtn = $("diffFieldsRestoreBtn");
  const tabs = document.querySelectorAll("#diffFieldsDialog .config-tab");
  // const sections = document.querySelectorAll("#diffFieldsDialog .config-section");

  if (closeBtn) closeBtn.addEventListener("click", () => hide());
  if (dlg)
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) hide();
    });
  if (selectFieldsBtn)
    selectFieldsBtn.addEventListener("click", () => openFieldsDialog());
  if (fieldsDlg)
    fieldsDlg.addEventListener("click", (e) => {
      if (e.target === fieldsDlg) closeFieldsDialog();
    });
  fieldsCancelBtn?.addEventListener("click", closeFieldsDialog);
  if (tabs)
    tabs.forEach((tab) =>
      tab.addEventListener("click", () => switchFieldsTab(tab as HTMLElement))
    );
  if (fieldsSelectAllBtn)
    fieldsSelectAllBtn.addEventListener("click", () =>
      setAllFieldsChecked(true)
    );
  if (fieldsClearBtn)
    fieldsClearBtn.addEventListener("click", () => setAllFieldsChecked(false));
  if (fieldsRestoreBtn)
    fieldsRestoreBtn.addEventListener("click", () => restoreFieldsDefaults());
  if (fieldsSaveBtn)
    fieldsSaveBtn.addEventListener("click", () => saveFieldsSelection());
  runBtn?.addEventListener("click", () => void runComparison());
  for (const id of ["diffLeftSource", "diffRightSource"]) {
    $(id)?.addEventListener("change", invalidateComparison);
  }
}

function readSourceSelection(id: string) {
  const select = $(id) as HTMLSelectElement;
  return { type: select.value as SourceType, label: select.selectedOptions[0].text };
}

function objectSource(lexicon: Lexicon): Source {
  return { type: "object", data: { lexicon } };
}

function makeSource(type: SourceType, lexicon: Lexicon, path: string | null): Source {
  if (type === "empty") return objectSource({ entry: [] });
  if (type === "working") return objectSource(lexicon);
  if (!path) throw new Error("Save or open a lexicon file before comparing with Last Saved or Last Commit.");
  if (type === "disk") return { type: "disk", path };
  return { type: "git", path, rev: "HEAD" };
}

function invalidateComparison() {
  comparison = null;
  generation++;
  clearResults();
}

function isCurrent(session: Comparison) {
  return comparison === session && getLexicon() === session.lexicon
    && getCurrentFile() === session.path && getRevision() === session.revision;
}

function canRestore(session: Comparison) {
  return session.rightType === "working" && session.leftType !== "working";
}

async function runComparison() {
  invalidateComparison();
  const lexicon = getLexicon();
  if (!lexicon) {
    renderError("No lexicon loaded.");
    return;
  }
  const left = readSourceSelection("diffLeftSource");
  const right = readSourceSelection("diffRightSource");
  const session: Comparison = {
    lexicon,
    path: getCurrentFile(),
    revision: getRevision(),
    leftType: left.type,
    rightType: right.type,
    leftLabel: left.label,
    rightLabel: right.label,
    options: buildDiffOptions(),
    applying: false,
  };
  comparison = session;
  try {
    let before = makeSource(left.type, lexicon, session.path);
    const after = makeSource(right.type, lexicon, session.path);
    if (canRestore(session)) {
      // Keep the exact, unnormalized baseline displayed by the comparison.
      const source = before.type === "object" ? before.data
        : await invoke<{ lexicon: Lexicon }>("get_lexicon_from_source", { source: before });
      if (comparison !== session) return;
      if (!isCurrent(session)) throw new Error("The working lexicon changed. Run the comparison again.");
      session.baseline = source.lexicon;
      before = objectSource(source.lexicon);
    }
    await compare(session, before, after);
  } catch (error) {
    if (comparison === session) renderError(errorMessage(error));
  }
}

async function compare(session: Comparison, left: Source, right: Source) {
  const diff = await invoke("diff", { left, right, options: session.options });
  if (comparison !== session) return;
  if (!isCurrent(session)) throw new Error("The working lexicon changed. Run the comparison again.");
  renderResults(diff, session);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function buildDiffOptions() {
  const entry = includeEntryFields
    ? Array.from(includeEntryFields)
    : undefined;
  const sense = includeSenseFields
    ? Array.from(includeSenseFields)
    : undefined;
  const ignoreTimestamps = !entry?.some(field => field === "dateCreated" || field === "dateModified");
  return {
    ignore_timestamps: ignoreTimestamps,
    include_entry_fields: entry,
    include_sense_fields: sense,
  };
}

function switchFieldsTab(tab: HTMLElement) {
  const t = tab && tab.dataset && tab.dataset.tab;
  if (!t) return;
  (document.querySelectorAll("#diffFieldsDialog .config-tab") || []).forEach(
    (x) => x.classList.remove("active")
  );
  tab.classList.add("active");
  (document.querySelectorAll("#diffFieldsDialog .config-section") || []).forEach(
    (s) => s.classList.remove("active")
  );
  const section = document.getElementById(
    t === "entryFields" ? "entryFieldsSection" : "senseFieldsSection"
  );
  if (section) section.classList.add("active");
}

async function openFieldsDialog() {
  const lexicon = getLexicon();
  if (!lexicon) {
    renderError("No lexicon loaded.");
    return;
  }
  const trigger = $("diffSelectFieldsBtn") as HTMLButtonElement | null;
  const path = getCurrentFile();
  const request = generation;
  if (trigger) trigger.disabled = true;
  let sources: unknown[];
  try {
    const selections = ["diffLeftSource", "diffRightSource"].map(id =>
      makeSource(readSourceSelection(id).type, lexicon, path));
    sources = await Promise.all(selections.map(source =>
      source.type === "object" ? source.data : invoke("get_lexicon_from_source", { source })
    ));
  } catch (error) {
    if (request === generation) renderError(`Could not discover comparison fields: ${errorMessage(error)}`);
    return;
  } finally {
    if (trigger) trigger.disabled = false;
  }
  if (request !== generation || getLexicon() !== lexicon || getCurrentFile() !== path) return;
  const fields = discoverDiffFields(sources);
  function draft(available: Set<string>, previous: Set<string> | null, selected: Set<string> | null) {
    const result = new Set(selected);
    for (const name of available) {
      if (!previous?.has(name) && name !== "dateCreated" && name !== "dateModified") result.add(name);
    }
    return result;
  }
  draftFields = {
    entry: draft(fields.entry, availableEntryFields, includeEntryFields),
    sense: draft(fields.sense, availableSenseFields, includeSenseFields),
  };
  renderFieldsDialog(fields.entry, fields.sense);
}

function renderFieldsDialog(entryFields: Set<string>, senseFields: Set<string>) {
  if (!draftFields) return;
  const fieldsDialog = $("diffFieldsDialog");
  if (fieldsDialog) {
    pendingFieldAvailability = { entry: entryFields, sense: senseFields };
    fieldsDialog.classList.remove("hidden");
  }

  // Render checkboxes
  function renderList(
    container: HTMLElement | null,
    fields: Set<string>,
    selectedSet: Set<string> | null
  ) {
    if (!container || !selectedSet) return;
    container.innerHTML = "";
    const ul = document.createElement("ul");
    ul.style.listStyle = "none";
    ul.style.paddingLeft = "0";
    Array.from(fields)
      .sort()
      .forEach((name) => {
        const li = document.createElement("li");
        const label = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = selectedSet.has(name);
        cb.dataset.fieldName = name;
        cb.addEventListener("change", (e) => {
          if ((e.target as HTMLInputElement).checked) selectedSet.add(name);
          else selectedSet.delete(name);
        });
        label.appendChild(cb);
        const span = document.createElement("span");
        span.textContent = " " + name.replace(/^field \[name=(.*)\]$/, "$1 (custom field)");
        label.appendChild(span);
        li.appendChild(label);
        ul.appendChild(li);
      });
    container.appendChild(ul);
  }
  const entryListEl = $("diffEntryFieldsList");
  const senseListEl = $("diffSenseFieldsList");
  renderList(entryListEl, entryFields, draftFields.entry);
  renderList(senseListEl, senseFields, draftFields.sense);
}

function setAllFieldsChecked(value: boolean) {
  const activeSection = document.querySelector(
    "#diffFieldsDialog .config-section.active"
  );
  if (!activeSection) return;
  const listId =
    activeSection.id === "entryFieldsSection"
      ? "diffEntryFieldsList"
      : "diffSenseFieldsList";
  const setRef =
    activeSection.id === "entryFieldsSection"
      ? draftFields?.entry
      : draftFields?.sense;
  const container = document.getElementById(listId);
  if (!container || !setRef) return;
  container.querySelectorAll('input[type="checkbox"]').forEach((cb: any) => {
    cb.checked = !!value;
    const name = cb.dataset.fieldName;
    if (!name) return;
    if (value) setRef.add(name);
    else setRef.delete(name);
  });
}

function closeFieldsDialog() {
  draftFields = null;
  pendingFieldAvailability = null;
  $("diffFieldsDialog")?.classList.add("hidden");
}

function saveFieldsSelection() {
  if (!draftFields || !pendingFieldAvailability) return;
  includeEntryFields = draftFields.entry;
  includeSenseFields = draftFields.sense;
  availableEntryFields = pendingFieldAvailability.entry;
  availableSenseFields = pendingFieldAvailability.sense;
  closeFieldsDialog();
  invalidateComparison();
}

function restoreFieldsDefaults() {
  if (!pendingFieldAvailability) return;
  const { entry, sense } = pendingFieldAvailability;
  draftFields = {
    entry: new Set([...entry].filter(field => field !== "dateCreated" && field !== "dateModified")),
    sense: new Set(sense),
  };
  renderFieldsDialog(entry, sense);
}

export function showUnsavedChanges() {
  show();
  ($("diffLeftSource") as HTMLSelectElement).value = getCurrentFile() ? "disk" : "empty";
  ($("diffRightSource") as HTMLSelectElement).value = "working";
  void runComparison();
}

export function show() {
  const left = $("diffLeftSource") as HTMLSelectElement;
  const right = $("diffRightSource") as HTMLSelectElement;
  const hasFile = !!getCurrentFile();
  for (const select of [left, right]) {
    for (const option of Array.from(select.options)) {
      if (option.value === "empty") option.hidden = option.disabled = hasFile;
      if (option.value === "disk" || option.value === "head") option.disabled = !hasFile;
    }
  }
  if (!hasFile) {
    left.value = "empty";
    right.value = "working";
  } else if (left.value === "empty") {
    left.value = "disk";
  }
  const dlg = $("diffDialog");
  if (dlg) dlg.classList.remove("hidden");
}

export function hide() {
  closeFieldsDialog();
  invalidateComparison();
  const dlg = $("diffDialog");
  if (dlg) dlg.classList.add("hidden");
}

function clearResults() {
  const out = $("diffResults");
  if (out) out.innerHTML = "";
}

function renderError(msg: string) {
  const out = $("diffResults");
  if (!out) return;
  const div = document.createElement("div");
  div.className = "diff-error";
  div.textContent = `Error: ${msg}`;
  out.appendChild(div);
}

function renderResults(diff: any, session: Comparison) {
  const out = $("diffResults");
  if (!out) return;
  out.replaceChildren();
  if (!diff?.summary) { out.textContent = "Unable to compute comparison."; return; }
  const allowed = canRestore(session);
  const add = (parent: HTMLElement, tag: string, text: string, cls = "") => {
    const el = document.createElement(tag); el.textContent = text; el.className = cls;
    parent.appendChild(el); return el;
  };
  const text = (v: any): string => {
    if (v === null || v === undefined) return "Not present";
    if (v === "") return "Empty";
    if (Array.isArray(v)) return v.map(text).join("; ");
    if (typeof v === "object") return Object.entries(v).map(([k, val]) =>
      k === "_" ? text(val) : `${k === "$" ? "Attributes" : k}: ${text(val)}`).join(" · ");
    return String(v);
  };
  const name = (v: string) => v.replace(/^field \[name=([^\]]+)\]/, "$1")
    .replace(/@/g, "").replace(/-/g, " ");
  const table = (parent: HTMLElement, changes: any[]) => {
    const t = add(parent, "table", "", "diff-table");
    const head = add(t, "thead", ""); const hr = add(head, "tr", "");
    ["Field", `Before · ${session.leftLabel}`, `After · ${session.rightLabel}`]
      .forEach(label => add(hr, "th", label));
    const body = add(t, "tbody", "");
    changes.forEach(c => {
      const row = add(body, "tr", ""); add(row, "th", name(c.name));
      add(row, "td", text(c.before), "diff-val-old");
      add(row, "td", text(c.after), "diff-val-new");
    });
  };
  const summary = add(out, "div", "", "diff-summary");
  ["added", "removed", "modified"].forEach(kind =>
    add(summary, "span", `${diff.summary[`entries_${kind}`]} ${kind}`, `diff-stat ${kind}`));
  add(out, "p", `Changes from ${session.leftLabel} → ${session.rightLabel}.`);
  if (allowed && (session.options.include_entry_fields || session.options.include_sense_fields)) {
    add(out, "p", "Restore applies to the whole entry or sense, including fields hidden by the filter.", "diff-warning");
  }
  if (!allowed) add(out, "p", "To restore changes, compare Last Saved or Last Commit with Working on the right.", "diff-warning");
  if (!Object.values(diff.summary).some(Boolean)) add(out, "p", "No changes in the selected fields.", "diff-empty-state");
  const button = (parent: HTMLElement, label: string, action: () => void) => {
    if (!allowed) return;
    const btn = add(parent, "button", label, "button small") as HTMLButtonElement;
    btn.type = "button"; btn.onclick = action;
  };
  const details = (parent: HTMLElement, entry: any) => {
    if (!entry) return;
    const list = (v: any): any[] => Array.isArray(v) ? v : [v];
    const valueText = (v: any): string => {
      if (v === null || v === undefined || v === "") return "Empty";
      if (Array.isArray(v)) return v.map(valueText).join("; ");
      if (typeof v !== "object") return String(v);
      const parts: string[] = [];
      if (v._ !== undefined) parts.push(valueText(v._));
      Object.entries(v).filter(([k]) => k !== "$" && k !== "_").forEach(([k, val]) =>
        parts.push(`${name(k)}: ${valueText(val)}`));
      return parts.join(" · ") || "Empty";
    };
    const row = (container: HTMLElement, label: string, value: string) => {
      const r = add(container, "div", "", "diff-detail-row");
      add(r, "span", label, "diff-detail-label");
      add(r, "span", value, "diff-detail-value");
    };
    const fields = (container: HTMLElement, node: any) => {
      Object.entries(node).filter(([k]) => !["$", "sense", "lexical-unit"].includes(k))
        .forEach(([k, v]) => list(v).forEach(item => {
          const attrs = item && typeof item === "object" ? item.$ || {} : {};
          const label = k === "field" ? attrs.name || "Custom field" : name(k);
          const language = attrs.lang ? ` (${attrs.lang})` : "";
          row(container, label + language, valueText(item));
          Object.entries(attrs).filter(([key]) => !["name", "lang", "id"].includes(key))
            .forEach(([key, val]) => row(container, `${label} · ${name(key)}`, valueText(val)));
        }));
    };
    fields(parent, entry);
    list(entry.sense || []).forEach((sense, index) => {
      const block = add(parent, "div", "", "diff-sense-block");
      add(block, "div", `Sense ${sense.$?.order || index + 1}`, "diff-sense-header");
      fields(block, sense);
      if (sense.$?.id) {
        const metadata = document.createElement("details");
        add(metadata, "summary", "Sense ID");
        add(metadata, "small", sense.$.id, "diff-entry-id");
        block.appendChild(metadata);
      }
    });
  };
  const entries = diff.entries;
  ["added", "removed", "modified"].forEach(kind => {
    if (!entries[kind]?.length) return;
    add(out, "h4", `${kind[0].toUpperCase() + kind.slice(1)} entries`);
    entries[kind].forEach((item: any, index: number) => {
      const entry = kind === "modified" ? null : entries[`${kind}_details`]?.[index];
      const id = kind === "modified" ? item.id : item;
      const label = kind === "modified" ? item.lexical_unit : text(entry?.["lexical-unit"] ?? "Unnamed entry");
      const card = add(out, "div", "", "diff-card");
      const header = add(card, "div", "", "diff-card-header");
      const title = add(header, "div", label || "Unnamed entry", "diff-card-title");
      add(title, "small", id, "diff-entry-id");
      button(header, kind === "added" ? "Remove from working" : "Restore entry", () =>
        void applyChange(session, id, undefined, kind === "added"));
      const body = add(card, "div", "", "diff-card-body");
      if (entry) details(body, entry);
      if (kind !== "modified") return;
      if (item.fields?.length) table(body, item.fields);
      const senses = item.senses;
      ["added", "removed", "modified"].forEach(sk => senses?.[sk]?.forEach((sense: any, i: number) => {
        const sid = sk === "modified" ? sense.id : sense;
        const block = add(body, "div", "", "diff-sense-block");
        const sh = add(block, "div", "", "diff-sense-header");
        add(sh, "span", `Sense · ${sk}`);
        add(block, "small", sid, "diff-entry-id");
        button(sh, sk === "added" ? "Remove sense" : "Restore sense", () =>
          void applyChange(session, id, sid, sk === "added"));
        if (sk === "modified") table(block, sense.changes);
        else details(block, senses[`${sk}_details`]?.[i]);
      }));
    });
  });
}

function entryKey(entry: LexiconEntry) {
  return entry.$?.id || getFirstElanText(entry["lexical-unit"]);
}

function senseKey(sense: LexiconSense) {
  return sense.$?.id || sense.$?.order || "";
}

function findUnique<T>(rows: T[], keyOf: (row: T) => string, id: string) {
  const index = rows.findIndex(row => keyOf(row) === id);
  if (!id || (index >= 0 && rows.findIndex((row, i) => i > index && keyOf(row) === id) >= 0)) {
    throw new Error("This change cannot be applied because the record has a missing or ambiguous identity.");
  }
  return index;
}

function applyRow<T>(
  before: T[], working: T[], keyOf: (row: T) => string, id: string, remove: boolean
): { previous: T | undefined; current: T | undefined } {
  const target = findUnique(working, keyOf, id);
  const source = findUnique(before, keyOf, id);
  const previous = working[target];
  if (remove) {
    if (target < 0 || source >= 0) throw new Error("The added record no longer matches the comparison.");
    working.splice(target, 1);
    return { previous, current: undefined };
  }
  if (source < 0) throw new Error("The baseline record was not found.");
  const current = structuredClone(before[source]);
  if (target >= 0) {
    working[target] = current;
  } else {
    // Restore before the next surviving baseline sibling, or after the last one.
    const following = new Set(before.slice(source + 1).map(keyOf));
    const next = working.findIndex(row => following.has(keyOf(row)));
    working.splice(next < 0 ? working.length : next, 0, current);
  }
  return { previous, current };
}

async function applyChange(session: Comparison, entryId: string, senseId: string | undefined, remove: boolean) {
  const baseline = session.baseline;
  if (!baseline || session.applying || comparison !== session) return;
  session.applying = true;
  let applied = false;
  try {
    if (!isCurrent(session)) throw new Error("The working lexicon changed. Run the comparison again.");
    const subject = senseId === undefined ? "entry" : "sense";
    if (!remove && session.leftType === "head" && !await confirmChange(
      `Restore ${subject} from Last Commit?`,
      `The whole ${subject} will be restored from the commit used for this comparison.`,
      "Restore",
    )) return;
    if (comparison !== session) return;
    if (!isCurrent(session)) throw new Error("The working lexicon changed. Run the comparison again.");

    const before = baseline.entry || [];
    const working = session.lexicon.entry || [];
    if (senseId === undefined) {
      const { previous, current } = applyRow(before, working, entryKey, entryId, remove);
      session.lexicon.entry = working;
      applied = true;
      onChange(previous, current);
    } else {
      const source = before[findUnique(before, entryKey, entryId)];
      const target = working[findUnique(working, entryKey, entryId)];
      if (!source || !target) throw new Error("The sense's parent entry was not found.");
      const senses = target.sense || [];
      applyRow(source.sense || [], senses, senseKey, senseId, remove);
      target.sense = senses;
      applied = true;
      onChange(target, target);
    }
    session.revision = getRevision();
    clearResults();
    await compare(session, objectSource(baseline), objectSource(session.lexicon));
  } catch (error) {
    if (comparison === session) {
      invalidateComparison();
      renderError(applied
        ? `The change was applied, but the comparison could not be refreshed. ${errorMessage(error)}`
        : errorMessage(error));
    }
  } finally {
    session.applying = false;
  }
}
