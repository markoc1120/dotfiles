import { svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, layout, nextCommand, shared, spaces, theme } from "herdr";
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
        cx.spawn(async (cx) => {
            for (;;) {
                const id = await nextCommand();
                if (id === "diff") await toggleWorkingDiff(cx);
                else if (id === "usage" || ((id === "files" || id === "changes") &&
                    (shared("workspace.panels") ?? ["files", "changes"]).includes(id))) {
                    this.togglePanel(id, cx);
                }
            }
        });
    }

    togglePanel(id, cx) {
        const root = layout();
        const active = shownPanel(findNode(root, "panel"), findNode(root, "panel-body"));
        this.choosePanel(spaces().find(space => space.active), active === id ? null : id, cx);
    }

    syncPanel(space, panel, body, enabled, cx) {
        this.usageActive = shownPanel(panel, body) === "usage";
        super.syncPanel(space, panel, body, enabled.includes("usage") ? enabled : [...enabled, "usage"], cx);
    }

    render(cx) {
        const tabs = super.render(cx);
        if (this.menu) return tabs;
        const t = theme();
        // A flex sibling leaves the stock strip to measure and compact itself in the remaining width.
        return h_flex().size_full().min_w(0)
            .child(tabs.flex_1())
            .child(h_flex().h(35).mr(7).self_end().flex_none().items_center()
                .child(h_flex().id("panel-usage").h(28).px(9).gap(6).flex_none().items_center().rounded(7)
                    .text_size(12.5).accessibility_label("Usage").tooltip("Usage (Ctrl+Space, U)")
                    .when(this.usageActive, el => el.bg(t.selected))
                    .text_color(this.usageActive ? t.foreground : t.muted).hover(s => s.bg(t.hover))
                    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                    .on_click((_e, cx) => this.togglePanel("usage", cx))
                    .child(svg("mods/agent-usage/usage.svg").size(14)).child("Usage")));
    }
}
