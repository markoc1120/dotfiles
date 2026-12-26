import { View, div } from "gpui-kit";
import { closeOverlay, focused, panes, props, run, spaces, theme } from "herdr";

export default class ConfirmClose extends View {
    init(_, cx) {
        this.target = focused();
        this.handle = cx.focus_handle();
        this.handle.focus();
    }

    close() {
        closeOverlay(props().overlay);
    }

    confirm() {
        const { pane, tab, space } = this.target ?? {};
        const peers = panes().filter(p => p.tab === tab);
        this.close();
        if (!pane || !peers.some(p => p.pane === pane)) return;
        if (peers.length === 1 && spaces().find(s => s.id === space)?.tabs.length === 1) {
            run("space.close", { id: space, confirmed: true });
        } else {
            run("pane.close", { pane });
        }
    }

    render() {
        const canClose = Boolean(this.target?.pane);
        const colors = theme();
        return div().size_full().p(16).track_focus(this.handle)
            .on_key_down((e, cx) => {
                cx.stop_propagation();
                if (e.keystroke === "y" && canClose) this.confirm();
                else if (e.keystroke === "n" || e.keystroke === "escape") this.close();
            })
            .child(div().child(canClose ? "Close this pane?" : "No pane is focused."))
            .child(div().mt(8).text_color(colors.muted).child("Closing ends the program in the pane."))
            .child(div().mt(12).flex().gap(12)
                .child(div().id("cancel").cursor_pointer().on_click(() => this.close()).child("[n] Cancel"))
                .when(canClose, row => row.child(div().id("close").cursor_pointer()
                    .text_color(colors.blocked).on_click(() => this.confirm()).child("[y] Close pane"))));
    }
}
