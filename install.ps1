#Requires -Version 5.1
<#
.SYNOPSIS
        把 dsh-roblox-Blender 安装进一个 DeepSeek Harness profile。

.DESCRIPTION
        本插件可以用两种方式装进 DSH，脚本会自动挑可用的那种：

          bundle 模式（推荐，DSH >= 0.2）
            1. 把本目录以 link: 依赖写进 <profile>\package.json；
            2. 把 dsh-roblox-blender 加进 package.json 的 dsh.profile.bundles；
            3. 建 <profile>\node_modules\dsh-roblox-blender junction（即 pnpm
               link: 的效果，面板模块靠它进入客户端模块图）。

          patch 模式（老版本 DSH）
            在 <profile>\cordis.patch.yml 里插入/更新一条 loader 条目，
            id 为 roblox-blender，name 指向本目录的 lib/index.js。

        两种模式都会：
          - 迁移旧版 dsh-zeroscript 的安装（package.json 依赖/bundles、
            patch 条目、node_modules junction）；
          - 保留 patch 文件里已有的 config（Open Cloud key 等）；
          - 幂等：重复运行只递增缓存串 ?m=N，不会重复插入；
          - 自动检查 Roblox Studio 自带的 StudioMCP.exe 是否就位。

.PARAMETER Profile
        profile 名称，默认 desktop。

.PARAMETER DshHome
        DSH 的 home 目录，默认 %USERPROFILE%\.dsh。

.PARAMETER Mode
        auto（默认）| bundle | patch。auto 在 profile 支持 bundle 时用 bundle。

.PARAMETER SkipLink
        不创建 node_modules junction（只改 package.json / patch）。

.PARAMETER DryRun
        只打印将要做的改动，不写任何文件。

.EXAMPLE
        .\install.ps1

.EXAMPLE
        .\install.ps1 -Profile desktop -DryRun
#>
[CmdletBinding()]
param(
    [string]$Profile = 'desktop',
    [string]$DshHome = (Join-Path $env:USERPROFILE '.dsh'),
    [ValidateSet('auto', 'bundle', 'patch')]
    [string]$Mode = 'auto',
    [switch]$SkipLink,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$PluginName    = 'dsh-roblox-blender'
$LoaderId      = 'roblox-blender'
$LegacyName    = 'dsh-zeroscript'
$LegacyIdRegex = '^(zeroscript(-[\w-]+)?|dsh-zeroscript)$'
$IdLineRegex   = '^(\s*)-\s+id:\s*([A-Za-z0-9_.-]+)\s*$'

$PluginDir     = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$ProfileDir    = Join-Path (Join-Path $DshHome 'profiles') $Profile
$PatchFile     = Join-Path $ProfileDir 'cordis.patch.yml'
$PackageFile   = Join-Path $ProfileDir 'package.json'
$NodeModules   = Join-Path $ProfileDir 'node_modules'
$LinkPath      = Join-Path $NodeModules $PluginName
$LegacyLink    = Join-Path $NodeModules $LegacyName
$ProfileConfig = Join-Path (Join-Path $PluginDir 'tools') 'profile-config.mjs'
$Utf8NoBom     = New-Object System.Text.UTF8Encoding($false)
$NodeExe       = $null
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCommand) { $NodeExe = $nodeCommand.Source }

function Write-Step($text) { Write-Host "  * $text" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "    $text" -ForegroundColor Green }
function Write-Warn($text) { Write-Host "    ! $text" -ForegroundColor Yellow }
function Fail($text) {
    Write-Host "`n安装失败：$text" -ForegroundColor Red
    exit 1
}

function Read-Text($path) {
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    return [System.IO.File]::ReadAllText($path)
}

function Write-Text($path, $text) {
    $parent = Split-Path -Parent $path
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    [System.IO.File]::WriteAllText($path, $text, $Utf8NoBom)
}

function Get-Indent($line) { return ([regex]::Match($line, '^\s*')).Length }

function Test-PatchArray($text) {
    # DSH 启动时会校验 patch 文件：必须是顶层 YAML 数组（- 条目或 []）。
    # 注释-only / 空文件 / 少了 - 前缀的映射都会让 DSH 直接拒绝启动：
    #   dsh: patches <file> must be a top-level YAML array of loader patch entries
    if ($null -eq $text) { return $false }
    foreach ($raw in ($text -replace "`r", '' -split "`n")) {
        $t = $raw.Trim()
        if ($t.Length -eq 0 -or $t.StartsWith('#')) { continue }
        if ($t -eq '---' -or $t -eq '...') { continue }
        if ($t -eq '[]' -or $t -eq '-' -or $t.StartsWith('- ')) { return $true }
        if ($t.StartsWith('[') -and $t.EndsWith(']')) { return $true }
        return $false
    }
    return $false
}

function Assert-PatchArray($path, $backupPath) {
    if (Test-PatchArray (Read-Text $path)) { return }
    if ($backupPath -and (Test-Path -LiteralPath $backupPath)) {
        Copy-Item -LiteralPath $backupPath -Destination $path -Force
        Write-Warn "写出的 patch 不是顶层 YAML 数组，已自动回滚到 $backupPath"
    }
    Fail "patch 文件不是顶层 YAML 数组，DSH 会拒绝启动：$path`n请检查后重试（原内容见 $path.bak-*）。"
}

function Get-JunctionTarget($path) {
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.LinkType -ne 'Junction' -or -not $item.Target) { return $null }
    $target = @($item.Target)[0]
    try { return (Resolve-Path -LiteralPath $target).Path } catch { return $target }
}

function New-EntryBlock($url) {
    # PowerShell 5.1 在 @() 数组字面量里不会正确求值「字符串 + 变量」，
    # 所以逐段用 + 拼接后再返回。
    $nl = "`r`n"
    return '- insert:' + $nl +
        '    - id: ' + $LoaderId + $nl +
        '      name: "' + $url + '"' + $nl
}

function Get-Url($bump) {
    $slashPath = $PluginDir -replace '\\', '/'
    $m = 1
    if ($bump -and ($bump -match '\d+')) { $m = [int]$bump + 1 }
    return "file:///$slashPath/lib/index.js?m=$m"
}

function Invoke-ProfileConfig([string[]]$Arguments) {
    if (-not $NodeExe) { throw '找不到 node，无法编辑 profile 的 package.json' }
    $raw = & $NodeExe $ProfileConfig @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) { throw "profile-config 失败（exit $LASTEXITCODE）：$(($raw | Out-String).Trim())" }
    return (($raw | Out-String).Trim() | ConvertFrom-Json)
}

# ---------------------------------------------------------------- banner
Write-Host "`ndsh-roblox-Blender - 安装程序`n" -ForegroundColor White
Write-Host "  插件目录 : $PluginDir"
Write-Host "  DSH home : $DshHome"
Write-Host "  profile  : $Profile"
Write-Host "  目标目录 : $ProfileDir`n"

# ---------------------------------------------------------------- preflight
if ($env:OS -ne 'Windows_NT') {
    Fail '本插件依赖 Windows（wscript 隐藏启动 / StudioMCP.exe），目前仅支持 Windows。'
}
if (-not (Test-Path -LiteralPath $ProfileDir)) {
    Fail "找不到 profile 目录：$ProfileDir`n请确认 DSH 已至少启动过一次，或用 -Profile 指定正确的 profile 名。"
}
if (-not (Test-Path -LiteralPath (Join-Path $PluginDir 'lib\index.js'))) {
    Fail "插件目录里没有 lib\index.js：$PluginDir"
}
if (-not (Test-Path -LiteralPath (Join-Path $PluginDir 'lib\client.js'))) {
    Write-Warn '没有找到 lib\client.js，GUI 侧边栏面板将不可用（控制台网页不受影响）。'
}

# ---------------------------------------------------------------- mode
$bundleMode = $false
$hasPackage = Test-Path -LiteralPath $PackageFile
$bundleSupport = $false
if ($hasPackage -and $NodeExe -and (Test-Path -LiteralPath $ProfileConfig)) {
    try {
        $status = Invoke-ProfileConfig @('status', '--dir', $ProfileDir)
        $bundleSupport = [bool]$status.bundleSupport
    } catch {
        Write-Warn "读取 profile package.json 失败：$($_.Exception.Message)"
    }
}

if ($Mode -eq 'bundle') {
    if (-not $bundleSupport) {
        Fail "这个 profile 不支持 bundle 装载（package.json 里没有 dsh.profile.bundles）。`n请用 -Mode patch，或先升级 DSH。"
    }
    $bundleMode = $true
} elseif ($Mode -eq 'patch') {
    $bundleMode = $false
} else {
    $bundleMode = $bundleSupport
}

if ($bundleMode) {
    Write-Step '装载方式：bundle（profile package.json + node_modules junction）'
} else {
    Write-Step '装载方式：patch（cordis.patch.yml loader 条目）'
    if ($hasPackage -and -not $bundleSupport) {
        Write-Warn 'profile 有 package.json 但没有 dsh.profile.bundles，按老版本 DSH 的 patch 方式安装。'
    }
}

# ---------------------------------------------------------------- 1. package.json (bundle)
$packageChanged = $false
if ($bundleMode) {
    Write-Step "更新 $PackageFile"
    try {
        $legacyStatus = Invoke-ProfileConfig @('status', '--dir', $ProfileDir, '--name', $LegacyName)
        $needsMigration = [bool]$legacyStatus.pluginDependency -or [bool]$legacyStatus.pluginInBundles
    } catch {
        $needsMigration = $false
        Write-Warn "无法读取旧版安装状态：$($_.Exception.Message)"
    }

    if ($DryRun) {
        if ($needsMigration) {
            Write-Ok "[DryRun] 将把依赖/bundles 里的 $LegacyName 迁移为 $PluginName"
        } else {
            Write-Ok "[DryRun] 将写入依赖 $PluginName = link:<本插件目录> 并加入 dsh.profile.bundles"
        }
    } else {
        try {
            if ($needsMigration) {
                $result = Invoke-ProfileConfig @('rename', '--dir', $ProfileDir, '--from', $LegacyName, '--to', $PluginName, '--path', $PluginDir)
                Write-Ok "已把 $LegacyName 迁移为 $PluginName（依赖 + bundles）"
            } else {
                $result = Invoke-ProfileConfig @('add', '--dir', $ProfileDir, '--name', $PluginName, '--path', $PluginDir)
                Write-Ok "已写入依赖 $PluginName 并加入 dsh.profile.bundles"
            }
            if (-not $result.bundlesPresent) {
                Write-Warn 'package.json 缺少 dsh.profile.bundles，插件的 bundle 不会被加载；请检查 DSH 版本。'
            }
            $packageChanged = [bool]$result.changed
        } catch {
            Fail $_.Exception.Message
        }
    }
} else {
    if ($hasPackage) {
        try {
            $legacyStatus = Invoke-ProfileConfig @('status', '--dir', $ProfileDir, '--name', $LegacyName)
            if ($legacyStatus.pluginDependency -or $legacyStatus.pluginInBundles) {
                Write-Warn "profile package.json 里仍有 $LegacyName 的 bundle 记录；本 profile 不支持 bundle，可手动删除。"
            }
        } catch { }
    }
}

# ---------------------------------------------------------------- 2. node_modules junction
if ($SkipLink) {
    Write-Step '跳过 node_modules 链接（-SkipLink）'
} else {
    Write-Step "链接 $LinkPath"
    $existing = Get-JunctionTarget $LinkPath
    if ($existing) {
        if ($existing -eq $PluginDir) {
            Write-Ok '已存在且指向本目录，无需改动'
        } else {
            Write-Warn "已存在，但指向 $existing；保留不动。若要换成本目录，请先删除该 junction 再运行。"
        }
    } elseif (Test-Path -LiteralPath $LinkPath) {
        Write-Warn "$LinkPath 已存在且不是 junction，保留不动。"
    } elseif ($DryRun) {
        Write-Ok "[DryRun] 将创建 junction -> $PluginDir"
    } else {
        if (-not (Test-Path -LiteralPath $NodeModules)) { New-Item -ItemType Directory -Path $NodeModules -Force | Out-Null }
        New-Item -ItemType Junction -Path $LinkPath -Target $PluginDir | Out-Null
        Write-Ok "已创建 junction -> $PluginDir"
    }
}

# ---------------------------------------------------------------- 3. patch file
# 目标 id：bundle 模式下 profile 用 package 名做 id；patch 模式下用加载器 id。
$targetId = $LoaderId
if ($bundleMode) { $targetId = $PluginName }

function Test-IdIsOurs($id) {
    if ($id -match $LegacyIdRegex) { return 'legacy' }
    if ($id -eq $LoaderId) { return 'loader' }
    if ($id -eq $PluginName) { return 'bundle' }
    return $null
}

function Find-InsertBlock($lines, $index) {
    # 返回 @(blockStart, blockIndent)；不在 insert 块内返回 @(-1, 0)
    for ($i = $index - 1; $i -ge 0; $i--) {
        if ($lines[$i] -match '^(\s*)-\s*insert:\s*$') {
            $candidateIndent = $Matches[1].Length
            $inside = $true
            for ($j = $i + 1; $j -lt $index; $j++) {
                if ($lines[$j].Trim().Length -eq 0) { continue }
                if ((Get-Indent $lines[$j]) -le $candidateIndent) { $inside = $false; break }
            }
            if ($inside) { return @($i, $candidateIndent) }
        }
    }
    return @(-1, 0)
}

function Get-ItemRange($lines, $itemStart) {
    # 列表项从 itemStart 到下一个同缩进 '-' 行为止
    $itemIndent = Get-Indent $lines[$itemStart]
    $end = $itemStart + 1
    while ($end -lt $lines.Count) {
        $line = $lines[$end]
        if ($line.Trim().Length -gt 0) {
            $lead = Get-Indent $line
            if ($lead -le $itemIndent -and $line -match '^\s*-\s') { break }
            if ($lead -lt $itemIndent) { break }
        }
        $end++
    }
    return @($itemStart, $end, $itemIndent)
}

function Get-ConfigLines($lines, $itemStart, $itemEnd, $itemIndent) {
    # 取 item 内 config: 整段（含 config: 行，保持原缩进），没有则返回空数组
    for ($i = $itemStart + 1; $i -lt $itemEnd; $i++) {
        if ($lines[$i] -match '^\s*config:\s*$') {
            $configIndent = Get-Indent $lines[$i]
            $stop = $i + 1
            while ($stop -lt $itemEnd) {
                $line = $lines[$stop]
                if ($line.Trim().Length -gt 0 -and (Get-Indent $line) -le $configIndent) { break }
                $stop++
            }
            if ($stop -eq $i + 1) { return @() }
            return @($lines[$i..($stop - 1)])
        }
    }
    return @()
}

$patchChanged = $false
$loaderEntryFound = $false
$lines = @()
$patchText = Read-Text $PatchFile
# 空文件 / 只剩空白同样不是合法 patch：DSH 会把它解析成 null 并拒绝启动。
$patchHasContent = ($patchText -and $patchText.Trim().Length -gt 0)
if ($patchHasContent) {
    if (-not (Test-PatchArray $patchText)) {
        # 已有文件本身就不是数组：不要在上面继续做文本手术，先让人看见。
        Fail "现有 patch 不是顶层 YAML 数组，DSH 目前无法启动：$PatchFile`n请先用备份（$PatchFile.bak-*）恢复，或用 tools\dsh-patch-doctor.mjs --repair 修复后重试。"
    }
    $lines = @($patchText -split "\r?\n")
}

if ($lines.Count -gt 0) {
    Write-Step "更新 $PatchFile"
    $out = New-Object System.Collections.Generic.List[string]
    $pendingOverrides = New-Object System.Collections.Generic.List[string]
    $i = 0
    while ($i -lt $lines.Count) {
        $line = $lines[$i]
        if ($line.Trim() -eq '[]') { $i++; continue }
        $match = [regex]::Match($line, $IdLineRegex)
        $ourKind = $null
        if ($match.Success) { $ourKind = Test-IdIsOurs $match.Groups[2].Value }

        if (-not $ourKind) {
            $out.Add($line)
            $i++
            continue
        }

        $entryId = $match.Groups[2].Value
        $entryIndent = $match.Groups[1].Length
        $blockInfo = Find-InsertBlock $lines $i
        $inInsert = ($blockInfo[0] -ge 0)

        if ($inInsert) {
            $blockStart = [int]$blockInfo[0]
            $blockIndent = [int]$blockInfo[1]

            # 该 insert 块的范围
            $blockEnd = $blockStart + 1
            while ($blockEnd -lt $lines.Count) {
                $l = $lines[$blockEnd]
                if ($l.Trim().Length -gt 0 -and (Get-Indent $l) -le $blockIndent) { break }
                $blockEnd++
            }

            # 块内所有条目
            $itemIndices = @()
            for ($j = $blockStart + 1; $j -lt $blockEnd; $j++) {
                if ($lines[$j] -match '^\s*-\s+id:\s*') { $itemIndices += $j }
            }

            if ($bundleMode) {
                # bundle 模式不再需要 loader 条目：把它转成顶层 config 覆盖，保留 config
                $range = Get-ItemRange $lines $i
                $itemEnd = [int]$range[1]
                $itemIndent = [int]$range[2]
                $configLines = @(Get-ConfigLines $lines $i $itemEnd $itemIndent)
                if ($configLines.Count -gt 0) {
                    $shift = (Get-Indent $configLines[0]) - 2
                    $pendingOverrides.Add('- id: ' + $targetId)
                    foreach ($c in $configLines) {
                        $trimmed = $c
                        if ($shift -gt 0 -and $c.Length -ge $shift) {
                            $lead = [regex]::Match($c, '^\s*').Value
                            if ($lead.Length -ge $shift) { $trimmed = $c.Substring($shift) }
                        }
                        $pendingOverrides.Add($trimmed)
                    }
                    Write-Ok "已把 $entryId 的 loader 条目转为 config 覆盖（保留原 config）"
                } else {
                    Write-Ok "已移除旧 loader 条目（$entryId）；bundle 模式下由 package.json 负责加载"
                }
                $patchChanged = $true
                if ($itemIndices.Count -gt 1) {
                    # 块里还有别的条目：只跳过这一项
                    $i = $itemEnd
                    continue
                }
                # 整个 insert 块只剩它：从输出里去掉已经写入的块头
                $wrapperIndex = -1
                for ($k = $out.Count - 1; $k -ge 0; $k--) {
                    if ($out[$k] -match '^\s*-\s*insert:\s*$') { $wrapperIndex = $k; break }
                }
                if ($wrapperIndex -ge 0) { $out.RemoveRange($wrapperIndex, $out.Count - $wrapperIndex) }
                $i = $blockEnd
                continue
            }

            # patch 模式：更新该条目的 id 与 name
            $range = Get-ItemRange $lines $i
            $itemEnd = [int]$range[1]
            $bump = '1'
            for ($j = $i + 1; $j -lt $itemEnd; $j++) {
                if ($lines[$j] -match 'name:\s*"(.*)"\s*$') {
                    if ($Matches[1] -match '\?m=(\d+)') { $bump = $Matches[1] }
                    break
                }
            }
            $out.Add($match.Groups[1].Value + '- id: ' + $LoaderId)
            for ($j = $i + 1; $j -lt $itemEnd; $j++) {
                if ($lines[$j] -match 'name:\s*".*"\s*$') {
                    $newNameIndent = ([regex]::Match($lines[$j], '^\s*')).Value
                    $out.Add($newNameIndent + 'name: "' + (Get-Url $bump) + '"')
                } else {
                    $out.Add($lines[$j])
                }
            }
            $loaderEntryFound = $true
            $patchChanged = $true
            Write-Ok "已更新 loader 条目（$entryId -> $LoaderId，缓存串 -> ?m=$([int]$bump + 1)）"
            $i = $itemEnd
            continue
        }

        # 顶层覆盖条目：把 id 改成目标 id，config 原样保留
        $newId = $targetId
        if ($entryId -ne $newId) {
            $out.Add((' ' * $entryIndent) + '- id: ' + $newId)
            Write-Ok "已把覆盖条目 $entryId 改名为 $newId（config 保持不变）"
            $patchChanged = $true
        } else {
            $out.Add($line)
        }
        $i++
    }

    foreach ($o in $pendingOverrides) { $out.Add($o); $patchChanged = $true }

    # DSH 不接受「只剩注释」的 patch 文件：补一个 [] 占位
    $hasEntryLine = $false
    foreach ($line in $out) {
        $t = $line.Trim()
        if ($t.Length -gt 0 -and -not $t.StartsWith('#') -and $t -ne '[]') { $hasEntryLine = $true; break }
    }
    if (-not $hasEntryLine) { $out.Add('[]') }

    if ($bundleMode) {
        # bundle 模式下不需要 loader 条目
        $newPatchText = ($out -join "`r`n")
        if ($patchChanged -or ($newPatchText.Trim() -ne $patchText.Trim())) {
            if ($DryRun) {
                Write-Ok '[DryRun] 将写入迁移后的 patch 文件（移除 loader 条目、保留 config）'
            } else {
                $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
                $patchBackup = "$PatchFile.bak-$stamp"
                Copy-Item -LiteralPath $PatchFile -Destination $patchBackup -Force
                Write-Text $PatchFile ($newPatchText.TrimEnd() + "`r`n")
                Assert-PatchArray $PatchFile $patchBackup
                Write-Ok 'patch 已写入'
            }
        } else {
            Write-Ok 'patch 没有需要迁移的条目'
        }
    } else {
        if (-not $loaderEntryFound) {
            $block = New-EntryBlock (Get-Url 0)
            $out.Add($block.TrimEnd())
            Write-Ok '将追加 loader 条目'
            $patchChanged = $true
        }
        if ($patchChanged) {
            $newPatchText = ($out -join "`r`n")
            if ($DryRun) {
                Write-Host "`n[DryRun] 以下内容将写入 $PatchFile`n" -ForegroundColor Yellow
                Write-Host $newPatchText
            } else {
                $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
                $patchBackup = "$PatchFile.bak-$stamp"
                Copy-Item -LiteralPath $PatchFile -Destination $patchBackup -Force
                Write-Text $PatchFile ($newPatchText.TrimEnd() + "`r`n")
                Assert-PatchArray $PatchFile $patchBackup
                Write-Ok 'patch 已写入'
            }
        } else {
            Write-Ok 'patch 已是目标状态，无需改动'
        }
    }
} else {
    # 没有 patch 文件（或文件存在但为空：空文件同样会让 DSH 启动失败）
    Write-Step "准备 $PatchFile"
    if ($bundleMode) {
        if (Test-Path -LiteralPath $PatchFile) {
            # bundle 模式不需要条目，但空文件 / 注释-only 会让 DSH 解析成 null 并拒绝启动，
            # 这里补成空数组占位。
            if (-not $DryRun) {
                $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
                Copy-Item -LiteralPath $PatchFile -Destination "$PatchFile.bak-$stamp" -Force
                Write-Text $PatchFile "[]`r`n"
                Assert-PatchArray $PatchFile "$PatchFile.bak-$stamp"
            }
            Write-Ok '空的 patch 文件已改写为 []（避免 DSH 启动失败）'
        } else {
            Write-Ok 'bundle 模式不需要 patch 文件'
        }
    } else {
        $header = @(
            '# Your patch layer for this dsh profile, applied after every bundle layer:',
            '# a top-level YAML array of loader patch entries (id-targeted config',
            '# overrides, disables, and insert lists; `!!js` expressions allowed).',
            '#'
        ) -join "`r`n"
        $newPatchText = $header + "`r`n" + (New-EntryBlock (Get-Url 0))
        if ($DryRun) {
            Write-Host "`n[DryRun] 以下内容将写入 $PatchFile`n" -ForegroundColor Yellow
            Write-Host $newPatchText
        } else {
            $existing = Read-Text $PatchFile
            if ($existing) { Copy-Item -LiteralPath $PatchFile -Destination "$PatchFile.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')" -Force }
            Write-Text $PatchFile $newPatchText
            Assert-PatchArray $PatchFile $null
            Write-Ok 'patch 文件已创建'
        }
    }
}

# ---------------------------------------------------------------- 4. legacy junction
if (-not $SkipLink) {
    $legacyTarget = Get-JunctionTarget $LegacyLink
    if ($legacyTarget) {
        if ($DryRun) {
            Write-Ok "[DryRun] 将删除旧 junction $LegacyLink"
        } else {
            try {
                [System.IO.Directory]::Delete($LegacyLink, $false)
                Write-Ok "已删除旧 junction $LegacyLink"
            } catch {
                Write-Warn "删除旧 junction 失败：$($_.Exception.Message)"
            }
        }
    } elseif (Test-Path -LiteralPath $LegacyLink) {
        Write-Warn "$LegacyLink 存在且不是 junction，保留不动。"
    }
}

# ---------------------------------------------------------------- 5. engine prep
Write-Step '检查 Roblox Studio 自带的 StudioMCP'
$engineCheck = Join-Path $PluginDir 'tools\check-engine.mjs'
$nodeExe = $null
try { $nodeExe = (Get-Command node -ErrorAction Stop).Source } catch { $nodeExe = $null }
$engineOk = $false
if ($nodeExe -and (Test-Path -LiteralPath $engineCheck)) {
    try {
        $out = & $nodeExe $engineCheck --json 2>$null | Out-String
        $parsed = $null
        try { $parsed = $out | ConvertFrom-Json } catch { $parsed = $null }
        if ($parsed -and $parsed.ok) {
            $engineOk = $true
            Write-Ok "找到 StudioMCP：$($parsed.mcpExe)"
            Write-Ok "Roblox Studio：$($parsed.studioExe)"
        }
    } catch {
        Write-Warn "检查 StudioMCP 失败：$($_.Exception.Message)"
    }
}
if (-not $engineOk) {
    Write-Warn '没有找到 Roblox Studio 自带的 StudioMCP.exe。'
    Write-Warn '请先安装或更新 Roblox Studio（StudioMCP.exe 随 Studio 安装，不需要单独下载）；'
    Write-Warn '若 Studio 装在非默认位置，可用环境变量 STUDIO_MCP_PATH 指向 StudioMCP.exe 或其版本目录。'
}

# ---------------------------------------------------------------- 6. next steps
Write-Host "`n完成。接下来：" -ForegroundColor White
Write-Host "  1. 重启 DeepSeek Harness（loader 只在启动时装载插件；重启后无需再手动开任何窗口）"
Write-Host "  2. 打开 DSH 页面并按 F5 刷新，左侧栏会出现 dsh-Roblox-dev 图标"
Write-Host "  3. 控制台网页：<DSH Web 地址>/roblox-blender（地址以 DSH 窗口为准，端口每次启动可能不同）"
Write-Host "  4. 自检：<DSH Web 地址>/roblox-blender-version   （应返回 JSON）"
Write-Host "`n提示：StudioMCP 引擎由 DSH 进程后台静默拉起（无窗口）；"
Write-Host "      关闭 DSH 时引擎随之退出，下次打开 DSH 会自动重新拉起。`n"
