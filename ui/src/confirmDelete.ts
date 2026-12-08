// Use an HTML dialog: browser confirm() is not reliable in desktop webviews.
export function confirmDelete(entryName: string): Promise<boolean> {
  const message = entryName
    ? `Delete “${entryName}”? This change is written to the file when you save.`
    : "Delete this entry? This change is written to the file when you save.";
  return confirmChange("Delete entry?", message, "Delete");
}

export function confirmChange(title: string, message: string, action: string): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.className = "delete-confirm-dialog";
  dialog.setAttribute("aria-labelledby", "changeConfirmTitle");
  dialog.innerHTML = `
    <div class="dialog-header"><h3 id="changeConfirmTitle"></h3></div>
    <div class="dialog-body"><p></p></div>
    <form method="dialog" class="dialog-footer">
      <button class="button" value="cancel" autofocus>Cancel</button>
      <button class="button danger" value="apply"></button>
    </form>`;
  dialog.querySelector("h3")!.textContent = title;
  dialog.querySelector("p")!.textContent = message;
  dialog.querySelector('[value="apply"]')!.textContent = action;
  document.body.appendChild(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      const confirmed = dialog.returnValue === "apply";
      dialog.remove();
      resolve(confirmed);
    }, { once: true });
    dialog.showModal();
  });
}
