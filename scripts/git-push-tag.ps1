# scripts/git-push-tag.ps1 - AniFlix Interactive Release, Version Manager & Git Push/Tag Tool
# Supports:
#   1. Modern Dark-Themed Desktop GUI Window (Default when run with no CLI action args or with -Gui / -UI)
#   2. Interactive Console TUI Menu (-Tui)
#   3. Full CLI Automation with Update-ProjectVersion function & extended Git/Tag/Push options
#   4. Remote synchronisation (fetch --all --tags --prune --prune-tags), commit targeting & tag re-build
#
# Examples:
#   .\scripts\git-push-tag.ps1                                 # Opens interactive Desktop GUI (or TUI fallback)
#   .\scripts\git-push-tag.ps1 -Gui                            # Explicitly launch Desktop GUI
#   .\scripts\git-push-tag.ps1 -Tui                            # Launch interactive Terminal TUI menu
#   .\scripts\git-push-tag.ps1 patch                           # Bump patch, commit, tag, and push
#   .\scripts\git-push-tag.ps1 minor -UpdateChangelog          # Bump minor, update CHANGELOG.md, commit, tag, push
#   .\scripts\git-push-tag.ps1 prerelease -PreId rc            # Bump pre-release (e.g. 2.7.6-rc.1)
#   .\scripts\git-push-tag.ps1 2.8.0 -VersionOnly              # Only update version in package.json / lock / changelog
#   .\scripts\git-push-tag.ps1 patch -ForceTag -DryRun         # Preview overwriting tag in dry-run mode
#   .\scripts\git-push-tag.ps1 2.7.5 -TargetCommit 9fceb02 -NoCommit -FetchFirst
#                                                              # Re-tag an OLD commit (no version change, tag only)
#                                                              # and re-push refs/tags to rebuild GitHub Actions artifacts
#   .\scripts\git-push-tag.ps1 -DeleteTag v2.7.5               # Delete tag locally + remote + GitHub Release

[CmdletBinding()]
param (
    [Parameter(Position = 0)]
    [string]$Version = "",

    [Parameter(Position = 1)]
    [Alias("m")]
    [string]$Message = "",

    [ValidateSet("", "keep", "patch", "minor", "major", "prerelease", "prepatch", "preminor", "premajor", "custom")]
    [string]$BumpType = "",

    [string]$PreId = "beta",

    [Alias("r")]
    [string]$Remote = "origin",

    [string]$Branch = "",

    [Alias("d")]
    [switch]$DryRun,

    [switch]$NoCommit,

    [switch]$NoTag,

    [switch]$NoPush,

    [switch]$ForceTag,

    [switch]$ForcePush,

    [switch]$PullRebase,

    [switch]$UpdateChangelog,

    [switch]$VersionOnly,

    [switch]$BuildFirst,

    [string]$DeleteTag = "",

    [string]$TargetCommit = "",

    [switch]$FetchFirst,

    [Alias("UI")]
    [switch]$Gui,

    [switch]$Tui,

    [switch]$NoGui,

    [Alias("h")]
    [switch]$Help
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = $PSScriptRoot
$RootDir = (Resolve-Path (Join-Path $ScriptDir "..")).Path
$PkgPath = Join-Path $RootDir "package.json"
$PkgLockPath = Join-Path $RootDir "package-lock.json"
$ChangelogPath = Join-Path $RootDir "CHANGELOG.md"
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# ============================================================================
# 1. Environment & Node.js Discovery
# ============================================================================
function Resolve-NodePath {
    if (Get-Command node -ErrorAction SilentlyContinue) { return $true }
    $candidateDirs = @(
        (Join-Path $env:LOCALAPPDATA "deno\node_compat_bin"),
        (Join-Path $HOME "scoop\shims"),
        (Join-Path $env:ProgramFiles "nodejs"),
        (Join-Path $env:APPDATA "nvm"),
        (Join-Path $env:LOCALAPPDATA "fnm_multishells")
    )
    foreach ($dir in $candidateDirs) {
        if ($dir -and (Test-Path (Join-Path $dir "node.exe"))) {
            $env:PATH = "$dir;$env:PATH"
            return $true
        }
    }
    return $false
}
[void](Resolve-NodePath)

function Invoke-GitCommand {
    param (
        [string[]]$GitArgs,
        [switch]$IgnoreError
    )
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & git -C $RootDir @GitArgs 2>&1
        $exitCode = $LASTEXITCODE
        $text = ($output | ForEach-Object { "$_" }) -join "`n"
        if ($exitCode -ne 0 -and -not $IgnoreError) {
            throw "git $($GitArgs -join ' ') failed (exit $exitCode): $text"
        }
        return [PSCustomObject]@{
            Success  = ($exitCode -eq 0)
            ExitCode = $exitCode
            Output   = $text.Trim()
        }
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

# ============================================================================
# 1b. Remote Synchronisation & GitHub Helpers
# ============================================================================
function Sync-GitRemoteState {
    param (
        [string]$RemoteName = "",
        [scriptblock]$Logger = $null
    )
    $writeLog = {
        param([string]$Msg, [string]$Color = "White")
        if ($Logger) { & $Logger $Msg $Color }
        else { Write-Host $Msg -ForegroundColor $Color }
    }

    $fetchArgs = if ($RemoteName) {
        @("fetch", $RemoteName, "--tags", "--prune", "--prune-tags")
    } else {
        @("fetch", "--all", "--tags", "--prune", "--prune-tags")
    }

    & $writeLog "↻ Syncing remote refs & tags (git fetch --all --tags --prune --prune-tags)..." "Cyan"

    # Snapshot local tags so anything removed by --prune-tags is reported, never silently lost.
    $tagsBefore = @((Invoke-GitCommand -GitArgs @("tag", "-l") -IgnoreError).Output -split '\r?\n' |
        ForEach-Object { $_.Trim() } | Where-Object { $_ })

    $res = Invoke-GitCommand -GitArgs $fetchArgs -IgnoreError
    $usedPruneTags = $res.Success

    if (-not $res.Success) {
        $fallbackArgs = if ($RemoteName) {
            @("fetch", $RemoteName, "--tags", "--prune")
        } else {
            @("fetch", "--all", "--tags", "--prune")
        }
        $fallbackRes = Invoke-GitCommand -GitArgs $fallbackArgs -IgnoreError
        if ($fallbackRes.Success) {
            & $writeLog "⚠ --prune-tags unsupported by this git build; used '--tags --prune' fallback." "Yellow"
            $res = $fallbackRes
            $usedPruneTags = $false
        }
    }

    if ($res.Success) {
        & $writeLog "✔ Remote refs & tags synchronised (tags deleted on the web are pruned locally)." "Green"
        if ($usedPruneTags -and $tagsBefore.Count -gt 0) {
            $tagsAfter = @((Invoke-GitCommand -GitArgs @("tag", "-l") -IgnoreError).Output -split '\r?\n' |
                ForEach-Object { $_.Trim() } | Where-Object { $_ })
            $prunedTags = @($tagsBefore | Where-Object { $tagsAfter -notcontains $_ })
            if ($prunedTags.Count -gt 0) {
                & $writeLog "ℹ Pruned $($prunedTags.Count) local-only tag(s) that do not exist on the remote: $($prunedTags -join ', ')" "Yellow"
                & $writeLog "   (push them first if you want to keep them: git push <remote> $($prunedTags -join ' '))" "Yellow"
            }
        }
    } else {
        & $writeLog "⚠ Fetch failed (offline or missing credentials) — continuing with cached refs." "Yellow"
        if ($res.Output) { & $writeLog "   $($res.Output -split '\r?\n' | Select-Object -First 3)" "Yellow" }
    }

    return [PSCustomObject]@{
        Success = $res.Success
        Output  = $res.Output
    }
}

function Get-RemoteWebUrl {
    param ([string]$RemoteName = "origin")
    $res = Invoke-GitCommand -GitArgs @("remote", "get-url", $RemoteName) -IgnoreError
    $url = ($res.Output -split '\r?\n' | Select-Object -First 1)
    if (-not $url) { return "" }
    $url = $url.Trim()

    # scp-like syntax: git@github.com:owner/repo.git
    if ($url -match '^[^@]+@([^:]+):(.+)$') {
        $hostPart = $Matches[1]
        $pathPart = $Matches[2] -replace '\.git$', ''
        return "https://$hostPart/$($pathPart.TrimEnd('/'))"
    }
    # https://host/owner/repo(.git)
    if ($url -match '^(https?://[^/]+)/(.+?)(?:\.git)?/?$') {
        return ("$($Matches[1])/$($Matches[2] -replace '\.git$', '')").TrimEnd('/')
    }
    return ""
}

# ============================================================================
# 2. Version Calculation & Update-ProjectVersion Function
# ============================================================================
function Get-CurrentProjectVersion {
    if (-not (Test-Path $PkgPath)) {
        throw "package.json not found at $PkgPath"
    }
    $pkgJson = Get-Content -Raw -Path $PkgPath -Encoding UTF8 | ConvertFrom-Json
    if ($pkgJson.version) { return [string]$pkgJson.version }
    return "1.0.0"
}

function Get-CalculatedVersion {
    param (
        [string]$CurrentVersion,
        [string]$Mode = "keep",
        [string]$CustomVersion = "",
        [string]$PreReleaseId = "beta"
    )
    $cleanCurrent = ($CurrentVersion -replace '^v', '').Trim()
    if (-not $PreReleaseId) { $PreReleaseId = "beta" }

    $modeStr = if ($null -ne $Mode) { [string]$Mode } else { "" }
    $modeLower = $modeStr.ToLower().Trim()
    if (-not $modeLower -or $modeLower -eq "keep") {
        return $cleanCurrent
    }

    if ($modeLower -eq "custom") {
        $cleanCustom = ($CustomVersion -replace '^v', '').Trim()
        if ($cleanCustom -match '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') {
            return $cleanCustom
        }
        return $cleanCurrent
    }

    # Check if Mode itself is an explicit semver string
    if ($modeLower -match '^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
        return ($Mode -replace '^v', '').Trim()
    }

    $dashSplit = $cleanCurrent -split '-', 2
    $corePart = $dashSplit[0]
    $prePart = if ($dashSplit.Count -gt 1) { $dashSplit[1] } else { "" }

    $nums = $corePart -split '\.'
    $major = if ($nums.Count -ge 1) { [int]$nums[0] } else { 1 }
    $minor = if ($nums.Count -ge 2) { [int]$nums[1] } else { 0 }
    $patch = if ($nums.Count -ge 3) { [int]$nums[2] } else { 0 }

    switch ($modeLower) {
        "major" {
            return "$($major + 1).0.0"
        }
        "minor" {
            return "$major.$($minor + 1).0"
        }
        "patch" {
            if ($prePart) {
                # Graduating from 2.7.6-beta.1 -> 2.7.6
                return "$major.$minor.$patch"
            }
            return "$major.$minor.$($patch + 1)"
        }
        "premajor" {
            return "$($major + 1).0.0-$PreReleaseId.1"
        }
        "preminor" {
            return "$major.$($minor + 1).0-$PreReleaseId.1"
        }
        "prepatch" {
            return "$major.$minor.$($patch + 1)-$PreReleaseId.1"
        }
        "prerelease" {
            if ($prePart -match "^$([Regex]::Escape($PreReleaseId))\.(\d+)$") {
                $nextNum = [int]$Matches[1] + 1
                return "$major.$minor.$patch-$PreReleaseId.$nextNum"
            } elseif ($prePart) {
                return "$major.$minor.$patch-$PreReleaseId.1"
            } else {
                return "$major.$minor.$($patch + 1)-$PreReleaseId.1"
            }
        }
        default {
            throw "Unsupported version bump mode: '$Mode'"
        }
    }
}

function Get-GitStatusSummary {
    $branchRes = Invoke-GitCommand -GitArgs @("branch", "--show-current") -IgnoreError
    $branchName = if ($branchRes.Output) { $branchRes.Output } else { "master" }

    $remotesRes = Invoke-GitCommand -GitArgs @("remote") -IgnoreError
    $remotesList = @($remotesRes.Output -split '\r?\n' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($remotesList.Count -eq 0) { $remotesList = @("origin") }

    $statusRes = Invoke-GitCommand -GitArgs @("status", "--short") -IgnoreError
    $statusLines = @($statusRes.Output -split '\r?\n' | Where-Object { $_.Trim() })

    $tagsRes = Invoke-GitCommand -GitArgs @("tag", "--sort=-creatordate") -IgnoreError
    $tagsList = @($tagsRes.Output -split '\r?\n' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    $latestTag = if ($tagsList.Count -gt 0) { $tagsList[0] } else { "(none)" }

    $notesRes = if ($tagsList.Count -gt 0) {
        Invoke-GitCommand -GitArgs @("log", "--pretty=format:* %s (%h)", "$($tagsList[0])..HEAD") -IgnoreError
    } else {
        Invoke-GitCommand -GitArgs @("log", "--pretty=format:* %s (%h)", "-n", "15") -IgnoreError
    }

    # ---- Recent commit history with tag decorations (last 30) ----
    $historyRes = Invoke-GitCommand -GitArgs @("log", "-n", "30", "--pretty=format:%h|%ad|%d|%s", "--date=short") -IgnoreError
    $recentCommits = @()
    $historyLines = @()
    foreach ($line in ($historyRes.Output -split '\r?\n' | Where-Object { $_.Trim() })) {
        $parts = $line -split '\|', 4
        if ($parts.Count -lt 2) { continue }
        $hash = $parts[0].Trim()
        $dateText = $parts[1].Trim()
        $decorations = if ($parts.Count -gt 2) { [string]$parts[2] } else { "" }
        $subject = if ($parts.Count -gt 3) { [string]$parts[3] } else { "" }

        $tagMatch = [Regex]::Match($decorations, 'tag:\s*([^,)\s]+)')
        $foundTag = if ($tagMatch.Success) { $tagMatch.Groups[1].Value.Trim() } else { "" }
        $tagDisplay = if ($foundTag) { $foundTag } else { "[⚠️ NO TAG]" }

        $display = "$hash | $dateText | $tagDisplay | $subject"
        $recentCommits += [PSCustomObject]@{
            Hash       = $hash
            ShortHash  = $hash
            Date       = $dateText
            Tag        = $foundTag
            TagDisplay = $tagDisplay
            Subject    = $subject
            Display    = $display
            IsTagged   = [bool]$foundTag
        }
        $historyLines += $display
    }

    return [PSCustomObject]@{
        CurrentVersion = Get-CurrentProjectVersion
        Branch         = $branchName
        Remotes        = $remotesList
        StatusLines    = $statusLines
        StatusText     = if ($statusLines.Count -gt 0) { $statusLines -join "`r`n" } else { "(Working tree clean)" }
        ChangedCount   = $statusLines.Count
        Tags           = $tagsList
        LatestTag      = $latestTag
        CommitNotes    = $notesRes.Output
        RecentCommits  = $recentCommits
        HistoryLines   = $historyLines
        HistoryText    = ($historyLines -join "`r`n")
    }
}

<#
.SYNOPSIS
    Updates project version across package.json, package-lock.json, and optionally CHANGELOG.md.
#>
function Update-ProjectVersion {
    [CmdletBinding()]
    param (
        [Parameter(Position = 0)]
        [string]$VersionOrBump = "patch",

        [string]$CustomVersion = "",

        [string]$PreReleaseId = "beta",

        [switch]$UpdateChangelog,

        [string]$ReleaseNotes = "",

        [switch]$DryRun,

        [scriptblock]$Logger = $null
    )

    $writeLog = {
        param([string]$Msg, [string]$Color = "White")
        if ($Logger) { & $Logger $Msg $Color }
        else { Write-Host $Msg -ForegroundColor $Color }
    }

    $currentVer = Get-CurrentProjectVersion
    $targetVer = Get-CalculatedVersion -CurrentVersion $currentVer -Mode $VersionOrBump -CustomVersion $CustomVersion -PreReleaseId $PreReleaseId

    if ($targetVer -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') {
        throw "Invalid target SemVer version: '$targetVer'. Expected X.Y.Z or X.Y.Z-tag.N"
    }

    $updatedFiles = @()
    $versionChanged = ($targetVer -ne $currentVer)

    if ($versionChanged) {
        if (-not $DryRun) {
            # 1. Update package.json preserving 2-space indentation
            $rawPkg = Get-Content -Raw -Path $PkgPath -Encoding UTF8
            $updatedPkg = [Regex]::Replace($rawPkg, '("version"\s*:\s*")[^"]+(")', "`${1}$targetVer`${2}", 1)
            [System.IO.File]::WriteAllText($PkgPath, $updatedPkg, $Utf8NoBom)
            $updatedFiles += "package.json"
            & $writeLog "✔ Updated package.json: $currentVer -> $targetVer" "Green"

            # 2. Update package-lock.json if present
            if (Test-Path $PkgLockPath) {
                try {
                    $rawLock = Get-Content -Raw -Path $PkgLockPath -Encoding UTF8
                    # Replace top-level version and root package version
                    $updatedLock = [Regex]::Replace($rawLock, '("name"\s*:\s*"[^"]+"\s*,\s*"version"\s*:\s*")[^"]+(")', "`${1}$targetVer`${2}", 2)
                    [System.IO.File]::WriteAllText($PkgLockPath, $updatedLock, $Utf8NoBom)
                    $updatedFiles += "package-lock.json"
                    & $writeLog "✔ Updated package-lock.json to $targetVer" "Green"
                } catch {
                    & $writeLog "⚠ Could not update package-lock.json: $($_.Exception.Message)" "Yellow"
                }
            }
        } else {
            & $writeLog "[Dry-Run] Would update package.json & package-lock.json: $currentVer -> $targetVer" "Yellow"
        }
    } else {
        & $writeLog "ℹ Version unchanged ($targetVer)" "Cyan"
    }

    # 3. Optional CHANGELOG.md update
    if ($UpdateChangelog) {
        $dateStr = (Get-Date).ToString("yyyy-MM-dd")
        $notesBody = if ($ReleaseNotes -and $ReleaseNotes.Trim()) {
            $ReleaseNotes.Trim()
        } else {
            $gitInfo = Get-GitStatusSummary
            if ($gitInfo.CommitNotes) { $gitInfo.CommitNotes } else { "* Release v$targetVer" }
        }

        $sectionHeader = "## $targetVer ($dateStr)"
        $newSection = "$sectionHeader`r`n`r`n$notesBody`r`n`r`n"

        if (-not $DryRun) {
            if (Test-Path $ChangelogPath) {
                $existingCl = Get-Content -Raw -Path $ChangelogPath -Encoding UTF8
                if ($existingCl -notmatch [Regex]::Escape("## $targetVer")) {
                    if ($existingCl -match '^#\s+Changelog\r?\n+') {
                        $updatedCl = [Regex]::Replace($existingCl, '^#\s+Changelog\r?\n+', "# Changelog`r`n`r`n$newSection", 1)
                    } else {
                        $updatedCl = "# Changelog`r`n`r`n$newSection$existingCl"
                    }
                    [System.IO.File]::WriteAllText($ChangelogPath, $updatedCl, $Utf8NoBom)
                    $updatedFiles += "CHANGELOG.md"
                    & $writeLog "✔ Prepended release section '$sectionHeader' to CHANGELOG.md" "Green"
                } else {
                    & $writeLog "ℹ CHANGELOG.md already contains section ## $targetVer" "Cyan"
                }
            } else {
                [System.IO.File]::WriteAllText($ChangelogPath, "# Changelog`r`n`r`n$newSection", $Utf8NoBom)
                $updatedFiles += "CHANGELOG.md"
                & $writeLog "✔ Created CHANGELOG.md with section '$sectionHeader'" "Green"
            }
        } else {
            & $writeLog "[Dry-Run] Would prepend '$sectionHeader' to CHANGELOG.md" "Yellow"
        }
    }

    return [PSCustomObject]@{
        PreviousVersion = $currentVer
        TargetVersion   = $targetVer
        TagName         = "v$targetVer"
        Changed         = $versionChanged
        UpdatedFiles    = $updatedFiles
    }
}

# ============================================================================
# 3. Full Git Release Workflow Engine
# ============================================================================
function Invoke-GitReleaseWorkflow {
    param (
        [string]$VersionMode = "keep",
        [string]$CustomVersion = "",
        [string]$PreReleaseId = "beta",
        [string]$CommitMessage = "",
        [string]$RemoteName = "origin",
        [string]$BranchName = "",
        [bool]$DoCommit = $true,
        [bool]$DoTag = $true,
        [bool]$DoPush = $true,
        [bool]$ForceTagOverwrite = $false,
        [bool]$ForceGitPush = $false,
        [bool]$DoPullRebase = $false,
        [bool]$DoUpdateChangelog = $false,
        [bool]$OnlyUpdateVersion = $false,
        [bool]$DoBuildFirst = $false,
        [bool]$IsDryRun = $false,
        [string]$TargetCommitHash = "",
        [bool]$DoFetchFirst = $false,
        [scriptblock]$Logger = $null
    )

    $writeLog = {
        param([string]$Msg, [string]$Color = "White")
        if ($Logger) { & $Logger $Msg $Color }
        else { Write-Host $Msg -ForegroundColor $Color }
    }

    & $writeLog "============================================================" "Magenta"
    & $writeLog "  🚀 AniFlix Release & Version Automation Pipeline" "Magenta"
    & $writeLog "============================================================" "Magenta"

    if ($IsDryRun) {
        & $writeLog "[DRY-RUN MODE] Previewing actions only — no files or git refs will be mutated." "Yellow"
    }

    # Step 0: Optional remote synchronisation
    if ($DoFetchFirst) {
        if (-not $IsDryRun) {
            [void](Sync-GitRemoteState -Logger $Logger)
        } else {
            & $writeLog "[Dry-Run] Would run: git fetch --all --tags --prune --prune-tags" "Yellow"
        }
    }

    # Step 0b: Resolve the target commit (retag mode when it is not HEAD)
    $requestedHash = if ($TargetCommitHash -and $TargetCommitHash.Trim() -and $TargetCommitHash.Trim() -ne "HEAD") {
        $TargetCommitHash.Trim()
    } else { "" }

    $headHash = (Invoke-GitCommand -GitArgs @("rev-parse", "HEAD") -IgnoreError).Output.Trim()

    $cleanTargetHash = if ($requestedHash) {
        $verify = Invoke-GitCommand -GitArgs @("rev-parse", "--verify", "$requestedHash^{commit}") -IgnoreError
        if (-not $verify.Success -or -not $verify.Output) {
            throw "Invalid or unknown target commit '$requestedHash'. Verify the hash locally or re-run with -FetchFirst."
        }
        $verify.Output.Trim()
    } else {
        $headHash
    }
    $shortTarget = if ($cleanTargetHash -and $cleanTargetHash.Length -gt 7) { $cleanTargetHash.Substring(0, 7) } else { $cleanTargetHash }
    $isRetagMode = [bool]($requestedHash -and $headHash -and ($cleanTargetHash -ne $headHash))

    if ($isRetagMode) {
        & $writeLog "🎯 Retag mode: release tag will be attached to $shortTarget (HEAD is $($headHash.Substring(0, 7)))." "Cyan"
        & $writeLog "   → package.json is NOT modified, no commit is created, the branch is NOT pushed." "Cyan"
    }

    # Step 1: Verify Git repo
    $gitSummary = Get-GitStatusSummary
    $targetBranch = if ($BranchName) { $BranchName } else { $gitSummary.Branch }
    $targetRemote = if ($RemoteName) { $RemoteName } else { $gitSummary.Remotes[0] }
    & $writeLog "[1/5] Repository branch: $targetBranch | Remote: $targetRemote | Current: v$($gitSummary.CurrentVersion)" "Cyan"

    # Step 2: Update Version Files
    & $writeLog "[2/5] Processing version update ($VersionMode)..." "Cyan"
    if ($isRetagMode) {
        $currentVerForTag = Get-CurrentProjectVersion
        $computedVer = Get-CalculatedVersion -CurrentVersion $currentVerForTag -Mode $VersionMode -CustomVersion $CustomVersion -PreReleaseId $PreReleaseId
        if ($computedVer -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') {
            throw "Invalid target SemVer version: '$computedVer'. Expected X.Y.Z or X.Y.Z-tag.N"
        }
        $verResult = [PSCustomObject]@{
            PreviousVersion = $currentVerForTag
            TargetVersion   = $computedVer
            TagName         = "v$computedVer"
            Changed         = $false
            UpdatedFiles    = @()
        }
        & $writeLog "ℹ [Retag] Version files untouched (keeping package.json at v$currentVerForTag)." "Yellow"
        if ($DoUpdateChangelog) { & $writeLog "ℹ [Retag] CHANGELOG.md not modified in retag mode." "Yellow" }
        if ($DoBuildFirst) { & $writeLog "ℹ [Retag] Vite build skipped in retag mode." "Yellow" }
        if ($DoCommit) { & $writeLog "ℹ [Retag] Stage & Commit ignored — HEAD must stay unchanged." "Yellow" }
    } else {
        $verResult = Update-ProjectVersion `
            -VersionOrBump $VersionMode `
            -CustomVersion $CustomVersion `
            -PreReleaseId $PreReleaseId `
            -UpdateChangelog:$DoUpdateChangelog `
            -ReleaseNotes $gitSummary.CommitNotes `
            -DryRun:$IsDryRun `
            -Logger $Logger
    }

    $tagName = $verResult.TagName

    if ($OnlyUpdateVersion) {
        & $writeLog "============================================================" "Green"
        & $writeLog "✔ Version update finished: v$($verResult.PreviousVersion) -> $tagName (Version-Only mode)." "Green"
        & $writeLog "============================================================" "Green"
        return $verResult
    }

    # Optional pre-release build verification (never in retag mode)
    if ($DoBuildFirst -and -not $isRetagMode) {
        & $writeLog "[Build] Running frontend production build (vite build)..." "Cyan"
        if (-not $IsDryRun) {
            $viteScript = Join-Path $RootDir "node_modules\vite\bin\vite.js"
            if (Test-Path $viteScript) {
                $buildOut = & node $viteScript build 2>&1
                if ($LASTEXITCODE -ne 0) {
                    throw "Production build failed:`n$($buildOut -join "`n")"
                }
                & $writeLog "✔ Frontend build succeeded." "Green"
            } else {
                throw "Vite binary not found at $viteScript"
            }
        } else {
            & $writeLog "[Dry-Run] Would execute: node ./node_modules/vite/bin/vite.js build" "Yellow"
        }
    }

    # Step 3: Stage & Commit
    & $writeLog "[3/5] Checking working tree & staging changes..." "Cyan"
    if ($isRetagMode) {
        & $writeLog "ℹ [Retag] Commit step skipped — the tag is placed directly on $shortTarget." "Yellow"
    } else {
        $statusCheck = Invoke-GitCommand -GitArgs @("status", "--porcelain") -IgnoreError
        $hasDirtyFiles = [bool]($statusCheck.Output)

        if ($DoCommit -and ($hasDirtyFiles -or ($IsDryRun -and $verResult.Changed))) {
            $finalCommitMsg = if ($CommitMessage -and $CommitMessage.Trim()) {
                $CommitMessage.Trim().Replace("{version}", $verResult.TargetVersion).Replace("{tag}", $tagName)
            } else {
                "chore(release): $tagName"
            }
            if (-not $IsDryRun) {
                [void](Invoke-GitCommand -GitArgs @("add", "-A"))
                [void](Invoke-GitCommand -GitArgs @("commit", "-m", $finalCommitMsg))
                & $writeLog "✔ Committed all changes: `"$finalCommitMsg`"" "Green"
            } else {
                & $writeLog "[Dry-Run] Would run: git add -A && git commit -m `"$finalCommitMsg`"" "Yellow"
            }
        } elseif (-not $DoCommit) {
            & $writeLog "⚠ Skipping git commit (-NoCommit specified)." "Yellow"
        } else {
            & $writeLog "✔ Working tree is already clean." "Green"
        }
    }

    # Step 3.5: Integrate remote commits BEFORE the tag is created.
    # Without this, a "non-fast-forward" push rejection happens after tagging and the release fails.
    if (-not $isRetagMode -and $DoPush -and -not $IsDryRun) {
        & $writeLog "[3.5/5] Checking remote divergence on '$targetRemote/$targetBranch'..." "Cyan"
        # NOTE: no --prune-tags here — a release must never delete local-only tags.
        [void](Invoke-GitCommand -GitArgs @("fetch", $targetRemote, "--tags", "--prune") -IgnoreError)

        $upstreamRef = "$targetRemote/$targetBranch"
        $upstreamCheck = Invoke-GitCommand -GitArgs @("rev-parse", "--verify", "$upstreamRef^{commit}") -IgnoreError

        if ($upstreamCheck.Success -and $upstreamCheck.Output) {
            $behindRes = Invoke-GitCommand -GitArgs @("rev-list", "--count", "HEAD..$upstreamRef") -IgnoreError
            $behindCount = 0
            $behindRaw = (($behindRes.Output -split '\r?\n') | Select-Object -First 1)
            [void][int]::TryParse(([string]$behindRaw).Trim(), [ref]$behindCount)

            if ($behindCount -gt 0) {
                & $writeLog "↻ Remote is $behindCount commit(s) ahead — integrating before tagging." "Yellow"

                $dirtyTracked = @((Invoke-GitCommand -GitArgs @("status", "--porcelain") -IgnoreError).Output -split '\r?\n' |
                    Where-Object { $_.Trim() -and -not $_.StartsWith("??") })
                if ($dirtyTracked.Count -gt 0) {
                    throw ("Cannot integrate '$upstreamRef': the working tree still has $($dirtyTracked.Count) uncommitted tracked change(s). " +
                        "Commit or stash them, then re-run the release.")
                }

                try {
                    if ($DoPullRebase) {
                        & $writeLog "   → git pull --rebase $targetRemote $targetBranch" "Cyan"
                        [void](Invoke-GitCommand -GitArgs @("pull", "--rebase", $targetRemote, $targetBranch))
                    } else {
                        & $writeLog "   → git pull --no-rebase --no-edit $targetRemote $targetBranch (merge keeps existing tag targets valid)" "Cyan"
                        [void](Invoke-GitCommand -GitArgs @("pull", "--no-rebase", "--no-edit", $targetRemote, $targetBranch))
                    }
                } catch {
                    if ($DoPullRebase) {
                        [void](Invoke-GitCommand -GitArgs @("rebase", "--abort") -IgnoreError)
                    } else {
                        [void](Invoke-GitCommand -GitArgs @("merge", "--abort") -IgnoreError)
                    }
                    throw ("Integrating '$upstreamRef' failed (merge/rebase conflict or network error). " +
                        "Resolve it manually, then re-run the release. Details: $($_.Exception.Message)")
                }

                # HEAD moved: the tag must follow the NEW commit, not the pre-sync one.
                $newHead = (Invoke-GitCommand -GitArgs @("rev-parse", "HEAD")).Output.Trim()
                if ($newHead) {
                    $cleanTargetHash = $newHead
                    $shortTarget = if ($newHead.Length -gt 7) { $newHead.Substring(0, 7) } else { $newHead }
                }
                & $writeLog "✔ Integrated remote commit(s); HEAD is now $shortTarget (tag will be created here)." "Green"

                $behindRes2 = Invoke-GitCommand -GitArgs @("rev-list", "--count", "HEAD..$upstreamRef") -IgnoreError
                $behind2 = 0
                $behindRaw2 = (($behindRes2.Output -split '\r?\n') | Select-Object -First 1)
                [void][int]::TryParse(([string]$behindRaw2).Trim(), [ref]$behind2)
                if ($behind2 -gt 0) {
                    throw "Still $behind2 commit(s) behind '$upstreamRef' after integration — aborting before the tag is created."
                }
            } else {
                & $writeLog "✔ Local branch is up to date with '$upstreamRef'." "Green"
            }
        } else {
            & $writeLog "ℹ No upstream '$upstreamRef' found — skipping divergence check." "Cyan"
        }
    } elseif ($IsDryRun -and -not $isRetagMode -and $DoPush) {
        & $writeLog "[Dry-Run] Would fetch and merge '$targetRemote/$targetBranch' if the remote is ahead." "Yellow"
    }

    # Release notes used inside the annotated tag message (computed AFTER any integration)
    if ($isRetagMode) {
        $releaseNotesText = (Invoke-GitCommand -GitArgs @("log", "-n", "15", "--pretty=format:* %s (%h)", $cleanTargetHash) -IgnoreError).Output
    } else {
        $notesArgs = if ($gitSummary.LatestTag -and $gitSummary.LatestTag -ne "(none)") {
            @("log", "--pretty=format:* %s (%h)", "$($gitSummary.LatestTag)..HEAD")
        } else {
            @("log", "--pretty=format:* %s (%h)", "-n", "15")
        }
        $releaseNotesText = (Invoke-GitCommand -GitArgs $notesArgs -IgnoreError).Output
    }

    # Step 4: Git Tag (always annotated, always pinned to the resolved commit)
    & $writeLog "[4/5] Managing Git tag $tagName..." "Cyan"
    if ($DoTag) {
        $existingTagCheck = Invoke-GitCommand -GitArgs @("tag", "-l", $tagName) -IgnoreError
        $tagAlreadyExists = ($existingTagCheck.Output -split '\r?\n' | Where-Object { $_.Trim() -eq $tagName }).Count -gt 0

        if ($tagAlreadyExists -and -not $ForceTagOverwrite) {
            & $writeLog "⚠ Tag '$tagName' already exists (enable Force Tag Overwrite / -ForceTag to replace it)." "Yellow"
        } else {
            $notesForTag = if ($releaseNotesText) { "`n`nCommits in this release:`n$releaseNotesText" } else { "" }
            $targetLine = if ($isRetagMode) { "`n`nTarget commit: $cleanTargetHash (re-tag / rebuild trigger)." } else { "" }
            $fullTagMessage = "Release $tagName$targetLine$notesForTag"
            if (-not $IsDryRun) {
                $tmpFile = Join-Path $RootDir ".tmp_tag_msg.txt"
                try {
                    [System.IO.File]::WriteAllText($tmpFile, $fullTagMessage, $Utf8NoBom)
                    $tagArgs = @("tag", "-a")
                    if ($ForceTagOverwrite) { $tagArgs += "-f" }
                    $tagArgs += @($tagName, "-F", $tmpFile, $cleanTargetHash)
                    [void](Invoke-GitCommand -GitArgs $tagArgs)
                    & $writeLog "✔ $(if ($tagAlreadyExists) { 'Overwrote' } else { 'Created' }) annotated tag: $tagName -> $shortTarget" "Green"
                } finally {
                    if (Test-Path $tmpFile) { Remove-Item $tmpFile -Force -ErrorAction SilentlyContinue }
                }
            } else {
                $forceStr = if ($ForceTagOverwrite) { "-f " } else { "" }
                & $writeLog "[Dry-Run] Would run: git tag -a ${forceStr}$tagName -F <.tmp_tag_msg.txt> $cleanTargetHash" "Yellow"
            }
        }
    } else {
        & $writeLog "⚠ Skipping git tag creation (-NoTag specified)." "Yellow"
    }

    # Step 5: Git Push
    & $writeLog "[5/5] Pushing to remote '$targetRemote'..." "Cyan"
    if ($DoPush) {
        if ($isRetagMode) {
            & $writeLog "ℹ [Retag] Branch push skipped — only the tag ref is updated." "Yellow"
        } else {
            if (-not $IsDryRun) {
                $pushBranchArgs = @("push")
                if ($ForceGitPush) { $pushBranchArgs += "--force-with-lease" }
                $pushBranchArgs += @($targetRemote, $targetBranch)
                $pushBranchRes = Invoke-GitCommand -GitArgs $pushBranchArgs -IgnoreError
                if (-not $pushBranchRes.Success) {
                    $pushText = [string]$pushBranchRes.Output
                    if ($pushText -match '(non-fast-forward|\[rejected\]|fetch first|behind its remote)') {
                        throw ("git push $targetRemote $targetBranch was rejected (non-fast-forward): the remote moved ahead during this release.`n" +
                            "Recovery:`n" +
                            "  1) git fetch $targetRemote`n" +
                            "  2) git pull --no-rebase --no-edit $targetRemote $targetBranch   (or enable 'Pull --rebase Before Push')`n" +
                            "  3) re-run the release.`n" +
                            "Note: tag '$tagName' exists locally on $shortTarget but was NOT pushed.")
                    }
                    throw "git push $targetRemote $targetBranch failed (exit $($pushBranchRes.ExitCode)):`n$pushText"
                }
                & $writeLog "✔ Pushed branch '$targetBranch' to '$targetRemote'." "Green"
            } else {
                $fBranch = if ($ForceGitPush) { "--force-with-lease " } else { "" }
                & $writeLog "[Dry-Run] Would run: git push ${fBranch}$targetRemote $targetBranch" "Yellow"
            }
        }

        # ---- Tag push: always a FRESH ref push so GitHub Actions re-runs ----
        if ($DoTag) {
            if (-not $IsDryRun) {
                if ($ForceTagOverwrite) {
                    # 1) Remove the remote tag first (ignore "remote ref does not exist")
                    [void](Invoke-GitCommand -GitArgs @("push", $targetRemote, "--delete", $tagName) -IgnoreError)
                    & $writeLog "✔ Deleted remote tag '$tagName' (if it existed) — a brand-new push will re-trigger GitHub Actions." "Green"
                }
                # 2) Push the brand-new tag ref
                $pushTagArgs = @("push")
                if ($ForceGitPush -and -not $ForceTagOverwrite) { $pushTagArgs += "--force" }
                $pushTagArgs += @($targetRemote, "refs/tags/$tagName")
                $pushTagRes = Invoke-GitCommand -GitArgs $pushTagArgs -IgnoreError
                if (-not $pushTagRes.Success) {
                    throw ("Pushing tag '$tagName' to '$targetRemote' was rejected:`n$($pushTagRes.Output)`n" +
                        "If the remote tag already exists with different history, enable Force Tag Overwrite (-ForceTag) to delete and re-push it.")
                }
                & $writeLog "✔ Pushed tag '$tagName' to '$targetRemote' via refs/tags/$tagName." "Green"
            } else {
                if ($ForceTagOverwrite) {
                    & $writeLog "[Dry-Run] Would run: git push $targetRemote --delete $tagName" "Yellow"
                }
                $fTag = if ($ForceGitPush -and -not $ForceTagOverwrite) { "--force " } else { "" }
                & $writeLog "[Dry-Run] Would run: git push ${fTag}$targetRemote refs/tags/$tagName" "Yellow"
            }
        }
    } else {
        & $writeLog "⚠ Skipping remote push (-NoPush specified)." "Yellow"
    }

    & $writeLog "============================================================" "Green"
    & $writeLog "🎉 Release Workflow Complete for $tagName!" "Green"
    if ($isRetagMode) {
        & $writeLog "   Tag '$tagName' now points at $shortTarget; GitHub Actions will rebuild artifacts." "Green"
    }
    & $writeLog "============================================================" "Green"
    return $verResult
}

function Remove-ProjectGitTag {
    param (
        [string]$TagToRemove,
        [string]$RemoteName = "origin",
        [bool]$RemoveFromRemote = $true,
        [bool]$DeleteWebRelease = $true,
        [bool]$IsDryRun = $false,
        [scriptblock]$Logger = $null
    )
    $writeLog = {
        param([string]$Msg, [string]$Color = "White")
        if ($Logger) { & $Logger $Msg $Color }
        else { Write-Host $Msg -ForegroundColor $Color }
    }
    $cleanTag = $TagToRemove.Trim()
    if (-not $cleanTag) { throw "Tag name is required." }

    $localDeleted = $false
    $remoteDeleted = $false
    $webDeleted = $false

    if ($IsDryRun) {
        & $writeLog "[Dry-Run] Would run: git tag -d $cleanTag" "Yellow"
        if ($RemoveFromRemote) {
            & $writeLog "[Dry-Run] Would run: git push $RemoteName --delete $cleanTag" "Yellow"
        }
        if ($DeleteWebRelease) {
            & $writeLog "[Dry-Run] Would run: gh release delete $cleanTag --yes (when gh CLI is installed)" "Yellow"
        }
        return [PSCustomObject]@{
            Tag           = $cleanTag
            LocalDeleted  = $false
            RemoteDeleted = $false
            WebDeleted    = $false
            DryRun        = $true
        }
    }

    # 1. Local tag
    $localCheck = Invoke-GitCommand -GitArgs @("tag", "-l", $cleanTag) -IgnoreError
    $hasLocal = @($localCheck.Output -split '\r?\n' | Where-Object { $_.Trim() -eq $cleanTag }).Count -gt 0
    if ($hasLocal) {
        $delRes = Invoke-GitCommand -GitArgs @("tag", "-d", $cleanTag) -IgnoreError
        if ($delRes.Success) {
            $localDeleted = $true
            & $writeLog "✔ Deleted local tag '$cleanTag'." "Green"
        } else {
            & $writeLog "⚠ Could not delete local tag '$cleanTag': $($delRes.Output)" "Yellow"
        }
    } else {
        & $writeLog "ℹ Local tag '$cleanTag' does not exist (skipped)." "Cyan"
    }

    # 2. Remote tag
    if ($RemoveFromRemote) {
        $remoteDel = Invoke-GitCommand -GitArgs @("push", $RemoteName, "--delete", $cleanTag) -IgnoreError
        if ($remoteDel.Success) {
            $remoteDeleted = $true
            & $writeLog "✔ Deleted remote tag '$cleanTag' on '$RemoteName'." "Green"
        } else {
            & $writeLog "ℹ Remote tag '$cleanTag' was not present on '$RemoteName' (or deletion was rejected)." "Cyan"
        }
    }

    # 3. GitHub Release / Draft cleanup
    if ($DeleteWebRelease) {
        $ghCommand = Get-Command gh -ErrorAction SilentlyContinue
        if ($ghCommand) {
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = "Continue"
            try {
                $ghOutput = & gh release delete $cleanTag --yes 2>&1
                $ghExit = $LASTEXITCODE
            } catch {
                $ghOutput = $_.Exception.Message
                $ghExit = 1
            } finally {
                $ErrorActionPreference = $prevEap
            }
            if ($ghExit -eq 0) {
                $webDeleted = $true
                & $writeLog "✔ Deleted GitHub Release '$cleanTag' via gh CLI." "Green"
            } else {
                $ghText = ($ghOutput | ForEach-Object { "$_" }) -join " "
                & $writeLog "ℹ gh release delete '$cleanTag' returned no deletion ($ghText). The Release may not exist." "Cyan"
            }
        } else {
            $repoUrl = Get-RemoteWebUrl -RemoteName $RemoteName
            $releasesHint = if ($repoUrl) { "$repoUrl/releases" } else { "https://github.com/<owner>/<repo>/releases" }
            & $writeLog "ℹ gh CLI not found — delete the leftover Release/Draft for '$cleanTag' manually at $releasesHint" "Yellow"
        }
    }

    return [PSCustomObject]@{
        Tag           = $cleanTag
        LocalDeleted  = $localDeleted
        RemoteDeleted = $remoteDeleted
        WebDeleted    = $webDeleted
        DryRun        = $false
    }
}

# ============================================================================
# 4. Desktop GUI (Windows Forms Dark Netflix Theme)
# ============================================================================
function Show-ReleaseGui {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()

    $bgDark       = [System.Drawing.Color]::FromArgb(18, 18, 22)
    $bgCard       = [System.Drawing.Color]::FromArgb(28, 28, 35)
    $bgInput      = [System.Drawing.Color]::FromArgb(38, 38, 48)
    $fgWhite      = [System.Drawing.Color]::FromArgb(244, 244, 246)
    $fgMuted      = [System.Drawing.Color]::FromArgb(165, 165, 180)
    $accentRed    = [System.Drawing.Color]::FromArgb(229, 9, 20)
    $accentGreen  = [System.Drawing.Color]::FromArgb(16, 185, 129)
    $accentAmber  = [System.Drawing.Color]::FromArgb(245, 158, 11)
    $accentBlue   = [System.Drawing.Color]::FromArgb(59, 130, 246)

    $fontTitle    = New-Object System.Drawing.Font("Segoe UI Semibold", 13, [System.Drawing.FontStyle]::Bold)
    $fontSection  = New-Object System.Drawing.Font("Segoe UI Semibold", 9.5, [System.Drawing.FontStyle]::Bold)
    $fontNormal   = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Regular)
    $fontMono     = New-Object System.Drawing.Font("Consolas", 9, [System.Drawing.FontStyle]::Regular)
    $fontBadge    = New-Object System.Drawing.Font("Consolas", 11, [System.Drawing.FontStyle]::Bold)

    $form = New-Object System.Windows.Forms.Form
    $form.Text = "AniFlix Release & Version Manager — Git Push & Tag UI"
    $form.Size = New-Object System.Drawing.Size(920, 880)
    $form.MinimumSize = New-Object System.Drawing.Size(880, 840)
    $form.StartPosition = "CenterScreen"
    $form.BackColor = $bgDark
    $form.ForeColor = $fgWhite
    $form.Font = $fontNormal

    # --- Top Header Banner ---
    $headerPanel = New-Object System.Windows.Forms.Panel
    $headerPanel.Location = New-Object System.Drawing.Point(16, 12)
    $headerPanel.Size = New-Object System.Drawing.Size(872, 64)
    $headerPanel.BackColor = $bgCard
    $form.Controls.Add($headerPanel)

    $lblTitle = New-Object System.Windows.Forms.Label
    $lblTitle.Text = "🎬 AniFlix Version & Git Release Center"
    $lblTitle.Font = $fontTitle
    $lblTitle.ForeColor = $fgWhite
    $lblTitle.Location = New-Object System.Drawing.Point(14, 10)
    $lblTitle.AutoSize = $true
    $headerPanel.Controls.Add($lblTitle)

    $lblRepoStatus = New-Object System.Windows.Forms.Label
    $lblRepoStatus.Text = "Loading repository state..."
    $lblRepoStatus.Font = $fontNormal
    $lblRepoStatus.ForeColor = $fgMuted
    $lblRepoStatus.Location = New-Object System.Drawing.Point(16, 36)
    $lblRepoStatus.AutoSize = $true
    $headerPanel.Controls.Add($lblRepoStatus)

    $lblVersionPreview = New-Object System.Windows.Forms.Label
    $lblVersionPreview.Text = "v0.0.0 -> v0.0.1"
    $lblVersionPreview.Font = $fontBadge
    $lblVersionPreview.ForeColor = $accentGreen
    $lblVersionPreview.Location = New-Object System.Drawing.Point(620, 18)
    $lblVersionPreview.Size = New-Object System.Drawing.Size(238, 28)
    $lblVersionPreview.TextAlign = "MiddleRight"
    $headerPanel.Controls.Add($lblVersionPreview)

    # --- Left Panel: Version Update Function ---
    $grpVersion = New-Object System.Windows.Forms.GroupBox
    $grpVersion.Text = " 1. Version Change & Bump Options "
    $grpVersion.Font = $fontSection
    $grpVersion.ForeColor = $fgWhite
    $grpVersion.BackColor = $bgCard
    $grpVersion.Location = New-Object System.Drawing.Point(16, 86)
    $grpVersion.Size = New-Object System.Drawing.Size(426, 250)
    $form.Controls.Add($grpVersion)

    $rbPatch = New-Object System.Windows.Forms.RadioButton
    $rbPatch.Text = "Patch (+0.0.1) — Bug fixes & minor tweaks"
    $rbPatch.Location = New-Object System.Drawing.Point(16, 26)
    $rbPatch.Size = New-Object System.Drawing.Size(390, 22)
    $rbPatch.Font = $fontNormal
    $rbPatch.Checked = $true
    $grpVersion.Controls.Add($rbPatch)

    $rbMinor = New-Object System.Windows.Forms.RadioButton
    $rbMinor.Text = "Minor (+0.1.0) — New features (backward-compatible)"
    $rbMinor.Location = New-Object System.Drawing.Point(16, 52)
    $rbMinor.Size = New-Object System.Drawing.Size(390, 22)
    $rbMinor.Font = $fontNormal
    $grpVersion.Controls.Add($rbMinor)

    $rbMajor = New-Object System.Windows.Forms.RadioButton
    $rbMajor.Text = "Major (+1.0.0) — Breaking changes / major release"
    $rbMajor.Location = New-Object System.Drawing.Point(16, 78)
    $rbMajor.Size = New-Object System.Drawing.Size(390, 22)
    $rbMajor.Font = $fontNormal
    $grpVersion.Controls.Add($rbMajor)

    $rbPrerelease = New-Object System.Windows.Forms.RadioButton
    $rbPrerelease.Text = "Pre-release (-beta / -rc / -alpha):"
    $rbPrerelease.Location = New-Object System.Drawing.Point(16, 104)
    $rbPrerelease.Size = New-Object System.Drawing.Size(235, 22)
    $rbPrerelease.Font = $fontNormal
    $grpVersion.Controls.Add($rbPrerelease)

    $cmbPreId = New-Object System.Windows.Forms.ComboBox
    $cmbPreId.Location = New-Object System.Drawing.Point(258, 103)
    $cmbPreId.Size = New-Object System.Drawing.Size(145, 24)
    $cmbPreId.DropDownStyle = "DropDownList"
    $cmbPreId.BackColor = $bgInput
    $cmbPreId.ForeColor = $fgWhite
    [void]$cmbPreId.Items.AddRange(@("beta", "rc", "alpha", "next"))
    $cmbPreId.SelectedIndex = 0
    $grpVersion.Controls.Add($cmbPreId)

    $rbKeep = New-Object System.Windows.Forms.RadioButton
    $rbKeep.Text = "Keep Current Version (no version bump)"
    $rbKeep.Location = New-Object System.Drawing.Point(16, 132)
    $rbKeep.Size = New-Object System.Drawing.Size(390, 22)
    $rbKeep.Font = $fontNormal
    $grpVersion.Controls.Add($rbKeep)

    $rbCustom = New-Object System.Windows.Forms.RadioButton
    $rbCustom.Text = "Custom SemVer:"
    $rbCustom.Location = New-Object System.Drawing.Point(16, 160)
    $rbCustom.Size = New-Object System.Drawing.Size(125, 22)
    $rbCustom.Font = $fontNormal
    $grpVersion.Controls.Add($rbCustom)

    $txtCustomVer = New-Object System.Windows.Forms.TextBox
    $txtCustomVer.Location = New-Object System.Drawing.Point(145, 159)
    $txtCustomVer.Size = New-Object System.Drawing.Size(185, 24)
    $txtCustomVer.BackColor = $bgInput
    $txtCustomVer.ForeColor = $fgWhite
    $txtCustomVer.Font = $fontMono
    $grpVersion.Controls.Add($txtCustomVer)

    $btnVerMinus = New-Object System.Windows.Forms.Button
    $btnVerMinus.Text = "-1"
    $btnVerMinus.Location = New-Object System.Drawing.Point(334, 158)
    $btnVerMinus.Size = New-Object System.Drawing.Size(36, 24)
    $btnVerMinus.BackColor = $bgInput
    $btnVerMinus.ForeColor = $fgWhite
    $btnVerMinus.FlatStyle = "Flat"
    $btnVerMinus.Font = $fontSection
    $grpVersion.Controls.Add($btnVerMinus)

    $btnVerPlus = New-Object System.Windows.Forms.Button
    $btnVerPlus.Text = "+1"
    $btnVerPlus.Location = New-Object System.Drawing.Point(374, 158)
    $btnVerPlus.Size = New-Object System.Drawing.Size(36, 24)
    $btnVerPlus.BackColor = $bgInput
    $btnVerPlus.ForeColor = $fgWhite
    $btnVerPlus.FlatStyle = "Flat"
    $btnVerPlus.Font = $fontSection
    $grpVersion.Controls.Add($btnVerPlus)

    $btnVersionOnly = New-Object System.Windows.Forms.Button
    $btnVersionOnly.Text = "⚡ Update Version Files Only (package.json / lock)"
    $btnVersionOnly.Location = New-Object System.Drawing.Point(16, 198)
    $btnVersionOnly.Size = New-Object System.Drawing.Size(387, 36)
    $btnVersionOnly.BackColor = $accentBlue
    $btnVersionOnly.ForeColor = $fgWhite
    $btnVersionOnly.FlatStyle = "Flat"
    $btnVersionOnly.Font = $fontSection
    $grpVersion.Controls.Add($btnVersionOnly)

    # --- Right Panel: Git, Tag & Release Options ---
    $grpOptions = New-Object System.Windows.Forms.GroupBox
    $grpOptions.Text = " 2. Commit, Tag & Push Options "
    $grpOptions.Font = $fontSection
    $grpOptions.ForeColor = $fgWhite
    $grpOptions.BackColor = $bgCard
    $grpOptions.Location = New-Object System.Drawing.Point(456, 86)
    $grpOptions.Size = New-Object System.Drawing.Size(432, 250)
    $form.Controls.Add($grpOptions)

    $lblMsg = New-Object System.Windows.Forms.Label
    $lblMsg.Text = "Commit Message:"
    $lblMsg.Location = New-Object System.Drawing.Point(14, 24)
    $lblMsg.Size = New-Object System.Drawing.Size(110, 20)
    $lblMsg.Font = $fontNormal
    $grpOptions.Controls.Add($lblMsg)

    $cmbPresetMsg = New-Object System.Windows.Forms.ComboBox
    $cmbPresetMsg.Location = New-Object System.Drawing.Point(126, 21)
    $cmbPresetMsg.Size = New-Object System.Drawing.Size(290, 24)
    $cmbPresetMsg.BackColor = $bgInput
    $cmbPresetMsg.ForeColor = $fgWhite
    $cmbPresetMsg.Font = $fontNormal
    [void]$cmbPresetMsg.Items.AddRange(@(
        "chore(release): {tag}",
        "feat(release): {tag} — new features & improvements",
        "fix(release): {tag} — bug fixes & stability",
        "build(release): {tag}"
    ))
    $cmbPresetMsg.SelectedIndex = 0
    $grpOptions.Controls.Add($cmbPresetMsg)

    $lblRemote = New-Object System.Windows.Forms.Label
    $lblRemote.Text = "Git Remote:"
    $lblRemote.Location = New-Object System.Drawing.Point(14, 54)
    $lblRemote.Size = New-Object System.Drawing.Size(110, 20)
    $lblRemote.Font = $fontNormal
    $grpOptions.Controls.Add($lblRemote)

    $cmbRemote = New-Object System.Windows.Forms.ComboBox
    $cmbRemote.Location = New-Object System.Drawing.Point(126, 51)
    $cmbRemote.Size = New-Object System.Drawing.Size(140, 24)
    $cmbRemote.DropDownStyle = "DropDownList"
    $cmbRemote.BackColor = $bgInput
    $cmbRemote.ForeColor = $fgWhite
    $grpOptions.Controls.Add($cmbRemote)

    # Checkboxes (2 columns)
    $chkCommit = New-Object System.Windows.Forms.CheckBox
    $chkCommit.Text = "Stage & Commit all changes"
    $chkCommit.Location = New-Object System.Drawing.Point(16, 86)
    $chkCommit.Size = New-Object System.Drawing.Size(200, 22)
    $chkCommit.Font = $fontNormal
    $chkCommit.Checked = $true
    $grpOptions.Controls.Add($chkCommit)

    $chkTag = New-Object System.Windows.Forms.CheckBox
    $chkTag.Text = "Create Annotated Git Tag"
    $chkTag.Location = New-Object System.Drawing.Point(224, 86)
    $chkTag.Size = New-Object System.Drawing.Size(195, 22)
    $chkTag.Font = $fontNormal
    $chkTag.Checked = $true
    $grpOptions.Controls.Add($chkTag)

    $chkPush = New-Object System.Windows.Forms.CheckBox
    $chkPush.Text = "Push Branch & Tag to Remote"
    $chkPush.Location = New-Object System.Drawing.Point(16, 114)
    $chkPush.Size = New-Object System.Drawing.Size(200, 22)
    $chkPush.Font = $fontNormal
    $chkPush.Checked = $true
    $grpOptions.Controls.Add($chkPush)

    $chkChangelog = New-Object System.Windows.Forms.CheckBox
    $chkChangelog.Text = "Update CHANGELOG.md"
    $chkChangelog.Location = New-Object System.Drawing.Point(224, 114)
    $chkChangelog.Size = New-Object System.Drawing.Size(195, 22)
    $chkChangelog.Font = $fontNormal
    $chkChangelog.Checked = $false
    $grpOptions.Controls.Add($chkChangelog)

    $chkForceTag = New-Object System.Windows.Forms.CheckBox
    $chkForceTag.Text = "Force Overwrite Tag (delete + re-push)"
    $chkForceTag.Location = New-Object System.Drawing.Point(16, 142)
    $chkForceTag.Size = New-Object System.Drawing.Size(210, 22)
    $chkForceTag.Font = $fontNormal
    $grpOptions.Controls.Add($chkForceTag)

    $chkForcePush = New-Object System.Windows.Forms.CheckBox
    $chkForcePush.Text = "Force Push (--force-with-lease)"
    $chkForcePush.Location = New-Object System.Drawing.Point(230, 142)
    $chkForcePush.Size = New-Object System.Drawing.Size(190, 22)
    $chkForcePush.Font = $fontNormal
    $grpOptions.Controls.Add($chkForcePush)

    $chkPullRebase = New-Object System.Windows.Forms.CheckBox
    $chkPullRebase.Text = "Pull --rebase Before Push"
    $chkPullRebase.Location = New-Object System.Drawing.Point(16, 170)
    $chkPullRebase.Size = New-Object System.Drawing.Size(200, 22)
    $chkPullRebase.Font = $fontNormal
    $grpOptions.Controls.Add($chkPullRebase)

    $chkBuildFirst = New-Object System.Windows.Forms.CheckBox
    $chkBuildFirst.Text = "Run Vite Build Before Commit"
    $chkBuildFirst.Location = New-Object System.Drawing.Point(224, 170)
    $chkBuildFirst.Size = New-Object System.Drawing.Size(195, 22)
    $chkBuildFirst.Font = $fontNormal
    $grpOptions.Controls.Add($chkBuildFirst)

    $chkDryRun = New-Object System.Windows.Forms.CheckBox
    $chkDryRun.Text = "Dry-Run Preview Mode (do not modify files or push)"
    $chkDryRun.Location = New-Object System.Drawing.Point(16, 202)
    $chkDryRun.Size = New-Object System.Drawing.Size(390, 24)
    $chkDryRun.Font = $fontSection
    $chkDryRun.ForeColor = $accentAmber
    $chkDryRun.Checked = [bool]$DryRun
    $grpOptions.Controls.Add($chkDryRun)

    # --- Target Commit & Existing Tags Manager (new) ---
    $grpTarget = New-Object System.Windows.Forms.GroupBox
    $grpTarget.Text = " 3. Target Commit & Existing Tag Manager (re-tag / rebuild) "
    $grpTarget.Font = $fontSection
    $grpTarget.ForeColor = $fgWhite
    $grpTarget.BackColor = $bgCard
    $grpTarget.Location = New-Object System.Drawing.Point(16, 344)
    $grpTarget.Size = New-Object System.Drawing.Size(872, 112)
    $form.Controls.Add($grpTarget)

    $lblTargetCommit = New-Object System.Windows.Forms.Label
    $lblTargetCommit.Text = "Target Commit:"
    $lblTargetCommit.Location = New-Object System.Drawing.Point(14, 26)
    $lblTargetCommit.Size = New-Object System.Drawing.Size(100, 20)
    $lblTargetCommit.Font = $fontNormal
    $grpTarget.Controls.Add($lblTargetCommit)

    $cmbTargetCommit = New-Object System.Windows.Forms.ComboBox
    $cmbTargetCommit.Location = New-Object System.Drawing.Point(116, 23)
    $cmbTargetCommit.Size = New-Object System.Drawing.Size(460, 24)
    $cmbTargetCommit.DropDownStyle = "DropDown"
    $cmbTargetCommit.BackColor = $bgInput
    $cmbTargetCommit.ForeColor = $fgWhite
    $cmbTargetCommit.Font = $fontMono
    [void]$cmbTargetCommit.Items.Add("(HEAD — Latest Commit)")
    $cmbTargetCommit.SelectedIndex = 0
    $grpTarget.Controls.Add($cmbTargetCommit)

    $btnQuickRetag = New-Object System.Windows.Forms.Button
    $btnQuickRetag.Text = "📌 補標舊 Commit 快速設定"
    $btnQuickRetag.Location = New-Object System.Drawing.Point(584, 22)
    $btnQuickRetag.Size = New-Object System.Drawing.Size(274, 26)
    $btnQuickRetag.BackColor = $accentBlue
    $btnQuickRetag.ForeColor = $fgWhite
    $btnQuickRetag.FlatStyle = "Flat"
    $btnQuickRetag.Font = $fontNormal
    $grpTarget.Controls.Add($btnQuickRetag)

    $lblExistingTags = New-Object System.Windows.Forms.Label
    $lblExistingTags.Text = "Existing Tags:"
    $lblExistingTags.Location = New-Object System.Drawing.Point(14, 62)
    $lblExistingTags.Size = New-Object System.Drawing.Size(100, 20)
    $lblExistingTags.Font = $fontNormal
    $grpTarget.Controls.Add($lblExistingTags)

    $cmbExistingTags = New-Object System.Windows.Forms.ComboBox
    $cmbExistingTags.Location = New-Object System.Drawing.Point(116, 59)
    $cmbExistingTags.Size = New-Object System.Drawing.Size(300, 24)
    $cmbExistingTags.DropDownStyle = "DropDownList"
    $cmbExistingTags.BackColor = $bgInput
    $cmbExistingTags.ForeColor = $fgWhite
    $cmbExistingTags.Font = $fontMono
    $grpTarget.Controls.Add($cmbExistingTags)

    $btnDeleteTag = New-Object System.Windows.Forms.Button
    $btnDeleteTag.Text = "🗑️ Delete"
    $btnDeleteTag.Location = New-Object System.Drawing.Point(424, 58)
    $btnDeleteTag.Size = New-Object System.Drawing.Size(148, 26)
    $btnDeleteTag.BackColor = $bgInput
    $btnDeleteTag.ForeColor = $fgWhite
    $btnDeleteTag.FlatStyle = "Flat"
    $btnDeleteTag.Font = $fontNormal
    $grpTarget.Controls.Add($btnDeleteTag)

    $btnRetagHere = New-Object System.Windows.Forms.Button
    $btnRetagHere.Text = "♻️ Re-tag Here"
    $btnRetagHere.Location = New-Object System.Drawing.Point(580, 58)
    $btnRetagHere.Size = New-Object System.Drawing.Size(148, 26)
    $btnRetagHere.BackColor = $accentGreen
    $btnRetagHere.ForeColor = [System.Drawing.Color]::Black
    $btnRetagHere.FlatStyle = "Flat"
    $btnRetagHere.Font = $fontNormal
    $grpTarget.Controls.Add($btnRetagHere)

    # --- Middle Panel: History / Changes / Release Notes Preview (tabbed) ---
    $grpPreview = New-Object System.Windows.Forms.GroupBox
    $grpPreview.Text = " 4. Commit History, Working Tree Changes & Auto-Generated Commit Notes "
    $grpPreview.Font = $fontSection
    $grpPreview.ForeColor = $fgWhite
    $grpPreview.BackColor = $bgCard
    $grpPreview.Location = New-Object System.Drawing.Point(16, 464)
    $grpPreview.Size = New-Object System.Drawing.Size(872, 145)
    $form.Controls.Add($grpPreview)

    $tabsPreview = New-Object System.Windows.Forms.TabControl
    $tabsPreview.Location = New-Object System.Drawing.Point(10, 18)
    $tabsPreview.Size = New-Object System.Drawing.Size(852, 120)
    $tabsPreview.Font = $fontNormal
    $grpPreview.Controls.Add($tabsPreview)

    $tabHistory = New-Object System.Windows.Forms.TabPage
    $tabHistory.Text = "📜 History (last 30)"
    $tabHistory.BackColor = $bgInput
    $tabHistory.ForeColor = $fgWhite
    $tabHistory.Padding = New-Object System.Windows.Forms.Padding(6)
    $tabsPreview.TabPages.Add($tabHistory)

    $txtHistoryPreview = New-Object System.Windows.Forms.TextBox
    $txtHistoryPreview.Multiline = $true
    $txtHistoryPreview.ReadOnly = $true
    $txtHistoryPreview.ScrollBars = "Vertical"
    $txtHistoryPreview.Dock = "Fill"
    $txtHistoryPreview.BorderStyle = "None"
    $txtHistoryPreview.BackColor = $bgInput
    $txtHistoryPreview.ForeColor = $fgWhite
    $txtHistoryPreview.Font = $fontMono
    $tabHistory.Controls.Add($txtHistoryPreview)

    $tabChanges = New-Object System.Windows.Forms.TabPage
    $tabChanges.Text = "📂 Working Tree"
    $tabChanges.BackColor = $bgInput
    $tabChanges.ForeColor = $fgWhite
    $tabChanges.Padding = New-Object System.Windows.Forms.Padding(6)
    $tabsPreview.TabPages.Add($tabChanges)

    $txtStatusPreview = New-Object System.Windows.Forms.TextBox
    $txtStatusPreview.Multiline = $true
    $txtStatusPreview.ReadOnly = $true
    $txtStatusPreview.ScrollBars = "Vertical"
    $txtStatusPreview.Dock = "Fill"
    $txtStatusPreview.BorderStyle = "None"
    $txtStatusPreview.BackColor = $bgInput
    $txtStatusPreview.ForeColor = $fgWhite
    $txtStatusPreview.Font = $fontMono
    $tabChanges.Controls.Add($txtStatusPreview)

    $tabNotes = New-Object System.Windows.Forms.TabPage
    $tabNotes.Text = "🏷️ Since Last Tag"
    $tabNotes.BackColor = $bgInput
    $tabNotes.ForeColor = $fgWhite
    $tabNotes.Padding = New-Object System.Windows.Forms.Padding(6)
    $tabsPreview.TabPages.Add($tabNotes)

    $txtNotesPreview = New-Object System.Windows.Forms.TextBox
    $txtNotesPreview.Multiline = $true
    $txtNotesPreview.ReadOnly = $true
    $txtNotesPreview.ScrollBars = "Vertical"
    $txtNotesPreview.Dock = "Fill"
    $txtNotesPreview.BorderStyle = "None"
    $txtNotesPreview.BackColor = $bgInput
    $txtNotesPreview.ForeColor = $fgWhite
    $txtNotesPreview.Font = $fontMono
    $tabNotes.Controls.Add($txtNotesPreview)

    # --- Bottom Panel: Live Output Log ---
    $grpLog = New-Object System.Windows.Forms.GroupBox
    $grpLog.Text = " 5. Live Execution Output "
    $grpLog.Font = $fontSection
    $grpLog.ForeColor = $fgWhite
    $grpLog.BackColor = $bgCard
    $grpLog.Location = New-Object System.Drawing.Point(16, 617)
    $grpLog.Size = New-Object System.Drawing.Size(872, 150)
    $form.Controls.Add($grpLog)

    $rtbLog = New-Object System.Windows.Forms.RichTextBox
    $rtbLog.ReadOnly = $true
    $rtbLog.Location = New-Object System.Drawing.Point(14, 22)
    $rtbLog.Size = New-Object System.Drawing.Size(844, 118)
    $rtbLog.BackColor = [System.Drawing.Color]::FromArgb(12, 12, 15)
    $rtbLog.ForeColor = $fgWhite
    $rtbLog.Font = $fontMono
    $rtbLog.BorderStyle = "None"
    $grpLog.Controls.Add($rtbLog)

    # --- Action Buttons Bar ---
    $btnRefresh = New-Object System.Windows.Forms.Button
    $btnRefresh.Text = "🔄 Fetch & Refresh"
    $btnRefresh.Location = New-Object System.Drawing.Point(16, 775)
    $btnRefresh.Size = New-Object System.Drawing.Size(150, 42)
    $btnRefresh.BackColor = $bgCard
    $btnRefresh.ForeColor = $fgWhite
    $btnRefresh.FlatStyle = "Flat"
    $btnRefresh.Font = $fontSection
    $form.Controls.Add($btnRefresh)

    $btnDryRunExec = New-Object System.Windows.Forms.Button
    $btnDryRunExec.Text = "🔍 Run Dry-Run Preview"
    $btnDryRunExec.Location = New-Object System.Drawing.Point(178, 775)
    $btnDryRunExec.Size = New-Object System.Drawing.Size(210, 42)
    $btnDryRunExec.BackColor = $accentAmber
    $btnDryRunExec.ForeColor = [System.Drawing.Color]::Black
    $btnDryRunExec.FlatStyle = "Flat"
    $btnDryRunExec.Font = $fontSection
    $form.Controls.Add($btnDryRunExec)

    $btnReleaseExec = New-Object System.Windows.Forms.Button
    $btnReleaseExec.Text = "🚀 Execute Release (Version + Commit + Tag + Push)"
    $btnReleaseExec.Location = New-Object System.Drawing.Point(400, 775)
    $btnReleaseExec.Size = New-Object System.Drawing.Size(488, 42)
    $btnReleaseExec.BackColor = $accentRed
    $btnReleaseExec.ForeColor = $fgWhite
    $btnReleaseExec.FlatStyle = "Flat"
    $btnReleaseExec.Font = $fontTitle
    $form.Controls.Add($btnReleaseExec)

    # --- Helper Functions for GUI State ---
    $appendGuiLog = {
        param([string]$Msg, [string]$ColorName = "White")
        $colorMap = @{
            "Green"   = [System.Drawing.Color]::FromArgb(52, 211, 153)
            "Yellow"  = [System.Drawing.Color]::FromArgb(251, 191, 36)
            "Red"     = [System.Drawing.Color]::FromArgb(248, 113, 113)
            "Cyan"    = [System.Drawing.Color]::FromArgb(56, 189, 248)
            "Magenta" = [System.Drawing.Color]::FromArgb(232, 121, 249)
            "White"   = $fgWhite
        }
        $c = if ($colorMap.ContainsKey($ColorName)) { $colorMap[$ColorName] } else { $fgWhite }
        $rtbLog.SelectionStart = $rtbLog.TextLength
        $rtbLog.SelectionLength = 0
        $rtbLog.SelectionColor = $c
        $rtbLog.AppendText("[$(Get-Date -Format 'HH:mm:ss')] $Msg`r`n")
        $rtbLog.ScrollToCaret()
        [System.Windows.Forms.Application]::DoEvents()
    }

    $getSelectedBumpMode = {
        if ($rbPatch.Checked) { return "patch" }
        if ($rbMinor.Checked) { return "minor" }
        if ($rbMajor.Checked) { return "major" }
        if ($rbPrerelease.Checked) { return "prerelease" }
        if ($rbCustom.Checked) { return "custom" }
        return "keep"
    }

    $script:currentGitState = $null
    $script:targetHashList = @("")
    $script:suppressCommitAutoSet = $false

    $updatePreviewLabels = {
        try {
            $curVer = if ($script:currentGitState) { $script:currentGitState.CurrentVersion } else { Get-CurrentProjectVersion }
            $mode = & $getSelectedBumpMode
            $calcVer = Get-CalculatedVersion -CurrentVersion $curVer -Mode $mode -CustomVersion $txtCustomVer.Text -PreReleaseId $cmbPreId.SelectedItem
            $lblVersionPreview.Text = "v$curVer  ➔  v$calcVer"
        } catch {
            $lblVersionPreview.Text = "Invalid SemVer"
        }
    }

    $getTargetCommitForRun = {
        $idx = $cmbTargetCommit.SelectedIndex
        if ($idx -gt 0 -and $idx -lt $script:targetHashList.Count) {
            return [string]$script:targetHashList[$idx]
        }
        $typed = $cmbTargetCommit.Text.Trim()
        if (-not $typed -or $typed -like "(HEAD*") { return "HEAD" }
        $firstToken = ($typed -split '\s+')[0]
        if ($firstToken -match '^[0-9a-fA-F]{4,40}$') { return $firstToken }
        return "HEAD"
    }

    $refreshTargetLists = {
        $script:suppressCommitAutoSet = $true
        try {
            $s = $script:currentGitState

            $cmbTargetCommit.Items.Clear()
            $script:targetHashList = @("")
            [void]$cmbTargetCommit.Items.Add("(HEAD — Latest Commit)")
            if ($s -and $s.RecentCommits) {
                foreach ($c in @($s.RecentCommits | Select-Object -First 30)) {
                    $tagText = if ($c.Tag) { "[$($c.Tag)]" } else { "[⚠️ NO TAG]" }
                    $subj = [string]$c.Subject
                    if ($subj.Length -gt 56) { $subj = $subj.Substring(0, 53) + "..." }
                    [void]$cmbTargetCommit.Items.Add(("{0}  {1}  {2}" -f $c.Hash, $tagText, $subj))
                    $script:targetHashList += [string]$c.Hash
                }
            }
            if ($cmbTargetCommit.Items.Count -gt 0) { $cmbTargetCommit.SelectedIndex = 0 }

            $prevTag = $cmbExistingTags.SelectedItem
            $cmbExistingTags.Items.Clear()
            if ($s -and $s.Tags) {
                foreach ($t in @($s.Tags | Select-Object -First 30)) {
                    [void]$cmbExistingTags.Items.Add([string]$t)
                }
            }
            if ($prevTag -and $cmbExistingTags.Items.Contains($prevTag)) {
                $cmbExistingTags.SelectedItem = $prevTag
            } elseif ($cmbExistingTags.Items.Count -gt 0) {
                $cmbExistingTags.SelectedIndex = 0
            }
        } finally {
            $script:suppressCommitAutoSet = $false
        }
    }

    $refreshRepoInfo = {
        $script:currentGitState = Get-GitStatusSummary
        $s = $script:currentGitState
        $lblRepoStatus.Text = "Branch: $($s.Branch)   |   Latest Tag: $($s.LatestTag)   |   Modified Files: $($s.ChangedCount)"
        $txtHistoryPreview.Text = "=== Recent History (last 30 commits) ===" + "`r`n" +
            "hash | date | tag | message" + "`r`n" +
            $(if ($s.HistoryText) { $s.HistoryText } else { "(No commits found)" })
        $txtStatusPreview.Text = "=== Modified / Untracked Files ($($s.ChangedCount)) ===`r`n" + $s.StatusText
        $txtNotesPreview.Text = "=== Commits Since $($s.LatestTag) ===`r`n" + $(if ($s.CommitNotes) { $s.CommitNotes } else { "(No new commits since last tag)" })
        & $refreshTargetLists
        $prevRemote = $cmbRemote.SelectedItem
        $cmbRemote.Items.Clear()
        foreach ($r in $s.Remotes) { [void]$cmbRemote.Items.Add($r) }
        if ($prevRemote -and $cmbRemote.Items.Contains($prevRemote)) {
            $cmbRemote.SelectedItem = $prevRemote
        } elseif ($cmbRemote.Items.Count -gt 0) {
            $cmbRemote.SelectedIndex = 0
        }
        & $updatePreviewLabels
    }

    $syncAndRefresh = {
        try {
            [void](Sync-GitRemoteState -Logger $appendGuiLog)
        } catch {
            & $appendGuiLog "⚠ Fetch skipped: $($_.Exception.Message)" "Yellow"
        }
        & $refreshRepoInfo
    }

    $applyRetagPreset = {
        $rbCustom.Checked = $true
        $chkCommit.Checked = $false
        $chkTag.Checked = $true
        $chkPush.Checked = $true
        & $updatePreviewLabels
    }

    $adjustCustomVersion = {
        param([int]$Delta)
        $base = $txtCustomVer.Text.Trim()
        if (-not $base) { $base = Get-CurrentProjectVersion }
        $base = ($base -replace '^v', '')
        if ($base -notmatch '^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') {
            $cur = Get-CurrentProjectVersion
            if ($cur -notmatch '^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') { return }
            $curMaj = [int]$Matches[1]; $curMin = [int]$Matches[2]; $curPat = [int]$Matches[3]
            $suffix = ""
            if ($Matches[4]) { $suffix += $Matches[4] }
            if ($Matches[5]) { $suffix += $Matches[5] }
            $txtCustomVer.Text = "$curMaj.$curMin.$([Math]::Max(0, $curPat + $Delta))$suffix"
        } else {
            $maj = [int]$Matches[1]; $min = [int]$Matches[2]; $pat = [int]$Matches[3]
            $suffix = ""
            if ($Matches[4]) { $suffix += $Matches[4] }
            if ($Matches[5]) { $suffix += $Matches[5] }
            $txtCustomVer.Text = "$maj.$min.$([Math]::Max(0, $pat + $Delta))$suffix"
        }
        $rbCustom.Checked = $true
        & $updatePreviewLabels
    }

    # Wire up events
    foreach ($rb in @($rbPatch, $rbMinor, $rbMajor, $rbPrerelease, $rbKeep, $rbCustom)) {
        $rb.Add_CheckedChanged($updatePreviewLabels)
    }
    $cmbPreId.Add_SelectedIndexChanged($updatePreviewLabels)
    $txtCustomVer.Add_TextChanged({
        if ($txtCustomVer.Text.Trim()) { $rbCustom.Checked = $true }
        & $updatePreviewLabels
    })

    $cmbTargetCommit.Add_SelectedIndexChanged({
        if ($script:suppressCommitAutoSet) { return }
        if ($cmbTargetCommit.SelectedIndex -gt 0) {
            & $applyRetagPreset
            $picked = if ($cmbTargetCommit.SelectedIndex -lt $script:targetHashList.Count) { $script:targetHashList[$cmbTargetCommit.SelectedIndex] } else { "?" }
            & $appendGuiLog "🎯 Target commit selected: $picked — Custom SemVer preset, Stage & Commit off, Tag + Push on." "Cyan"
        }
    })

    $cmbTargetCommit.Add_TextChanged({
        if ($script:suppressCommitAutoSet) { return }
        $typed = $cmbTargetCommit.Text.Trim()
        if (-not $typed -or $typed -like "(HEAD*") { return }
        $chkCommit.Checked = $false
        $rbCustom.Checked = $true
    })

    $btnQuickRetag.Add_Click({
        & $applyRetagPreset
        $cmbTargetCommit.DroppedDown = $true
        & $appendGuiLog "📌 Quick setup: pick the commit below, confirm the SemVer, then Execute Release (no HEAD changes, tag only)." "Cyan"
    })

    $btnVerMinus.Add_Click({ & $adjustCustomVersion -1 })
    $btnVerPlus.Add_Click({ & $adjustCustomVersion 1 })

    $btnRefresh.Add_Click({
        & $syncAndRefresh
        & $appendGuiLog "Fetched all remotes (prune + prune-tags) and refreshed git/version info." "Cyan"
    })

    $btnVersionOnly.Add_Click({
        try {
            $rtbLog.Clear()
            $mode = & $getSelectedBumpMode
            [void](Update-ProjectVersion `
                -VersionOrBump $mode `
                -CustomVersion $txtCustomVer.Text `
                -PreReleaseId $cmbPreId.SelectedItem `
                -UpdateChangelog:$chkChangelog.Checked `
                -DryRun:$chkDryRun.Checked `
                -Logger $appendGuiLog)
            & $refreshRepoInfo
        } catch {
            & $appendGuiLog "✖ Error: $($_.Exception.Message)" "Red"
            [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, "Version Update Error", "OK", "Error") | Out-Null
        }
    })

    $getSelectedRemote = {
        if ($cmbRemote.SelectedItem) { return [string]$cmbRemote.SelectedItem }
        return "origin"
    }

    $btnDeleteTag.Add_Click({
        $tag = $cmbExistingTags.SelectedItem
        if (-not $tag) {
            & $appendGuiLog "⚠ No tag selected — click '🔄 Fetch & Refresh' first." "Yellow"
            return
        }
        $tagText = [string]$tag
        $remoteName = & $getSelectedRemote
        $answer = [System.Windows.Forms.MessageBox]::Show(
            "Delete tag '$tagText' locally, on remote '$remoteName', and its GitHub Release?",
            "Confirm Tag Deletion", "YesNo", "Warning")
        if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) { return }
        try {
            Remove-ProjectGitTag `
                -TagToRemove $tagText `
                -RemoteName $remoteName `
                -RemoveFromRemote $true `
                -DeleteWebRelease $true `
                -IsDryRun $chkDryRun.Checked `
                -Logger $appendGuiLog
            & $refreshRepoInfo
        } catch {
            & $appendGuiLog "✖ Error deleting tag: $($_.Exception.Message)" "Red"
            [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, "Delete Tag Failed", "OK", "Error") | Out-Null
        }
    })

    $btnRetagHere.Add_Click({
        $tag = $cmbExistingTags.SelectedItem
        if (-not $tag) {
            & $appendGuiLog "⚠ No tag selected — click '🔄 Fetch & Refresh' first." "Yellow"
            return
        }
        $tagText = [string]$tag
        $remoteName = & $getSelectedRemote
        $targetHash = & $getTargetCommitForRun
        $targetLabel = if ($targetHash -eq "HEAD") { "HEAD (latest commit)" } else { $targetHash }
        $answer = [System.Windows.Forms.MessageBox]::Show(
            "Delete '$tagText' (local, remote, GitHub Release) and re-create it at '$targetLabel', then push refs/tags/$tagText to trigger a fresh build?",
            "Confirm Re-tag", "YesNo", "Warning")
        if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) { return }
        try {
            $versionFromTag = ($tagText -replace '^v', '')
            [void](Remove-ProjectGitTag `
                -TagToRemove $tagText `
                -RemoteName $remoteName `
                -RemoveFromRemote $true `
                -DeleteWebRelease $true `
                -IsDryRun $chkDryRun.Checked `
                -Logger $appendGuiLog)
            [void](Invoke-GitReleaseWorkflow `
                -VersionMode "custom" `
                -CustomVersion $versionFromTag `
                -PreReleaseId $cmbPreId.SelectedItem `
                -RemoteName $remoteName `
                -DoCommit $false `
                -DoTag $true `
                -DoPush $true `
                -ForceTagOverwrite $true `
                -DoPullRebase $false `
                -DoUpdateChangelog $false `
                -OnlyUpdateVersion $false `
                -DoBuildFirst $false `
                -IsDryRun $chkDryRun.Checked `
                -TargetCommitHash $targetHash `
                -DoFetchFirst $false `
                -Logger $appendGuiLog)
            & $refreshRepoInfo
        } catch {
            & $appendGuiLog "✖ Re-tag failed: $($_.Exception.Message)" "Red"
            [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, "Re-tag Failed", "OK", "Error") | Out-Null
        }
    })

    $runWorkflowFromGui = {
        param([bool]$ForceDryRun)
        try {
            $btnReleaseExec.Enabled = $false
            $btnDryRunExec.Enabled = $false
            $rtbLog.Clear()
            $mode = & $getSelectedBumpMode
            $targetHash = & $getTargetCommitForRun
            [void](Invoke-GitReleaseWorkflow `
                -VersionMode $mode `
                -CustomVersion $txtCustomVer.Text `
                -PreReleaseId $cmbPreId.SelectedItem `
                -CommitMessage $cmbPresetMsg.Text `
                -RemoteName (& $getSelectedRemote) `
                -DoCommit $chkCommit.Checked `
                -DoTag $chkTag.Checked `
                -DoPush $chkPush.Checked `
                -ForceTagOverwrite $chkForceTag.Checked `
                -ForceGitPush $chkForcePush.Checked `
                -DoPullRebase $chkPullRebase.Checked `
                -DoUpdateChangelog $chkChangelog.Checked `
                -DoBuildFirst $chkBuildFirst.Checked `
                -IsDryRun ($ForceDryRun -or $chkDryRun.Checked) `
                -TargetCommitHash $targetHash `
                -DoFetchFirst $false `
                -Logger $appendGuiLog)
            & $refreshRepoInfo
        } catch {
            & $appendGuiLog "✖ Release Error: $($_.Exception.Message)" "Red"
            [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, "Release Failed", "OK", "Error") | Out-Null
        } finally {
            $btnReleaseExec.Enabled = $true
            $btnDryRunExec.Enabled = $true
        }
    }

    $btnDryRunExec.Add_Click({ & $runWorkflowFromGui $true })
    $btnReleaseExec.Add_Click({ & $runWorkflowFromGui $false })

    # Initial load: sync remotes first, then paint the repository state
    & $syncAndRefresh
    & $appendGuiLog "Ready. Fetch & Refresh keeps tags in sync; use '📌 補標舊 Commit 快速設定' to re-tag an old commit." "Cyan"

    [void]$form.ShowDialog()
}

# ============================================================================
# 5. Interactive Terminal TUI Menu (-Tui or Fallback)
# ============================================================================
function Show-ReleaseTui {
    $bumpMode = if ($BumpType) { $BumpType } elseif ($Version) { $Version } else { "patch" }
    $customVer = ""
    $preIdVal = if ($PreId) { $PreId } else { "beta" }
    $commitMsg = $Message
    $tuiTargetHash = ""
    $optCommit = -not $NoCommit
    $optTag = -not $NoTag
    $optPush = -not $NoPush
    $optForceTag = [bool]$ForceTag
    $optForcePush = [bool]$ForcePush
    $optPullRebase = [bool]$PullRebase
    $optChangelog = [bool]$UpdateChangelog
    $optBuild = [bool]$BuildFirst
    $optDryRun = [bool]$DryRun

    while ($true) {
        $summary = Get-GitStatusSummary
        $targetVer = Get-CalculatedVersion -CurrentVersion $summary.CurrentVersion -Mode $bumpMode -CustomVersion $customVer -PreReleaseId $preIdVal
        $targetCommitLabel = if ($tuiTargetHash) { $tuiTargetHash } else { "HEAD (latest commit)" }

        Write-Host "`n============================================================" -ForegroundColor Magenta
        Write-Host "  🎬 AniFlix Interactive Release & Version Manager (TUI)" -ForegroundColor Cyan
        Write-Host "============================================================" -ForegroundColor Magenta
        Write-Host "  Branch:         $($summary.Branch) (Remote: $Remote)" -ForegroundColor White
        Write-Host "  Latest Tag:     $($summary.LatestTag) | Dirty Files: $($summary.ChangedCount)" -ForegroundColor Gray
        Write-Host "  Target Commit:  $targetCommitLabel" -ForegroundColor Gray
        Write-Host "  Version Change: " -NoNewline
        Write-Host "v$($summary.CurrentVersion)  ➔  v$targetVer ($bumpMode)" -ForegroundColor Green
        Write-Host "------------------------------------------------------------" -ForegroundColor DarkGray
        Write-Host "  [1] Bump Mode:  Patch (+0.0.1)     [2] Minor (+0.1.0)     [3] Major (+1.0.0)"
        Write-Host "  [4] Pre-release (-$preIdVal.N)         [5] Keep Current       [6] Enter Custom SemVer"
        Write-Host "  [V] ⚡ Update Version Files Only (package.json / lock / changelog)" -ForegroundColor Cyan
        Write-Host "------------------------------------------------------------" -ForegroundColor DarkGray
        Write-Host "  [E] 🔄 Fetch & Prune   [H] 🎯 Pick target commit (last 15)   [X] 🏷️ Manage existing tags" -ForegroundColor Cyan
        Write-Host "------------------------------------------------------------" -ForegroundColor DarkGray
        Write-Host "  [C] Commit Changes: $(if ($optCommit) {'[ON] '} else {'[OFF]'})   [T] Create Git Tag:  $(if ($optTag) {'[ON] '} else {'[OFF]'})"
        Write-Host "  [P] Push to Remote: $(if ($optPush) {'[ON] '} else {'[OFF]'})   [L] Update CHANGELOG: $(if ($optChangelog) {'[ON] '} else {'[OFF]'})"
        Write-Host "  [F] Force Tag (-f): $(if ($optForceTag) {'[ON] '} else {'[OFF]'})   [W] Force Push:      $(if ($optForcePush) {'[ON] '} else {'[OFF]'})"
        Write-Host "  [B] Vite Build 1st: $(if ($optBuild) {'[ON] '} else {'[OFF]'})   [D] Dry-Run Mode:    $(if ($optDryRun) {'[ON] '} else {'[OFF]'})"
        Write-Host "  [M] Custom Commit Message: $(if ($commitMsg) { $commitMsg } else { '(auto: chore(release): v' + $targetVer + ')' })"
        Write-Host "------------------------------------------------------------" -ForegroundColor DarkGray
        Write-Host "  [R] 🚀 Execute Full Release Now    [Q] Quit" -ForegroundColor Yellow
        Write-Host "============================================================" -ForegroundColor Magenta

        $choice = (Read-Host "Select an option").Trim().ToUpper()
        switch ($choice) {
            "1" { $bumpMode = "patch" }
            "2" { $bumpMode = "minor" }
            "3" { $bumpMode = "major" }
            "4" {
                $bumpMode = "prerelease"
                $newPre = (Read-Host "Enter pre-release tag (beta/rc/alpha/next) [default: $preIdVal]").Trim()
                if ($newPre) { $preIdVal = $newPre }
            }
            "5" { $bumpMode = "keep" }
            "6" {
                $entered = (Read-Host "Enter explicit SemVer (e.g. 2.8.0 or 3.0.0-rc.1)").Trim()
                if ($entered) { $bumpMode = "custom"; $customVer = $entered }
            }
            "V" {
                [void](Update-ProjectVersion -VersionOrBump $bumpMode -CustomVersion $customVer -PreReleaseId $preIdVal -UpdateChangelog:$optChangelog -DryRun:$optDryRun)
                Read-Host "`nPress Enter to continue..."
            }
            "E" {
                [void](Sync-GitRemoteState)
                Read-Host "`nPress Enter to continue..."
            }
            "H" {
                $recent = @($summary.RecentCommits | Select-Object -First 15)
                if ($recent.Count -eq 0) {
                    Write-Host "No commits found in this repository." -ForegroundColor Yellow
                } else {
                    Write-Host "`n  Recent commits (newest first):" -ForegroundColor Cyan
                    $num = 0
                    foreach ($c in $recent) {
                        $num++
                        $tagText = if ($c.Tag) { "[$($c.Tag)]" } else { "[⚠️ NO TAG]" }
                        Write-Host ("  [{0,2}] {1}  {2}  {3}  {4}" -f $num, $c.Hash, $c.Date, $tagText, $c.Subject)
                    }
                    $pick = (Read-Host "`nSelect commit number to tag (Enter to cancel)").Trim()
                    $pickInt = 0
                    if ($pick -and [int]::TryParse($pick, [ref]$pickInt) -and $pickInt -ge 1 -and $pickInt -le $recent.Count) {
                        $chosen = $recent[$pickInt - 1]
                        $tuiTargetHash = [string]$chosen.Hash
                        $optCommit = $false
                        $optTag = $true
                        $optPush = $true
                        $defaultVer = if ($chosen.Tag) { [string]$chosen.Tag -replace '^v', '' } else { $summary.CurrentVersion }
                        $enteredVer = (Read-Host "Enter SemVer for this tag [default: $defaultVer]").Trim()
                        $bumpMode = "custom"
                        $customVer = if ($enteredVer) { $enteredVer } else { $defaultVer }
                        Write-Host "✔ Target commit set to $tuiTargetHash — Stage & Commit OFF, Tag & Push ON." -ForegroundColor Green
                    } elseif ($pick) {
                        Write-Host "Invalid selection." -ForegroundColor Yellow
                    }
                }
                Read-Host "`nPress Enter to continue..."
            }
            "X" {
                $tagList = @($summary.Tags | Select-Object -First 15)
                if ($tagList.Count -eq 0) {
                    Write-Host "No tags found in this repository." -ForegroundColor Yellow
                } else {
                    Write-Host "`n  Existing tags (newest first):" -ForegroundColor Cyan
                    $num = 0
                    foreach ($t in $tagList) {
                        $num++
                        $commitRes = Invoke-GitCommand -GitArgs @("rev-list", "-n", "1", [string]$t) -IgnoreError
                        $commitText = [string]$commitRes.Output
                        $commitShort = if ($commitText.Length -gt 7) { $commitText.Substring(0, 7) } else { $commitText }
                        Write-Host ("  [{0,2}] {1}  ->  {2}" -f $num, $t, $commitShort)
                    }
                    $pick = (Read-Host "`nSelect tag number (Enter to cancel)").Trim()
                    $pickInt = 0
                    if ($pick -and [int]::TryParse($pick, [ref]$pickInt) -and $pickInt -ge 1 -and $pickInt -le $tagList.Count) {
                        $chosenTag = [string]$tagList[$pickInt - 1]
                        $actionLabel = if ($tuiTargetHash) { $tuiTargetHash } else { "HEAD" }
                        $action = (Read-Host "`n[1] Delete tag (local + remote + web release)   [2] Re-tag here at $actionLabel   (Enter to cancel)").Trim()
                        if ($action -eq "1") {
                            [void](Remove-ProjectGitTag -TagToRemove $chosenTag -RemoteName $Remote -RemoveFromRemote $true -DeleteWebRelease $true -IsDryRun $optDryRun)
                        } elseif ($action -eq "2") {
                            $confirm = (Read-Host "Delete '$chosenTag' and re-create it at $actionLabel, then push refs/tags/$chosenTag to rebuild artifacts? (y/N)").Trim()
                            if ($confirm -match '^(y|yes)$') {
                                [void](Remove-ProjectGitTag -TagToRemove $chosenTag -RemoteName $Remote -RemoveFromRemote $true -DeleteWebRelease $true -IsDryRun $optDryRun)
                                [void](Invoke-GitReleaseWorkflow `
                                    -VersionMode "custom" `
                                    -CustomVersion ($chosenTag -replace '^v', '') `
                                    -PreReleaseId $preIdVal `
                                    -RemoteName $Remote `
                                    -DoCommit $false `
                                    -DoTag $true `
                                    -DoPush $true `
                                    -ForceTagOverwrite $true `
                                    -DoUpdateChangelog $false `
                                    -DoBuildFirst $false `
                                    -IsDryRun $optDryRun `
                                    -TargetCommitHash $tuiTargetHash `
                                    -DoFetchFirst $false)
                            } else {
                                Write-Host "Re-tag cancelled." -ForegroundColor Yellow
                            }
                        }
                    } elseif ($pick) {
                        Write-Host "Invalid selection." -ForegroundColor Yellow
                    }
                }
                Read-Host "`nPress Enter to continue..."
            }
            "C" { $optCommit = -not $optCommit }
            "T" { $optTag = -not $optTag }
            "P" { $optPush = -not $optPush }
            "L" { $optChangelog = -not $optChangelog }
            "F" { $optForceTag = -not $optForceTag }
            "W" { $optForcePush = -not $optForcePush }
            "B" { $optBuild = -not $optBuild }
            "D" { $optDryRun = -not $optDryRun }
            "M" { $commitMsg = Read-Host "Enter custom commit message (leave blank for default)" }
            "R" {
                [void](Invoke-GitReleaseWorkflow `
                    -VersionMode $bumpMode `
                    -CustomVersion $customVer `
                    -PreReleaseId $preIdVal `
                    -CommitMessage $commitMsg `
                    -RemoteName $Remote `
                    -BranchName $Branch `
                    -DoCommit $optCommit `
                    -DoTag $optTag `
                    -DoPush $optPush `
                    -ForceTagOverwrite $optForceTag `
                    -ForceGitPush $optForcePush `
                    -DoPullRebase $optPullRebase `
                    -DoUpdateChangelog $optChangelog `
                    -DoBuildFirst $optBuild `
                    -IsDryRun $optDryRun `
                    -TargetCommitHash $tuiTargetHash `
                    -DoFetchFirst $false)
                break
            }
            "Q" { return }
        }
    }
}

# ============================================================================
# 6. CLI Entrypoint & Mode Dispatch
# ============================================================================
if ($Help) {
    Write-Host @"

AniFlix Release, Version Manager & Git Push/Tag Tool (git-push-tag.ps1)

USAGE:
  .\scripts\git-push-tag.ps1                        # Launch interactive Desktop GUI
  .\scripts\git-push-tag.ps1 -Gui                   # Launch interactive Desktop GUI
  .\scripts\git-push-tag.ps1 -Tui                   # Launch interactive Console TUI menu
  .\scripts\git-push-tag.ps1 <version|bump> [flags] # Run non-interactive CLI release

VERSION / BUMP OPTIONS:
  patch | minor | major | prerelease | prepatch | preminor | premajor | keep | <X.Y.Z>
  -BumpType <type>     Explicit bump type
  -PreId <id>          Pre-release identifier: beta, rc, alpha, next (default: beta)
  -VersionOnly         Only update version in package.json, package-lock.json, and CHANGELOG.md

GIT & RELEASE FLAGS:
  -Message, -m <msg>   Custom commit message (supports {version} and {tag} placeholders)
  -Remote, -r <name>   Git remote name (default: origin)
  -Branch <name>       Git branch to push (default: current branch)
  -TargetCommit <hash> Tag a specific existing commit (no version-file change, no branch push)
  -FetchFirst          Run 'git fetch --all --tags --prune --prune-tags' before the workflow
  -UpdateChangelog     Prepend new version section & commit notes to CHANGELOG.md
  -ForceTag            Overwrite existing tag: delete the remote tag, then push refs/tags fresh
  -ForcePush           Push branch with --force-with-lease and tag with --force
  -PullRebase          Rebase (instead of merge) when integrating remote commits before tagging
  -BuildFirst          Run 'vite build' verification before committing
  -NoCommit            Skip git add/commit (implied for -TargetCommit on an old commit)
  -NoTag               Skip creating git tag
  -NoPush              Skip pushing to remote
  -DeleteTag <tag>     Delete the specified tag locally, on remote, and its GitHub Release
  -DryRun, -d          Preview all commands without modifying files or git refs

  NOTE: Before the tag is created the workflow fetches the remote and, when the branch
        is behind it, integrates those commits first (merge by default, --rebase with
        -PullRebase). A release therefore no longer dies with 'non-fast-forward'.

TUI KEYS:
  [E] Fetch all remotes (prune + prune-tags)     [H] Pick a target commit by number (last 15)
  [X] Manage an existing tag by number (delete / re-tag here)

EXAMPLES:
  .\scripts\git-push-tag.ps1 patch
  .\scripts\git-push-tag.ps1 2.8.0 -VersionOnly
  .\scripts\git-push-tag.ps1 2.7.5 -TargetCommit 9fceb02 -NoCommit -FetchFirst
  .\scripts\git-push-tag.ps1 2.7.5 -TargetCommit 9fceb02 -NoCommit -ForceTag
  .\scripts\git-push-tag.ps1 -DeleteTag v2.7.5

"@ -ForegroundColor Cyan
    exit 0
}

if ($DeleteTag) {
    [void](Remove-ProjectGitTag -TagToRemove $DeleteTag -RemoteName $Remote -RemoveFromRemote (-not $NoPush) -DeleteWebRelease $true -IsDryRun $DryRun)
    exit 0
}

# Launch TUI if requested
if ($Tui) {
    Show-ReleaseTui
    exit 0
}

# Launch Desktop GUI if -Gui is passed OR if invoked with zero CLI action parameters (and not -NoGui)
$hasCliActionArgs = [bool]($Version -or $BumpType -or $Message -or $VersionOnly -or $DryRun -or $NoCommit -or $NoTag -or $NoPush -or $ForceTag -or $ForcePush -or $UpdateChangelog -or $BuildFirst -or $PullRebase -or $TargetCommit -or ($FetchFirst -and ($Version -or $BumpType -or $TargetCommit -or $VersionOnly -or $DeleteTag)))

if ($Gui -or (-not $hasCliActionArgs -and -not $NoGui)) {
    try {
        Show-ReleaseGui
        exit 0
    } catch {
        Write-Warning "Desktop GUI unavailable ($($_.Exception.Message)). Falling back to Console TUI..."
        Show-ReleaseTui
        exit 0
    }
}

# Otherwise run non-interactive CLI pipeline directly
$effectiveMode = if ($BumpType) {
    $BumpType
} elseif ($Version) {
    if ($Version -match '^(keep|patch|minor|major|prerelease|prepatch|preminor|premajor)$') {
        $Version.ToLower()
    } else {
        "custom"
    }
} else {
    "keep"
}

[void](Invoke-GitReleaseWorkflow `
    -VersionMode $effectiveMode `
    -CustomVersion $Version `
    -PreReleaseId $PreId `
    -CommitMessage $Message `
    -RemoteName $Remote `
    -BranchName $Branch `
    -DoCommit (-not $NoCommit) `
    -DoTag (-not $NoTag) `
    -DoPush (-not $NoPush) `
    -ForceTagOverwrite $ForceTag `
    -ForceGitPush $ForcePush `
    -DoPullRebase $PullRebase `
    -DoUpdateChangelog $UpdateChangelog `
    -OnlyUpdateVersion $VersionOnly `
    -DoBuildFirst $BuildFirst `
    -IsDryRun $DryRun `
    -TargetCommitHash $TargetCommit `
    -DoFetchFirst ([bool]$FetchFirst))
