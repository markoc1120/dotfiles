import GitDiff from "./upstream.js";

export default class DotfilesGitDiff extends GitDiff {
    command(name, cx) {
        return super.command(name === "history" && this.req?.source.kind === "history" ? "back" : name, cx);
    }

    button(t, id, icon, tip, name, options) {
        if (id === "gd-back") tip = "Back to what was shown before (H or B)";
        return super.button(t, id, icon, tip, name, options);
    }
}
