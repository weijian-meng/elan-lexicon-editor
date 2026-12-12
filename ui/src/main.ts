// Main application controller

import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import * as LexiconTable from "./LexiconTable";
import * as EntryEditor from "./EntryEditor";
import * as ConfigDialog from "./ConfigDialog";
import * as DisplayOptions from "./DisplayOptions";
import * as DiffViewer from "./DiffViewer";
import * as SearchBar from "./SearchBar";
import { LexiconEntry } from "./LexiconTable";
import { getFirstElanText } from "./elanText";
import { Recovery } from "./Recovery";
import { confirmDelete } from "./confirmDelete";
import { disableAutomaticTextChanges } from "./textInput";

// Styles
import "./assets/design-tokens.css";
import "./assets/styles.css";
import "./assets/entry-views.css";
import "./assets/diff-styles.css";

// State
let currentLexicon: any = null;
let pendingTablePreferences = false;
let currentFilePath: string | null = null;
let diskVersion: string | null = null;
let recovery: Recovery | null = null;
let switching = false;
let isModified = false;
// The revision guards asynchronous work. Only differences from the saved document
// should mark the file modified, even when multiple actions cancel each other out.
type DocumentSnapshot = { header: string | undefined; entries: string[] };
let savedDocument: DocumentSnapshot | null = null;
const entryPositions = new Map<LexiconEntry, number>();
const differingEntries = new Set<LexiconEntry>();
type Deletion = { entry: LexiconEntry; index: number; revision: number };
let deletions: Deletion[] = [];
let editRevision = 0;
let selectedEntry: LexiconEntry | null = null;
// Active entry-list filter from the search bar (null = show all entries)
let entryFilter: SearchBar.EntryMatcher | null = null;
// Idempotent init flag (modal DOM is static; listeners attach once)
let initialized = false;

// UI refs for enabling/disabling actions
const actionRefs: {
    newLexiconBtn?: HTMLButtonElement | null;
    openBtn?: HTMLButtonElement | null;
    closeBtn?: HTMLButtonElement | null;
    saveBtn?: HTMLButtonElement | null;
    diffBtn?: HTMLButtonElement | null;
    configBtn?: HTMLButtonElement | null;
    displayOptionsBtn?: HTMLButtonElement | null;
    addEntryBtn?: HTMLButtonElement | null;
    removeEntryBtn?: HTMLButtonElement | null;
    undoDeleteBtn?: HTMLButtonElement | null;
    emptySelectionText?: HTMLElement | null;
    statusFilePath?: HTMLElement | null;
    statusRecordCount?: HTMLElement | null;
    statusModified?: HTMLElement | null;
} = {};

function firstText(value: any): string {
    return getFirstElanText(value).trim();
}

function getLexiconHeader(): any | null {
    if (!currentLexicon || !currentLexicon.header) return null;
    return Array.isArray(currentLexicon.header)
        ? currentLexicon.header[0] || null
        : currentLexicon.header;
}

function getLexiconDisplayTitle(): string {
    const header = getLexiconHeader();
    const title = header ? firstText(header.name) : "";
    if (title) return title;
    if (currentLexicon) return "Untitled lexicon";
    return "No lexicon open";
}

function getSortOrder(): string {
    const header = getLexiconHeader();
    return header ? firstText(header["sort-order"]) : "";
}

function updateFileLabelAndTitle() {
    const baseTitle = "ELAN Lexicon Editor";
    const titleEl = document.getElementById("lexiconTitle");
    const subtitleEl = document.getElementById("lexiconSubtitle");

    let titleSuffix = "";
    let subtitle = "Create or open a lexicon";

    if (currentLexicon) {
        titleSuffix = getLexiconDisplayTitle();
        const header = getLexiconHeader();
        const language = header ? firstText(header.language) : "";
        subtitle = language ? `Language: ${language}` : "Lexicon document";
    }

    if (titleEl) {
        titleEl.textContent = getLexiconDisplayTitle();
    }

    if (subtitleEl) {
        subtitleEl.textContent = subtitle;
    }

    const modifiedMarker = isModified ? " *" : "";
    const windowTitle = titleSuffix
        ? `${baseTitle} — ${titleSuffix}${modifiedMarker}`
        : `${baseTitle}${modifiedMarker}`;

    try {
        getCurrentWebviewWindow()
            .setTitle(windowTitle)
            .catch(() => {
                document.title = windowTitle;
            });
    } catch {
        document.title = windowTitle;
    }
}

function initPanelResizer() {
    const resizer = document.getElementById("panelResizer") as HTMLElement | null;
    const container = resizer ? resizer.parentElement as HTMLElement | null : null;
    const leftPanel = resizer?.previousElementSibling as HTMLElement | null;
    const rightPanel = resizer?.nextElementSibling as HTMLElement | null;

    if (!resizer || !container || !leftPanel || !rightPanel) return;

    const minPercent = Number(resizer.getAttribute("aria-valuemin")) || 25;
    const maxPercent = Number(resizer.getAttribute("aria-valuemax")) || 80;
    let currentPercent = Number(resizer.getAttribute("aria-valuenow")) || 67;

    const clamp = (value: number, min: number, max: number) =>
        Math.min(max, Math.max(min, value));

    const applySplit = (percent: number) => {
        const next = clamp(percent, minPercent, maxPercent);
        currentPercent = next;
        leftPanel.style.width = `${next}%`;
        rightPanel.style.width = `${100 - next}%`;
        resizer.setAttribute("aria-valuenow", String(Math.round(next)));
    };

    const percentFromClientX = (clientX: number) => {
        const rect = container.getBoundingClientRect();
        const available = Math.max(1, rect.width - resizer.offsetWidth);
        return ((clientX - rect.left) / available) * 100;
    };

    resizer.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        resizer.classList.add("dragging");
        resizer.setPointerCapture(event.pointerId);
    });

    resizer.addEventListener("pointermove", (event) => {
        if (!resizer.classList.contains("dragging")) return;
        applySplit(percentFromClientX(event.clientX));
    });

    const stopDragging = (event: PointerEvent) => {
        if (!resizer.classList.contains("dragging")) return;
        resizer.classList.remove("dragging");
        if (resizer.hasPointerCapture(event.pointerId)) {
            resizer.releasePointerCapture(event.pointerId);
        }
    };

    resizer.addEventListener("pointerup", stopDragging);
    resizer.addEventListener("pointercancel", stopDragging);

    resizer.addEventListener("keydown", (event) => {
        const step = event.shiftKey ? 5 : 2;
        if (event.key === "ArrowLeft") {
            event.preventDefault();
            applySplit(currentPercent - step);
        } else if (event.key === "ArrowRight") {
            event.preventDefault();
            applySplit(currentPercent + step);
        } else if (event.key === "Home") {
            event.preventDefault();
            applySplit(minPercent);
        } else if (event.key === "End") {
            event.preventDefault();
            applySplit(maxPercent);
        }
    });

    applySplit(currentPercent);
}

function getEntryCount(): number {
    if (!currentLexicon || !Array.isArray(currentLexicon.entry)) return 0;
    return currentLexicon.entry.length;
}

function updateStatusBar() {
    const entryCount = getEntryCount();
    const fileStatus = currentFilePath
        ? currentFilePath
        : currentLexicon
            ? "Untitled lexicon"
            : "No file open";

    if (actionRefs.statusFilePath) {
        actionRefs.statusFilePath.textContent = fileStatus;
    }

    if (actionRefs.statusRecordCount) {
        actionRefs.statusRecordCount.textContent =
            entryCount === 1 ? "1 entry" : `${entryCount} entries`;
    }

    if (actionRefs.statusModified) {
        actionRefs.statusModified.textContent = isModified ? "Modified" : "Saved";
        actionRefs.statusModified.classList.toggle("modified", isModified);
    }
}

function updateActionAvailability() {
    const hasLexicon = !!currentLexicon;
    const hasSelection = !!selectedEntry;

    if (actionRefs.closeBtn) actionRefs.closeBtn.disabled = !hasLexicon;
    if (actionRefs.saveBtn) actionRefs.saveBtn.disabled = !hasLexicon;
    if (actionRefs.diffBtn) actionRefs.diffBtn.disabled = !hasLexicon;

    if (actionRefs.configBtn) actionRefs.configBtn.disabled = !hasLexicon;
    if (actionRefs.displayOptionsBtn)
        actionRefs.displayOptionsBtn.disabled = !hasLexicon;
    if (actionRefs.addEntryBtn) actionRefs.addEntryBtn.disabled = !hasLexicon;
    if (actionRefs.removeEntryBtn)
        actionRefs.removeEntryBtn.disabled = !hasLexicon || !hasSelection;
    if (actionRefs.undoDeleteBtn) {
        const last = deletions[deletions.length - 1];
        actionRefs.undoDeleteBtn.classList.toggle("hidden", !last);
        const name = last && firstText(last.entry["lexical-unit"]);
        actionRefs.undoDeleteBtn.title = name ? `Restore “${name}”` : "Restore the last deleted entry";
    }
    SearchBar.setEnabled(hasLexicon);

    if (actionRefs.emptySelectionText) {
        actionRefs.emptySelectionText.textContent = hasLexicon
            ? "Select an entry to edit or create a new one."
            : "Create or open a lexicon to begin.";
    }

    const appEl = document.getElementById("app");
    if (appEl) appEl.classList.toggle("no-lexicon", !hasLexicon);

    updateFileLabelAndTitle();
    updateStatusBar();
}

// Initialize on DOMContentLoaded to ensure elements exist
document.addEventListener("DOMContentLoaded", () => {
    init();
});

function init() {
    // Prevent double-initialization
    if (initialized) return;
    initialized = true;
    disableAutomaticTextChanges();

    // Init modules
    LexiconTable.init({
        tbody: document.getElementById("lexiconTableBody"),
        headerRow: document.querySelector(".lexicon-table thead tr") as HTMLTableRowElement | null,
        onSelect: handleEntrySelect,
    });

    EntryEditor.init({
        getLexicon: () => currentLexicon,
        onChange: () => notifyChange(selectedEntry),
    });

    ConfigDialog.init({
        getLexicon: () => currentLexicon,
        onChange: handleLexiconChange,
    });

    DisplayOptions.init({
        onApply: () => {
            pendingTablePreferences = true;
            if (currentFilePath) void persistTablePreferences(currentFilePath);
        },
    });

    DiffViewer.init({
        getLexicon: () => currentLexicon,
        getCurrentFile: () => currentFilePath,
        getRevision: () => editRevision,
        onChange: handleReviewChange,
    });

    SearchBar.init({
        getLexicon: () => currentLexicon,
        onFilterChange: handleFilterChange,
    });

    // Global event listeners
    const newLexiconBtn = document.getElementById("newLexiconBtn") as HTMLButtonElement | null;
    const openBtn = document.getElementById("openFileBtn") as HTMLButtonElement | null;
    const closeBtn = document.getElementById("closeFileBtn") as HTMLButtonElement | null;
    const saveBtn = document.getElementById("saveFileBtn") as HTMLButtonElement | null;
    const diffBtn = document.getElementById("diffBtn") as HTMLButtonElement | null;

    const configBtn = document.getElementById("configBtn") as HTMLButtonElement | null;
    const displayOptionsBtn = document.getElementById("displayOptionsBtn") as HTMLButtonElement | null;
    const addEntryBtn = document.getElementById("addEntryBtn") as HTMLButtonElement | null;
    const removeEntryBtn = document.getElementById("removeEntryBtn") as HTMLButtonElement | null;

    actionRefs.newLexiconBtn = newLexiconBtn;
    actionRefs.openBtn = openBtn;
    actionRefs.closeBtn = closeBtn;
    actionRefs.saveBtn = saveBtn;
    actionRefs.diffBtn = diffBtn;
    actionRefs.configBtn = configBtn;
    actionRefs.displayOptionsBtn = displayOptionsBtn;
    actionRefs.addEntryBtn = addEntryBtn;
    actionRefs.removeEntryBtn = removeEntryBtn;
    actionRefs.undoDeleteBtn = document.getElementById("undoDeleteBtn") as HTMLButtonElement | null;
    actionRefs.undoDeleteBtn?.addEventListener("click", undoDelete);
    actionRefs.emptySelectionText = document.getElementById("emptySelectionText");

    actionRefs.statusFilePath = document.getElementById("statusFilePath");
    actionRefs.statusRecordCount = document.getElementById("statusRecordCount");
    actionRefs.statusModified = document.getElementById("statusModified");

    const createNewLexiconBtn = document.getElementById("createNewLexiconBtn");
    const cancelNewLexiconBtn = document.getElementById("cancelNewLexiconBtn");

    if (isTauri()) initWindowClose();
    if (newLexiconBtn) newLexiconBtn.addEventListener("click", handleNewLexicon);
    if (createNewLexiconBtn) createNewLexiconBtn.addEventListener("click", handleCreateNewLexicon);
    if (cancelNewLexiconBtn) cancelNewLexiconBtn.addEventListener("click", handleCancelNewLexicon);

    if (openBtn) openBtn.addEventListener("click", handleOpenFile);
    if (closeBtn) closeBtn.addEventListener("click", () => void requestClose("file"));
    if (saveBtn) saveBtn.addEventListener("click", () => {
        if (!switching && !closing) void handleSaveFile();
    });
    if (diffBtn) diffBtn.addEventListener("click", () => DiffViewer.show());

    if (configBtn) configBtn.addEventListener("click", () => ConfigDialog.show());
    if (displayOptionsBtn)
        displayOptionsBtn.addEventListener("click", () => {
            LexiconTable.discoverColumns(currentLexicon);
            DisplayOptions.show(EntryEditor.getFieldAttachments());
        });
    if (addEntryBtn) addEntryBtn.addEventListener("click", handleNewEntry);
    if (removeEntryBtn) removeEntryBtn.addEventListener("click", handleRemoveEntry);

    initPanelResizer();

    // Initial landing state: only New/Open enabled
    updateActionAvailability();

    if (isTauri()) void startRecovery();
}

function handleEntrySelect(entry: LexiconEntry) {
    selectedEntry = entry;
    EntryEditor.load(entry);

    const rows = document.querySelectorAll("#lexiconTableBody tr");
    rows.forEach((r) => r.classList.remove("selected"));
    const id = entry && entry.$ && entry.$.id;
    if (id) {
        const row = document.querySelector(`tr[data-entry-id="${id}"]`);
        if (row) row.classList.add("selected");
    }

    updateActionAvailability();
}

function handleReviewChange(previous: LexiconEntry | undefined, current: LexiconEntry | undefined) {
    if (previous) EntryEditor.forgetEntry(previous);
    if (!previous && current) {
        // Review Changes may have already restored this deletion.
        const id = current.$?.id;
        const index = deletions.findIndex(({ entry }) => id
            ? entry.$?.id === id
            : !entry.$?.id && firstText(entry["lexical-unit"]) === firstText(current["lexical-unit"]));
        if (index >= 0) EntryEditor.forgetEntry(deletions.splice(index, 1)[0].entry);
    }
    if (previous && selectedEntry === previous) {
        selectedEntry = current || null;
        if (current) EntryEditor.load(current);
        else EntryEditor.clear();
    }
    handleLexiconChange();
    renderEntries();
}

function snapshotDocument(): DocumentSnapshot {
    return {
        header: JSON.stringify(currentLexicon.header),
        entries: currentLexicon.entry.map((entry: LexiconEntry) => JSON.stringify(entry)),
    };
}

function resetDocumentState(saved: DocumentSnapshot | null) {
    deletions = [];
    savedDocument = saved;
    entryPositions.clear();
    differingEntries.clear();
    if (saved) currentLexicon.entry.forEach((entry: LexiconEntry, i: number) => entryPositions.set(entry, i));
}

function checkEntry(entry: LexiconEntry, index: number) {
    if (EntryEditor.hasMetadataDraft(entry) || JSON.stringify(entry) !== savedDocument!.entries[index]) {
        differingEntries.add(entry);
    } else {
        differingEntries.delete(entry);
    }
}

function hasDocumentChanges(edited: LexiconEntry | null = null) {
    if (!savedDocument) return !!currentLexicon;
    const entries: LexiconEntry[] = currentLexicon.entry;
    if (entries.length !== savedDocument.entries.length) return true;

    // Typing only compares the active entry. Rebuild positions after a table
    // operation or review restore, which may replace objects or change order.
    const index = edited && entryPositions.get(edited);
    if (edited && index != null && entries[index] === edited) {
        checkEntry(edited, index);
    } else {
        entryPositions.clear();
        differingEntries.clear();
        entries.forEach((entry, i) => {
            entryPositions.set(entry, i);
            checkEntry(entry, i);
        });
    }
    return differingEntries.size > 0 || JSON.stringify(currentLexicon.header) !== savedDocument.header;
}

function handleLexiconChange() {
    notifyChange(null);
}

function notifyChange(edited: LexiconEntry | null) {
    editRevision++;
    setIsModified(hasDocumentChanges(edited));
    scheduleRenderEntries();
}

// Coalesce table renders while typing.
let renderEntriesTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRenderEntries() {
    if (renderEntriesTimer) clearTimeout(renderEntriesTimer);
    renderEntriesTimer = setTimeout(() => {
        renderEntriesTimer = null;
        renderEntries();
    }, 200);
}

// Re-renders the entry table, applying the active search filter (if any).
function renderEntries() {
    const entries =
        currentLexicon && Array.isArray(currentLexicon.entry)
            ? currentLexicon.entry
            : [];
    const toShow = entryFilter ? entries.filter(entryFilter) : entries;

    LexiconTable.render(toShow, selectedEntry?.$?.id ?? null, {
        sortOrder: getSortOrder(),
    });
}

function handleFilterChange(matcher: SearchBar.EntryMatcher | null) {
    entryFilter = matcher;
    renderEntries();
}

function setIsModified(modified: boolean) {
    if (isModified !== modified) {
        console.log(`State changed: isModified = ${modified}`);
    }
    isModified = modified;
    if (modified) recovery?.schedule();
    else void recovery?.clear();
    const titleEl = document.getElementById("lexiconTitle");
    if (titleEl) {
        if (modified) titleEl.classList.add("modified");
        else titleEl.classList.remove("modified");
    }
    // Update window title logic if desired
    invoke("set_modified", { modified }).catch((e) =>
        console.error("Failed to set window modified state:", e)
    );

    // Save button may be gated in future; keep availability in sync.
    updateActionAvailability();
}

function askSafety(title: string, message: string, choices: Record<string, string>): Promise<string> {
    const dialog = document.getElementById("safetyDialog") as HTMLDialogElement;
    document.getElementById("safetyTitle")!.textContent = title;
    document.getElementById("safetyMessage")!.textContent = message;
    const form = dialog.querySelector("form")!;
    form.replaceChildren();
    for (const [value, label] of Object.entries(choices)) {
        const button = document.createElement("button");
        button.className = "button" + (value === "discard" ? " danger" : value === "cancel" ? "" : " primary");
        button.value = value;
        button.autofocus = value === "cancel";
        button.textContent = label;
        form.appendChild(button);
    }
    dialog.returnValue = "cancel";
    return new Promise(resolve => {
        dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true });
        dialog.showModal();
    });
}

function captureRecovery() {
    return {
        format: 1, time: Date.now(), title: getLexiconDisplayTitle(),
        lexicon: currentLexicon, filePath: currentFilePath, diskVersion,
        selection: currentLexicon.entry.indexOf(selectedEntry),
        ...EntryEditor.recoveryData(),
    };
}

async function startRecovery() {
    switching = true;
    try {
        const data = await invoke<string | null>("start_recovery", { fresh: false });
        if (data) {
            const saved = JSON.parse(data);
            if (saved.format !== 1 || !Array.isArray(saved.lexicon?.entry)) throw new Error("Unknown recovery format.");
            const choice = await askSafety("Recover unsaved changes?",
                `${saved.filePath || saved.title} — ${new Date(saved.time).toLocaleString()}. Recovering opens your edits without writing to disk.`,
                { cancel: "Later", discard: "Discard", recover: "Recover" });
            if (choice === "recover") {
                EntryEditor.restoreDrafts(saved.lexicon.entry, saved.drafts);
                showDocument(saved.lexicon, saved.filePath, saved.diskVersion, saved.viewConfig, true);
                const selected = saved.lexicon.entry[saved.selection];
                if (selected) handleEntrySelect(selected);
                recovery = new Recovery(captureRecovery, true);
                return;
            }
            if (choice === "discard") await invoke("write_recovery", { data: null });
            else await invoke("start_recovery", { fresh: true });
        }
        recovery = new Recovery(captureRecovery);
    } catch (error) {
        alert("Could not load crash recovery. The previous copy has been left in place. " + error);
        try {
            await invoke("start_recovery", { fresh: true });
            recovery = new Recovery(captureRecovery);
        } catch (e) {
            alert("Crash recovery is unavailable. Save manually. " + e);
        }
    } finally {
        switching = false;
    }
}

async function handleNewLexicon() {
    if (switching || closing || saving) return;
    switching = true;
    try {
        if (!await canLeaveDocument("New")) return;
    } finally {
        switching = false;
    }
    const dialog = document.getElementById("newLexiconDialog");
    if (dialog) dialog.classList.remove("hidden");

    const nameInput = document.getElementById("lexiconName") as HTMLInputElement;
    const langInput = document.getElementById("lexiconLanguage") as HTMLInputElement;
    if (nameInput) nameInput.value = "New Lexicon";
    if (langInput) langInput.value = "en";
}

function handleCancelNewLexicon() {
    const dialog = document.getElementById("newLexiconDialog");
    if (dialog) dialog.classList.add("hidden");
}

async function handleCreateNewLexicon() {
    if (switching || closing || saving) return;
    switching = true;
    const nameInput = document.getElementById("lexiconName") as HTMLInputElement;
    const langInput = document.getElementById("lexiconLanguage") as HTMLInputElement;

    const name = nameInput ? nameInput.value : "New Lexicon";
    const lang = langInput ? langInput.value : "en";

    try {
        const previous = currentLexicon;
        const revision = editRevision;
        const created = await invoke<any>("create_lexicon_command", { name, language: lang });
        if (currentLexicon !== previous || revision !== editRevision) return;
        showDocument(created, null, null, null, true);
        handleCancelNewLexicon();

        updateActionAvailability();
    } catch (e) {
        console.error(e);
        alert("Error creating lexicon: " + e);
    } finally {
        switching = false;
    }
}

let closing = false;
let saving = false;

function initWindowClose() {
    const appWindow = getCurrentWebviewWindow();
    appWindow.onCloseRequested(event => {
        // Tauri destroys the window automatically unless prevented.
        if (!isModified && !closing && !saving && !switching && !recovery) return;
        event.preventDefault();
        void requestClose("window");
    }).catch(error => alert("Could not enable the unsaved changes prompt for window close: " + error));
}

function confirmClose(action = "Close"): Promise<string> {
    document.getElementById("closeConfirmSave")!.textContent =
        action === "Close" ? "Save & Close" : "Save & Continue";
    const dialog = document.getElementById("closeConfirmModal") as HTMLDialogElement;
    // Escape must not reuse a previous choice.
    dialog.returnValue = "cancel";
    return new Promise(resolve => {
        dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true });
        dialog.showModal();
    });
}

async function canLeaveDocument(action: "New" | "Open" | "Close") {
    if (!isModified) return true;
    const lexicon = currentLexicon;
    const choice = await confirmClose(action);
    if (lexicon !== currentLexicon) return false;
    if (choice === "review") {
        DiffViewer.showUnsavedChanges();
        return false;
    }
    if (choice === "save") return await handleSaveFile() && !isModified && lexicon === currentLexicon;
    return choice === "discard";
}

async function requestClose(target: "file" | "window") {
    if (closing || saving || switching) return;
    closing = true;
    try {
        if (!await canLeaveDocument("Close")) return;
        if (target === "window") {
            const revision = editRevision;
            await recovery?.clear();
            if (revision !== editRevision) return;
            await getCurrentWebviewWindow().destroy();
        } else performCloseFile();
    } catch (error) {
        if (isModified) recovery?.schedule();
        alert("Could not close: " + error);
    } finally {
        closing = false;
    }
}

function performCloseFile() {
    currentLexicon = null;
    diskVersion = null;
    currentFilePath = null;
    pendingTablePreferences = false;
    LexiconTable.discoverColumns(null);
    LexiconTable.resetDisplayConfig();
    selectedEntry = null;
    EntryEditor.setViewConfig(null);
    EntryEditor.clear();
    EntryEditor.resetUndoHistory();
    resetDocumentState(null);
    setIsModified(false);

    SearchBar.reset();
    renderEntries();

    updateActionAvailability();
}

async function handleRemoveEntry() {
    if (!currentLexicon || !selectedEntry) return;
    const lexicon = currentLexicon;
    const entry = selectedEntry;
    if (!await confirmDelete(getFirstElanText(entry["lexical-unit"]))) return;
    // The confirmation is asynchronous; never mutate a newly opened document.
    if (currentLexicon !== lexicon) return;

    const idx = lexicon.entry.indexOf(entry);
    if (idx >= 0) {
        lexicon.entry.splice(idx, 1);
        // Keep the same object, including its metadata drafts and edit history.
        deletions.push({ entry, index: idx, revision: editRevision + 1 });
        if (selectedEntry === entry) {
            selectedEntry = null;
            EntryEditor.clear();
        }
        handleLexiconChange();
        renderEntries();
        updateActionAvailability();
    }
}

function undoDelete() {
    if (!currentLexicon) return;
    const deleted = deletions.pop();
    if (!deleted) return;
    currentLexicon.entry.splice(deleted.index, 0, deleted.entry);
    handleEntrySelect(deleted.entry);
    handleLexiconChange();
    renderEntries();
    document.querySelector("#lexiconTableBody tr.selected")?.scrollIntoView({ block: "nearest" });
}

function showDocument(lexicon: any, filePath: string | null, version: string | null, view: any, modified: boolean) {
    if (!lexicon || Array.isArray(lexicon) || typeof lexicon !== "object") throw new Error("Invalid lexicon.");
    if (!lexicon.entry) lexicon.entry = [];
    else if (!Array.isArray(lexicon.entry)) lexicon.entry = [lexicon.entry];
    for (const [index, entry] of lexicon.entry.entries()) {
        if (!entry || typeof entry !== "object" ||
            (entry.sense && (!Array.isArray(entry.sense) || entry.sense.some((s: unknown) => !s || typeof s !== "object")))) {
            throw new Error(`Invalid structure in entry ${index + 1}.`);
        }
    }
    void recovery?.clear();
    currentLexicon = lexicon;
    currentFilePath = filePath;
    diskVersion = version;
    pendingTablePreferences = false;
    LexiconTable.discoverColumns(lexicon);
    LexiconTable.resetDisplayConfig(view?.table);
    selectedEntry = null;
    EntryEditor.setViewConfig(view);
    EntryEditor.clear();
    EntryEditor.resetUndoHistory();
    resetDocumentState(modified ? null : snapshotDocument());
    setIsModified(modified);
    SearchBar.reset();
    renderEntries();
    updateActionAvailability();
}

async function handleOpenFile() {
    if (switching || closing || saving) return;
    switching = true;
    try {
        if (!await canLeaveDocument("Open")) return;
        const previous = currentLexicon;
        const revision = editRevision;
        const file = await invoke<any>("open_file");
        if (!file) return;
        const { filePath, content, version } = file;
        const parsed = await invoke<any>("parse_xml_command", { content });
        let view = null;
        try {
            const separator = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
            const sidecarPath = filePath.slice(0, separator + 1) + '.lexicon-view.json';
            const sidecar = await invoke<string>("read_text_file", { filePath: sidecarPath });
            view = JSON.parse(sidecar.replace(/^\uFEFF/, ''));
        } catch {
            // Missing or invalid optional preferences should not block opening.
        }
        if (currentLexicon !== previous || revision !== editRevision) {
            alert("The current document changed while opening. Please try again.");
            return;
        }
        showDocument(parsed.lexicon, filePath, version, view, false);
    } catch (e) {
        alert("Error opening file: " + e);
    } finally {
        switching = false;
    }
}

function canSaveMetadataDrafts(): boolean {
    const entry = EntryEditor.findEntryWithMetadataDraft();
    if (!entry) return true;

    const name = getFirstElanText(entry["lexical-unit"]).trim() || entry.$?.id || "unnamed entry";
    alert(`Add a spelling for the metadata draft in "${name}", or clear the draft before saving.`);
    return false;
}

let preferenceWrites = Promise.resolve();
async function persistTablePreferences(path: string) {
    const lexicon = currentLexicon;
    const table = LexiconTable.getDisplayConfig();
    const write = preferenceWrites.then(() => invoke("save_table_preferences", { filePath: path, table }));
    preferenceWrites = write.then(() => {}, () => {});
    try {
        await write;
        if (currentLexicon === lexicon && JSON.stringify(table) === JSON.stringify(LexiconTable.getDisplayConfig())) {
            pendingTablePreferences = false;
        }
    } catch (error) {
        alert("Could not save table preferences: " + error);
    }
}

async function handleSaveFile(): Promise<boolean> {
    const lexicon = currentLexicon;
    if (saving || !lexicon || !canSaveMetadataDrafts()) return false;
    saving = true;

    try {
        let filePath = currentFilePath;
        if (!filePath) {
            const savedPath = await invoke<string>("save_file_dialog_command");
            if (currentLexicon !== lexicon) return false;
            if (savedPath) {
                filePath = savedPath;
            } else {
                return false; // Cancelled
            }
            if (!canSaveMetadataDrafts()) return false;
        }

        const revision = editRevision;
        const written = snapshotDocument();
        const finishSave = EntryEditor.prepareSave();
        const xmlString = await invoke<string>("build_xml_command", {
            data: { lexicon },
        });

        if (currentLexicon !== lexicon) return false;
        let expectedVersion = diskVersion;
        let allowIncomplete = false;
        type SaveResult = { status: "saved"; version: string } | { status: "conflict" } |
            { status: "incomplete"; message: string };
        while (true) {
            const result = await invoke<SaveResult>("save_file_command", {
                filePath, content: xmlString, expectedVersion, allowIncomplete,
            });
            if (currentLexicon !== lexicon) return false;
            if (result.status === "saved") {
                diskVersion = result.version;
                break;
            }
            if (result.status === "incomplete") {
                const choice = await askSafety("Incomplete entries", result.message,
                    { cancel: "Cancel", save: "Save Anyway" });
                if (choice !== "save") return false;
                allowIncomplete = true;
            } else if (result.status === "conflict") {
                const choice = expectedVersion
                    ? await askSafety("File changed outside the editor",
                        "The file changed, moved or was deleted. Your edits are still open. Save to a new file to keep both versions.",
                        { cancel: "Cancel", review: "Review Changes", copy: "Save a Copy" })
                    : await askSafety("File already exists", "Choose a new filename to avoid overwriting an existing file.",
                        { cancel: "Cancel", copy: "Choose Filename" });
                if (choice === "review") DiffViewer.showUnsavedChanges();
                if (choice !== "copy") return false;
                const copy = await invoke<string | null>("save_file_dialog_command");
                if (!copy) return false;
                filePath = copy;
                expectedVersion = null;
            } else throw new Error("Unexpected save response.");
            if (currentLexicon !== lexicon || revision !== editRevision) {
                alert("The document changed. Save again to include your latest edits.");
                return false;
            }
        }
        currentFilePath = filePath;
        if (pendingTablePreferences) await persistTablePreferences(filePath);
        if (currentLexicon !== lexicon) return false;
        finishSave();
        deletions = deletions.filter(deletion => deletion.revision > revision);
        savedDocument = written;
        const hasNewerEdits = hasDocumentChanges();
        setIsModified(hasNewerEdits);
        alert(hasNewerEdits ? "File saved. Newer edits are still unsaved." : "File saved!");
        return true;
    } catch (e) {
        console.error(e);
        await askSafety("Could not save the lexicon", String(e), { cancel: "Back to Editor" });
        return false;
    } finally {
        saving = false;
    }
}

function handleNewEntry() {
    if (!currentLexicon) {
        alert("No lexicon open. Create or open one first.");
        return; // Or create a new blank lexicon
    }

    const id = `e_${(window.crypto && crypto.randomUUID && crypto.randomUUID()) ||
        Math.random().toString(36).slice(2)
        }`;
    const now = new Date().toISOString();
    const newEntry: LexiconEntry = {
        $: { id, dateCreated: now, dateModified: now },
        "lexical-unit": [""],
        "morph-type": [""],
        sense: [],
    };

    currentLexicon.entry.push(newEntry);
    handleEntrySelect(newEntry);
    handleLexiconChange();
}
