import { exec, focused, notify, panes, run, setShared, spaces } from "herdr";

export async function toggleWorkingDiff(cx) {
    const focus = focused();
    const tab = focus?.tab;
    if (!tab) return;

    const current = panes().filter(pane => pane.tab === tab);
    const open = current.find(pane => pane.mod === "git-diff");
    if (open) {
        run("pane.close", { pane: open.pane });
        return;
    }

    const space = spaces().find(space => space.id === focus.space);
    const cwd = current.find(pane => pane.pane === focus.pane)?.cwd
        ?? current.find(pane => pane.cwd)?.cwd ?? space?.folder;
    if (!cwd) return;
    const on = space?.machine ?? null;

    let root;
    try {
        const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on, timeout: 5000 });
        if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not find a Git working tree.");
        root = result.stdout.replace(/\r?\n$/, "");
    } catch (error) {
        notify({ title: "Cannot open Git Diff", body: error.message, level: "error" });
        return;
    }

    const now = focused();
    if (now?.tab !== tab) return;
    const here = panes().filter(pane => pane.tab === tab);
    let diff = here.find(pane => pane.mod === "git-diff");
    const beside = here.find(pane => pane.pane === now.pane) ?? here[0];
    if (!beside) return;

    setShared("git-diff.open", { tab, on, root, source: { kind: "work" }, at: Date.now() });
    if (!diff) {
        run("pane.split", { pane: beside.pane, direction: "right", mod: "git-diff", props: { tab } });
        // Herdr applies run() after this turn; look up the new pane before zooming it.
        await cx.sleep(0);
        diff = panes().find(pane => pane.tab === tab && pane.mod === "git-diff");
    }
    if (diff && !diff.zoomed) run("pane.zoom", { pane: diff.pane });
}
