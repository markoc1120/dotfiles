// Agent Usage in its own window. A separate mod, so agent-usage stays as its author wrote it.
// install.sh copies that mod's files here, because a mod cannot import from another one.
import { div } from "gpui-kit";
import { closeOverlay, props } from "herdr";
import AgentUsage from "./upstream.js";

export default class UsageWindow extends AgentUsage {
    init(initial, cx) {
        super.init(initial, cx);
        this.handle.focus();
    }

    render(cx) {
        return div().size_full().on_key_down((e, cx) => {
            if (e.key !== "escape") return;
            cx.stop_propagation();
            closeOverlay(props().overlay);
        }).child(super.render(cx));
    }
}
