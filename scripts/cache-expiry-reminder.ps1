# Warns before the Claude Code prompt cache expires.
#   -Mode Arm     Stop hook: start (or restart) the countdown for this session
#   -Mode Cancel  UserPromptSubmit hook: drop the countdown
#   -Mode Wait    internal: the detached timer process
# Prints nothing: UserPromptSubmit output would be added to the conversation.
param(
    [ValidateSet('Arm', 'Cancel', 'Wait')][string]$Mode = 'Arm',
    [int]$TtlSeconds = 3600,
    [int]$WarnSeconds = 300,
    [string]$Session,
    [string]$Token,
    [string]$Label
)

$ErrorActionPreference = 'Stop'
$stateDir = Join-Path $env:TEMP 'claude-cache-reminder'

try {
    if ($Mode -ne 'Wait') {
        $hook = [Console]::In.ReadToEnd() | ConvertFrom-Json
        $Session = $hook.session_id -replace '[^A-Za-z0-9_-]', ''
        if (-not $Session) { exit 0 }
    }
    $stateFile = Join-Path $stateDir $Session

    if ($Mode -eq 'Cancel') {
        if (Test-Path $stateFile) { Remove-Item $stateFile -Force }
        exit 0
    }

    if ($Mode -eq 'Arm') {
        New-Item -ItemType Directory -Force $stateDir | Out-Null
        $Token = [guid]::NewGuid().ToString('N')
        Set-Content -Path $stateFile -Value $Token -Encoding ascii
        $folder = 'session'
        if ($hook.cwd) { $folder = (Split-Path $hook.cwd -Leaf) -replace '[^\w .-]', '' }
        $argLine = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Mode Wait -TtlSeconds {1} -WarnSeconds {2} -Session {3} -Token {4} -Label "{5}"' -f $PSCommandPath, $TtlSeconds, $WarnSeconds, $Session, $Token, $folder
        Start-Process powershell.exe -ArgumentList $argLine -WindowStyle Hidden
        exit 0
    }

    # Wait: compare wall-clock time so a sleeping computer does not delay the warning.
    $expires = (Get-Date).AddSeconds($TtlSeconds)
    $warnAt = $expires.AddSeconds(-$WarnSeconds)
    while ((Get-Date) -lt $warnAt) {
        Start-Sleep -Seconds ([math]::Max(1, [math]::Min(10, [int]($warnAt - (Get-Date)).TotalSeconds)))
        # Cancelled, or replaced by a newer countdown.
        if (-not (Test-Path $stateFile) -or (Get-Content $stateFile -TotalCount 1) -ne $Token) { exit 0 }
    }
    if (-not (Test-Path $stateFile) -or (Get-Content $stateFile -TotalCount 1) -ne $Token) { exit 0 }
    Remove-Item $stateFile -Force
    if ((Get-Date) -ge $expires) { exit 0 }  # already expired, e.g. after sleep

    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml(('<toast><visual><binding template="ToastGeneric"><text>Claude Code cache expires at {0}</text><text>{1}: send a message before then to keep it warm.</text></binding></visual></toast>' -f $expires.ToString('HH:mm'), [Security.SecurityElement]::Escape($Label)))
    $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
    $toast.ExpirationTime = [DateTimeOffset]$expires
    # Windows only shows toasts for a registered app id; this is Windows PowerShell's.
    $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
    Add-Content -Path (Join-Path $stateDir 'log.txt') -Value ('{0:s} warned {1}' -f (Get-Date), $Session)
}
catch {
    # A reminder must never block or disturb the session; keep the error for debugging.
    try {
        New-Item -ItemType Directory -Force $stateDir | Out-Null
        Add-Content -Path (Join-Path $stateDir 'log.txt') -Value ('{0:s} {1} error: {2}' -f (Get-Date), $Mode, $_.Exception.Message)
    } catch {}
}
exit 0
