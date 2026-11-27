# PreToolUse guard: asks for confirmation before any tool call that would modify the pinned app
# submodule (`vendor/` in cread-backend). Reads the hook event JSON from stdin and scans it as
# text, so it does not depend on the exact payload shape.

$raw = [Console]::In.ReadToEnd()
if (-not $raw) { exit 0 }

# Normalize JSON-escaped and Windows backslashes to forward slashes for matching.
$text = $raw.ToLowerInvariant().Replace('\\', '/').Replace('\', '/')

$protected = '(cread-backend/vendor|(^|[/"\s])vendor/cread)(/|"|\s|$)'
if ($text -notmatch $protected) { exit 0 }

# File-editing tools always count as a write. Shell commands only count when they
# contain a mutating verb, so reads (Get-Content, ls, cat) of the submodule stay allowed.
$isShell = $text -match '"(tool_name|toolname|name)"\s*:\s*"(execute_pwsh|execute_bash|shell|bash)"'
if ($isShell) {
    $mutating = '(set-content|add-content|out-file|remove-item|move-item|rename-item|copy-item|new-item|clear-content|\brm\b|\bdel\b|\bmv\b|\bcp\b|\bren\b|\bmkdir\b|\btouch\b|\bsed\s+-i|>>?|git\s+(checkout|restore|reset|clean|mv|rm|apply|stash|commit))'
    if ($text -notmatch $mutating) { exit 0 }
}

$decision = @{
    hookSpecificOutput = @{
        permissionDecision       = 'ask'
        permissionDecisionReason = 'This change targets vendor/cread, the pinned app submodule, which is read-only from the backend. Change the app in ../cread, commit there, then move the pin. Approve only if you intend to edit the submodule.'
    }
} | ConvertTo-Json -Compress -Depth 4

Write-Output $decision
exit 0
