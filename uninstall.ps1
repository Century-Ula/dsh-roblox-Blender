#Requires -Version 5.1
<#
.SYNOPSIS
        从 DeepSeek Harness profile 中卸载 dsh-roblox-Blender。

.DESCRIPTION
        与 install.ps1 对称，两种装载方式都会处理：

          bundle 模式：
            1. 从 <profile>\package.json 的 dependencies 与 dsh.profile.bundles
               里移除 dsh-roblox-blender；
            2. 删除 <profile>\node_modules\dsh-roblox-blender junction。

          patch 模式：
            删除 <profile>\cordis.patch.yml 里 id 为 roblox-blender 的条目。

        同时清理旧版 dsh-zeroscript / zeroscript 留下的依赖、patch 条目与
        junction（可用 -KeepLegacy 保留）。写 patch 文件前会备份。

        不会删除插件目录，也不会动 Roblox Studio 本体。

.PARAMETER Profile
        profile 名称，默认 desktop。

.PARAMETER DshHome
        DSH 的 home 目录，默认 %USERPROFILE%\.dsh。

.PARAMETER KeepLegacy
        保留旧版 dsh-zeroscript / zeroscript 的条目与 junction。

.PARAMETER KeepLink
        保留 node_modules junction，只清理配置。

.PARAMETER DryRun
        只打印将要做的改动，不写任何文件。

.EXAMPLE
        .\uninstall.ps1

.EXAMPLE
        .\uninstall.ps1 -Profile desktop -DryRun
#>
[CmdletBinding()]
param(
    [string]$Profile = 'desktop',
    [string]$DshHome = (Join-Path $env:USERPROFILE '.dsh'),
    [switch]$KeepLegacy,
    [switch]$KeepLink,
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
    Write-Host "`n卸载失败：$text" -ForegroundColor Red
    exit 1
}

function Get-Indent($line) { return ([regex]::Match($line, '^\s*')).Length }

function Test-PatchArray($text) {
    # DSH 启动时要求 patch 文件是顶层 YAML 数组（- 条目或 []）。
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

function Get-JunctionTarget($path) {
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.LinkType -ne 'Junction' -or -not $item.Target) { return $null }
    $target = @($item.Target)[0]
    try { return (Resolve-Path -LiteralPath $target).Path } catch { return $target }
}

function Remove-Junction($path) {
    $target = Get-JunctionTarget $path
    if (-not $target) { return $false }
    if ($DryRun) {
        Write-Ok "[DryRun] 将删除 junction $path -> $target"
        return $true
    }
    try {
        # Directory.Delete(recursive: false) 对 junction 只删除重解析点，
        # 不会跟进去删目标内容。
        [System.IO.Directory]::Delete($path, $false)
        Write-Ok "已删除 junction $path"
        return $true
    } catch {
        Write-Warn "删除 junction 失败：$($_.Exception.Message)"
        return $false
    }
}

function Test-OurId($id) {
    if ($id -eq $PluginName -or $id -eq $LoaderId) { return $true }
    if ($KeepLegacy) { return $false }
    if ($id -match $LegacyIdRegex) { return $true }
    return $false
}

function Invoke-ProfileConfig([string[]]$Arguments) {
    $raw = & $NodeExe $ProfileConfig @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) { throw "profile-config 失败（exit $LASTEXITCODE）：$(($raw | Out-String).Trim())" }
    return (($raw | Out-String).Trim() | ConvertFrom-Json)
}

Write-Host "`ndsh-roblox-Blender - 卸载程序`n" -ForegroundColor White
Write-Host "  profile  : $Profile"
Write-Host "  目标目录 : $ProfileDir`n"

if (-not (Test-Path -LiteralPath $ProfileDir)) {
    Write-Host "`n找不到 profile 目录，无需卸载。" -ForegroundColor Yellow
    exit 0
}

$changed = $false

# ---------------------------------------------------------------- 1. package.json
if ((Test-Path -LiteralPath $PackageFile) -and $NodeExe -and (Test-Path -LiteralPath $ProfileConfig)) {
    Write-Step "清理 $PackageFile"
    $names = @($PluginName)
    if (-not $KeepLegacy) { $names += $LegacyName }
    foreach ($name in $names) {
        try {
            $removeArgs = @('remove', '--dir', $ProfileDir, '--name', $name)
            if ($DryRun) { $removeArgs += '--dry-run' }
            $result = Invoke-ProfileConfig $removeArgs
            if ($DryRun) {
                if ($result.changed) { Write-Ok "[DryRun] 将移除依赖/bundles 条目：$name" }
            } elseif ($result.changed) {
                Write-Ok "已移除依赖/bundles 条目：$name"
                $changed = $true
            }
        } catch {
            Write-Warn "清理 $name 失败：$($_.Exception.Message)"
        }
    }
} elseif (Test-Path -LiteralPath $PackageFile) {
    Write-Warn '没有 node，跳过 package.json 清理；请手动从 dependencies / dsh.profile.bundles 删除插件条目。'
}

# ---------------------------------------------------------------- 2. patch file
if (-not (Test-Path -LiteralPath $PatchFile)) {
    Write-Step '没有 patch 文件，跳过'
} else {
    Write-Step "清理 $PatchFile"
    $text = [System.IO.File]::ReadAllText($PatchFile)
    if (-not ($text.Trim().Length -gt 0)) {
        # 空文件本身就会让 DSH 启动失败；卸载时顺手补成 []。
        if (-not $DryRun) {
            Copy-Item -LiteralPath $PatchFile -Destination "$PatchFile.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')" -Force
            [System.IO.File]::WriteAllText($PatchFile, "[]`r`n", $Utf8NoBom)
        }
        Write-Warn 'patch 文件是空的，已改写为 []（否则 DSH 无法启动）'
        exit 0
    }
    if (-not (Test-PatchArray $text)) {
        Fail "patch 文件不是顶层 YAML 数组，DSH 目前无法启动：$PatchFile`n请先用备份恢复，或运行：node tools\dsh-patch-doctor.mjs --home <DSH_HOME> --repair"
    }
    $lines = @($text -split "\r?\n")
    $out = New-Object System.Collections.Generic.List[string]
    $removed = 0
    $i = 0
    while ($i -lt $lines.Count) {
        $line = $lines[$i]

        # insert 块：逐项过滤
        if ($line -match '^(\s*)-\s*insert:\s*$') {
            $blockIndent = $Matches[1].Length
            $blockEnd = $i + 1
            while ($blockEnd -lt $lines.Count) {
                $l = $lines[$blockEnd]
                if ($l.Trim().Length -gt 0 -and (Get-Indent $l) -le $blockIndent) { break }
                $blockEnd++
            }
            $blockLines = @($lines[$i..($blockEnd - 1)])
            # 按项切分（保留块头）
            $keptItems = New-Object System.Collections.Generic.List[string]
            $itemLines = New-Object System.Collections.Generic.List[string]
            for ($j = 1; $j -lt $blockLines.Count; $j++) {
                $bl = $blockLines[$j]
                if ($bl -match '^\s*-\s+id:\s*') {
                    if ($itemLines.Count -gt 0) {
                        $itemId = $null
                        for ($k = 0; $k -lt $itemLines.Count; $k++) {
                            if ($itemLines[$k] -match '^\s*-\s+id:\s*([A-Za-z0-9_.-]+)\s*$') { $itemId = $Matches[1]; break }
                        }
                        if ($itemId -and (Test-OurId $itemId)) {
                            $removed++
                            Write-Ok "已移除 patch 条目：$itemId"
                        } else {
                            foreach ($il in $itemLines) { $keptItems.Add($il) }
                        }
                        $itemLines.Clear()
                    }
                }
                $itemLines.Add($bl)
            }
            if ($itemLines.Count -gt 0) {
                $itemId = $null
                for ($k = 0; $k -lt $itemLines.Count; $k++) {
                    if ($itemLines[$k] -match '^\s*-\s+id:\s*([A-Za-z0-9_.-]+)\s*$') { $itemId = $Matches[1]; break }
                }
                if ($itemId -and (Test-OurId $itemId)) {
                    $removed++
                    Write-Ok "已移除 patch 条目：$itemId"
                } else {
                    foreach ($il in $itemLines) { $keptItems.Add($il) }
                }
            }
            if ($keptItems.Count -gt 0) {
                $out.Add($blockLines[0])
                foreach ($kl in $keptItems) { $out.Add($kl) }
            } else {
                Write-Ok '该 insert 块已空，整块移除'
            }
            $i = $blockEnd
            continue
        }

        # 顶层覆盖条目
        $match = [regex]::Match($line, $IdLineRegex)
        if ($match.Success -and $match.Groups[1].Length -eq 0 -and (Test-OurId $match.Groups[2].Value)) {
            $removed++
            Write-Ok "已移除 patch 条目：$($match.Groups[2].Value)"
            $i++
            while ($i -lt $lines.Count) {
                $l = $lines[$i]
                if ($l.Trim().Length -eq 0) { $i++; continue }
                if ((Get-Indent $l) -eq 0) { break }
                $i++
            }
            continue
        }

        $out.Add($line)
        $i++
    }

    if ($removed -eq 0) {
        Write-Ok 'patch 里没有本插件的条目'
    } else {
        # DSH 不接受「只剩注释」的 patch 文件：补一个 [] 占位
        $hasEntry = $false
        foreach ($line in $out) {
            $t = $line.Trim()
            if ($t.Length -gt 0 -and -not $t.StartsWith('#') -and $t -ne '[]') { $hasEntry = $true; break }
        }
        if (-not $hasEntry) {
            $out.Clear()
            $out.Add('[]')
        }
        $newText = (($out -join "`r`n").TrimEnd()) + "`r`n"
        if ($DryRun) {
            Write-Host "`n[DryRun] 以下内容将写入 $PatchFile`n" -ForegroundColor Yellow
            Write-Host $newText
        } else {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
            Copy-Item -LiteralPath $PatchFile -Destination "$PatchFile.bak-$stamp" -Force
            Write-Ok "已备份原文件 -> $PatchFile.bak-$stamp"
            [System.IO.File]::WriteAllText($PatchFile, $newText, $Utf8NoBom)
            if (-not (Test-PatchArray $newText)) {
                Copy-Item -LiteralPath "$PatchFile.bak-$stamp" -Destination $PatchFile -Force
                Fail "写出的 patch 不是顶层 YAML 数组，已回滚：$PatchFile"
            }
            Write-Ok 'patch 已写入'
            $changed = $true
        }
    }
}

# ---------------------------------------------------------------- 3. junctions
if ($KeepLink) {
    Write-Step '保留 node_modules 链接（-KeepLink）'
} else {
    Write-Step '清理 node_modules 链接'
    if (Remove-Junction $LinkPath) { $changed = $true }
    if (-not $KeepLegacy) {
        if (Remove-Junction $LegacyLink) { $changed = $true }
    }
}

if ($changed) {
    Write-Host "`n完成。重启 DeepSeek Harness 后插件即不再加载。`n" -ForegroundColor White
} else {
    Write-Host "`n没有需要改动的内容。`n" -ForegroundColor White
}
