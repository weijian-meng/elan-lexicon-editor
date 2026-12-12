import { invoke } from "@tauri-apps/api/core";

// Serialize writes and removals so a delayed snapshot cannot resurrect a
// discarded file. Throttle rather than debounce to cover continuous typing.
export class Recovery {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private writes = Promise.resolve();
    private hasSnapshot: boolean;
    private warned = false;

    constructor(private capture: () => unknown, recovered = false) {
        this.hasSnapshot = recovered;
    }

    schedule() {
        if (this.timer !== null) return;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.hasSnapshot = true;
            this.write(JSON.stringify(this.capture()));
        }, 1500);
    }

    clear() {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        if (this.hasSnapshot) {
            this.hasSnapshot = false;
            this.write(null);
        }
        return this.writes;
    }

    private write(data: string | null) {
        this.writes = this.writes.then(async () => {
            try {
                await invoke("write_recovery", { data });
                this.warned = false;
            } catch (error) {
                if (!this.warned) {
                    this.warned = true;
                    alert(data === null
                        ? "Could not remove the recovery copy. It may appear again on startup. " + error
                        : "Crash recovery could not be updated. Save your work manually. " + error);
                }
            }
        });
    }
}
