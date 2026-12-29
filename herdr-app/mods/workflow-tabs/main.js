import { h_flex } from "gpui-base";
import { checking, closeOverlay, layout, nextCommand, run, settings, shared, spaces } from "herdr";
import Tabs from "./upstream.js";
import { findNode } from "./sidebar.js";
import { toggleWorkingDiff } from "./git-diff-open.js";

const WINDOWS = {compass: "herdr-compass", usage: "usage-window", curator: "curator"};

// Shows one window at a time: opening one closes the others.
function toggleWindow(id) {
    const compassOpen = globalThis[Symbol.for("herdr-compass.open")];
    for (const other of Object.keys(WINDOWS)) {
        // An open Compass may still be saving, so it closes itself.
        if (other === "compass") compassOpen && run("herdr-compass.leave");
        // Herdr names the window that mod.open shows after its mod.
        else if (other !== id) closeOverlay(`mod-${WINDOWS[other]}`);
    }
    if (id !== "compass" || !compassOpen) run("mod.open", {name: WINDOWS[id]});
}

export default class WorkflowTabs extends Tabs {
    init(props, cx) {
        super.init(props, cx);
        if (this.menu || checking()) return;
        cx.spawn(async (cx) => {
            for (;;) {
                const id = await nextCommand();
                if (id === "diff") await toggleWorkingDiff();
                else if (WINDOWS[id]) toggleWindow(id);
                else if ((id === "files" || id === "changes") &&
                    (shared("workspace.panels") ?? ["files", "changes"]).includes(id)) {
                    this.togglePanel(id, cx);
                }
            }
        });
    }

    togglePanel(id, cx) {
        const root = layout();
        const shown = !findNode(root, "panel")?.hidden && findNode(root, "panel-body")?.active === id;
        this.choosePanel(spaces().find(space => space.active), shown ? null : id, cx);
    }

    // The panel then covers the terminals' right side instead of narrowing them, which redraws every program.
    fitTerminals() {
        if (!this.workWidth) return;
        const root = layout();
        const main = findNode(root, "main");
        if (!main || !findNode(root, "main-clip")) return;
        const width = id => findNode(root, id)?.size?.px ?? 0;
        // The left margin stands in for a hidden sidebar, but only from the next draw: go by the sidebar.
        const px = this.workWidth / settings().zoom - width("sheet-right-margin")
            - (findNode(root, "sidebar")?.hidden ? width("sheet-left-margin") : 0);
        if (px > 0 && main.size?.px !== px) run("layout.resize", {id: "main", px});
    }

    render(cx) {
        const tabs = super.render(cx);
        if (this.menu) return tabs;
        const zoom = settings().zoom;
        // A layout reloaded under a running mod has no width yet and fires no size change.
        if (zoom !== this.zoom || !findNode(layout(), "main")?.size?.px) {
            this.zoom = zoom;
            this.fitTerminals();
        }
        return h_flex().id("workflow-tab-row").size_full().min_w(0)
            .on_size_change(({width}) => {
                this.workWidth = width;
                this.fitTerminals();
            })
            .child(tabs.flex_1());
    }
}
