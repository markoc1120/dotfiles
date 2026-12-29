def block($id; $mod): {id: $id, type: "block", content: {mod: $mod}};

def workflow_tabs: [.. | objects | select(.id? == "tabs") | .content.mod];

if (workflow_tabs | IN(["sheet-tabs"], ["dotfiles-sheet-tabs"], ["workflow-tabs"])) and
   any(.. | objects; .id? == "sidebar" and .type? == "column") and
   any(.. | objects; .id? == "panel-body" and .type? == "stack" and
       ([.children[].id] | index("files") != null and index("changes") != null))
then . else error("expected a Herdr sheet layout with Files and Changes") end
| ($spaces == "spaces-sidebar") as $inline_stats
| (block("machine-stats"; "machine-stats") |
    if $inline_stats then .size.px = 0 | .content.props.headless = true
    else .size.px = 106 | .content.props.compact = true end) as $stats
| walk(if type != "object" then .
    elif .id? == "tabs" then .content.mod = "workflow-tabs"
    elif .id? == "spaces" then .content.mod = $spaces
    elif .id? == "agents" then .content = {mod: "mark-agents-unread"}
    elif .id? == "sidebar" and all(.children[]; .id != "machine-stats") then .children += [$stats]
    elif .id? == "machine-stats" then $stats
    # The tabs mod gives main a fixed width; its clip gives way to the panel, so terminals never resize.
    elif .id? == "sheet" then .children |= map(
        if .id == "main" then {id: "main-clip", type: "row", resizable: false, children: [.]} else . end)
    # Compass and Usage open as windows; earlier versions kept them here.
    elif .id? == "panel-body" then
        .children |= map(select(.id | IN("usage", "compass") | not) |
            if .id == "files" and .content.mod == "herdr-nvim" then
                .content = (.content.props.replaces // {mod: "files", props: {bare: true}})
            elif .id == "changes" then .content = {mod: "git-panel"}
            else . end)
        | if .active | IN("usage", "compass") then .active = "files" else . end
    else . end)
| .options.machine_stats //= {kind: "switch", label: "Machine stats", default: true}
| if $inline_stats then del(.options.machine_stats.set.off["machine-stats"])
  else .options.machine_stats.set.off["machine-stats"] = {hidden: true} end
| .options.container_discovery //= {kind: "switch", label: "Container discovery", default: false}
| .options.stats_interval //= {kind: "choice", label: "Stats refresh", default: "10",
    choices: (["10", "30", "60"] | map({value: ., label: (. + " seconds")}))}
| .floating //= []
| if all(.floating[]; .id != "herdr-nvim-sync") then
    .floating += [{id: "herdr-nvim-sync", content: {mod: "herdr-nvim", props: {role: "sync"}},
                   edge: "bottom", align: "end"}]
  else . end
