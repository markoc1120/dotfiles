def workflow_tabs: [.. | objects | select(.id? == "tabs") | .content.mod];

if (workflow_tabs | IN(["sheet-tabs"], ["workflow-tabs"])) and
   any(.. | objects; .id? == "sidebar" and .type? == "column") and
   any(.. | objects; .id? == "panel-body" and .type? == "stack" and
       ([.children[].id] | index("files") != null and index("changes") != null))
then . else error("expected a Herdr sheet layout with Files and Changes") end
| walk(if type != "object" then .
    elif .id? == "tabs" then .content.mod = "workflow-tabs"
    elif .id? == "spaces" then .content.mod = $spaces
    elif .id? == "agents" then .content = {mod: "mark-agents-unread"}
    # The tabs mod gives main a fixed width; its clip gives way to the panel, so terminals never resize.
    elif .id? == "sheet" then .children |= map(
        if .id == "main" then {id: "main-clip", type: "row", resizable: false, children: [.]} else . end)
    elif .id? == "panel-body" then
        .children |= map(
            if .id == "files" and .content.mod == "herdr-nvim" then
                .content = (.content.props.replaces // {mod: "files", props: {bare: true}})
            elif .id == "changes" then .content = {mod: "git-panel"}
            else . end)
    else . end)
| .floating //= []
| if all(.floating[]; .id != "herdr-nvim-sync") then
    .floating += [{id: "herdr-nvim-sync", content: {mod: "herdr-nvim", props: {role: "sync"}},
                   edge: "bottom", align: "end"}]
  else . end
