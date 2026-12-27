import { svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, layout, nextCommand, run, settings, shared, spaces, theme } from "herdr";
import Tabs from "./upstream.js";
import { findNode } from "./sidebar.js";
import { toggleWorkingDiff } from "./git-diff-open.js";

function shownPanel(panel, body) {
    return panel && !panel.hidden ? body?.active ?? null : null;
}

export default class WorkflowTabs extends Tabs {
    init(props, cx) {
        super.init(props, cx);
        if (this.menu || checking()) return;
        // Herdr keeps the hidden terminals and sidebar across restarts, so keep the way back too.
        this.compassFull = JSON.parse(localStorage.getItem("compassFull") ?? "null");
        cx.spawn(async (cx) => {
            for (;;) {
                const id = await nextCommand();
                if (id === "diff") await toggleWorkingDiff();
                else if (id === "compass") this.togglePanel("compass", cx, true);
                else if (id === "compass-full") this.toggleCompassFullscreen(cx);
                else if (id === "usage" || ((id === "files" || id === "changes") &&
                    (shared("workspace.panels") ?? ["files", "changes"]).includes(id))) {
                    this.togglePanel(id, cx);
                }
            }
        });
    }

    togglePanel(id, cx, focusTask = false) {
        const root = layout();
        const active = shownPanel(findNode(root, "panel"), findNode(root, "panel-body"));
        const next = active === id ? null : id;
        this.choosePanel(spaces().find(space => space.active), next, cx);
        if (next === "compass" && focusTask) run("herdr-compass.add-task");
    }

    showPanel(value, cx) {
        if (value !== "compass") this.restoreCompass();
        super.showPanel(value, cx);
    }

    // The panel then covers the terminals' right side instead of narrowing them, which redraws every program.
    fitTerminals() {
        // Fullscreen Compass hides the sidebar: keep the width the terminals come back to.
        if (!this.workWidth || this.compassFull) return;
        const root = layout();
        const main = findNode(root, "main");
        if (!main || !findNode(root, "main-clip")) return;
        const width = id => findNode(root, id)?.size?.px ?? 0;
        // The left margin stands in for a hidden sidebar, but only from the next draw: go by the sidebar.
        const px = this.workWidth / settings().zoom - width("sheet-right-margin")
            - (findNode(root, "sidebar")?.hidden ? width("sheet-left-margin") : 0);
        if (px > 0 && main.size?.px !== px) run("layout.resize", {id: "main", px});
    }

    toggleCompassFullscreen(cx) {
        if (this.restoreCompass()) return;
        const root = layout();
        const panel = findNode(root, "panel");
        if (shownPanel(panel, findNode(root, "panel-body")) !== "compass") return;
        this.compassFull = {
            size: panel.size ?? {px: 368},
            sidebar: !findNode(root, "sidebar")?.hidden,
        };
        localStorage.setItem("compassFull", JSON.stringify(this.compassFull));
        run("layout.hide", {id: "main-clip"});
        if (this.compassFull.sidebar) run("layout.hide", {id: "sidebar"});
        run("layout.resize", {id: "panel", weight: 1});
    }

    restoreCompass() {
        if (!this.compassFull) return false;
        const {size, sidebar} = this.compassFull;
        this.compassFull = null;
        localStorage.removeItem("compassFull");
        run("layout.resize", {id: "panel", ...size});
        run("layout.show", {id: "main-clip"});
        if (sidebar) run("layout.show", {id: "sidebar"});
        return true;
    }

    syncPanel(space, panel, body, enabled, cx) {
        this.activePanel = shownPanel(panel, body);
        super.syncPanel(space, panel, body, [...new Set([...enabled, "usage", "compass"])], cx);
    }

    panelButton(id, label, icon, shortcut) {
        const t = theme();
        const active = this.activePanel === id;
        return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
            .text_size(12.5).accessibility_label(label).tooltip(`${label} (${shortcut})`)
            .when(active, el => el.bg(t.selected))
            .text_color(active ? t.foreground : t.muted).hover(s => s.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.togglePanel(id, cx))
            .child(svg(icon).size(14)).child(label);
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
        // A flex sibling leaves the stock strip to measure and compact itself in the remaining width.
        return h_flex().id("workflow-tab-row").size_full().min_w(0)
            .on_size_change(({width}) => {
                this.workWidth = width;
                this.fitTerminals();
            })
            .child(tabs.flex_1())
            .child(h_flex().h(35).mr(7).self_end().flex_none().items_center()
                .child(this.panelButton("compass", "Compass", "mods/herdr-compass/compass.svg", "Ctrl+Space, Space"))
                .child(this.panelButton("usage", "Usage", "mods/agent-usage/usage.svg", "Ctrl+Space, U")));
    }
}
