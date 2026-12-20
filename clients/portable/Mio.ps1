#Requires -Version 5.1
# Mio model client for Windows. No changes to the user's Codex config.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw '此脚本用于 Windows。Mac 和 Linux 请使用同目录的 mio。' }
$directory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Dual\ModelClient'
$device = Join-Path $directory 'device.dpapi'
$bundle = Join-Path $PSScriptRoot 'Mio.device'
$action = $args[0]
$forward = $args

function Get-DualText([Security.SecureString]$secret) {
    [System.Net.NetworkCredential]::new('Dual', $secret).Password
}
function Get-DualOrigin([string]$url) {
    $origin = $url.TrimEnd('/') -creplace '/(v1|backend-api/codex)$', ''
    if ($origin -cnotmatch '^(https://[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?|http://127\.0\.0\.1)(:[0-9]{1,5})?$') {
        throw '请输入 HTTPS 网关地址，可带 /v1 或 /backend-api/codex。'
    }
    return $origin
}
function Save-DualDevice {
    $choice = $null
    $speed = "default"
    $bundled = [IO.File]::Exists($bundle)
    if ($bundled) {
        if ([IO.File]::GetAttributes($bundle) -band [IO.FileAttributes]::ReparsePoint) {
            throw '请在自己的电脑上重新解压设备接入包。'
        }
        $block = [IO.File]::ReadAllText($bundle)
    } elseif ([Console]::IsInputRedirected) {
        $block = [Console]::In.ReadToEnd()
    } else {
        Write-Host 'Mio · 首次连接或更换授权。请确认配置来自可信的管理端。'
        $choice = Get-DualText (Read-Host '复制整套配置后，按回车读取剪贴板。手动填写请输入 m' -AsSecureString)
        if ($choice -eq '') {
            $block = Get-Clipboard -Raw
        } elseif ($choice -clike 'OPENAI_BASE_URL=*') {
            $remaining = 1..4 | ForEach-Object { Get-DualText (Read-Host -AsSecureString) }
            if ($remaining[3] -clike 'SERVICE_TIER=*') {
                $remaining += Get-DualText (Read-Host -AsSecureString)
            }
            $block = (@($choice) + $remaining) -join "`n"
        } elseif ($choice -eq 'm') {
            $site = Get-DualOrigin (Read-Host '网关地址')
            $key = Get-DualText (Read-Host '设备密钥（隐藏输入）' -AsSecureString)
            $modelId = 'gpt-6.3-astra'
        } else {
            throw '请在管理端复制整套配置，然后按回车读取剪贴板。'
        }
    }
    if ($choice -ne 'm') {
        $lines = ([string]$block).TrimEnd([char[]]"`r`n") -split '\r?\n'
        if ($lines.Count -notin @(5, 6) -or $lines[0] -cnotlike 'OPENAI_BASE_URL=*' -or
            $lines[1] -cnotlike 'OPENAI_API_KEY=*' -or $lines[3] -cnotlike 'MODEL=*' -or
            $lines[-1] -cne 'WIRE_API=responses') { throw '请使用「复制整套配置」的原文。' }
        if ($lines.Count -eq 6) {
            if ($lines[4] -cnotmatch '^SERVICE_TIER=(fast|default)$') { throw '请选择标准速度或 Fast。' }
            $speed = $lines[4].Substring('SERVICE_TIER='.Length)
        }
        $site = Get-DualOrigin ($lines[0] -creplace '^OPENAI_BASE_URL=', '')
        if ($lines[0] -cne "OPENAI_BASE_URL=$site/v1" -or $lines[2] -cne "CODEX_BASE_URL=$site/backend-api/codex") {
            throw '两个接口地址不一致，请重新复制配置。'
        }
        $key = $lines[1] -creplace '^OPENAI_API_KEY=', ''
        $modelId = $lines[3] -creplace '^MODEL=', ''
    }
    if ($key -cnotmatch '^dual-api-[A-Za-z0-9_-]{24,128}$') { throw '请使用在 Mio 生成的设备密钥。' }
    if ($modelId -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$') { throw '模型名称不正确。' }
    # Windows DPAPI binds the whole profile to the current user.
    $secure = ConvertTo-SecureString "$site/backend-api/codex`n$modelId`n$key`n$speed" -AsPlainText -Force
    $encrypted = ConvertFrom-SecureString -SecureString $secure
    [void][IO.Directory]::CreateDirectory($directory)
    [IO.File]::WriteAllText($device, $encrypted, [Text.Encoding]::ASCII)
    if ($bundled) {
        [IO.File]::Delete($bundle)
        [Console]::Error.WriteLine("Mio · 已接入 $site（$modelId）。在 Codex 用 /model 切换模型。原始压缩包含密钥，请妥善保存或删除。")
    } else {
        [Console]::Error.WriteLine("Mio · 已导入 $site（$modelId）。请清空含密钥的剪贴板。")
    }
}

if ($action -in @('--help', '-h')) {
    Write-Host @'
Mio · 在当前项目启动 Codex
  .\Mio.ps1                   首次导入，之后直接启动
  .\Mio.ps1 -C D:\Work        指定项目，也可传入 resume 等 Codex 参数
  .\Mio.ps1 --setup           导入或更换配置
  .\Mio.ps1 --status          查看地址、模型和速度
  .\Mio.ps1 --fast            本次请求 Fast，可能增加额度消耗
  .\Mio.ps1 --standard        本次使用标准速度
  .\Mio.ps1 --clear           清除此设备的配置
双击 Mio.cmd 选择项目。设备专属包自动导入，通用包可使用「复制整套配置」。
在 Codex 中使用 /model 查看和切换可用模型。
清除配置不会撤销授权。要停用密钥，请在管理端「设备密钥」中撤销。
'@
    return
}
if ($action -eq '--clear') {
    [IO.File]::Delete($device)
    Write-Host 'Mio · 本机接入配置已清除。'
    return
}
if ($action -eq '--setup') { Save-DualDevice; return }
if ($action -eq '--open') {
    Add-Type -AssemblyName System.Windows.Forms
    $picker = New-Object System.Windows.Forms.FolderBrowserDialog
    try {
        $picker.Description = 'Mio · 选择要用 Codex 打开的项目'
        if ($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { return }
        $forward = @('-C', $picker.SelectedPath)
    } finally {
        $picker.Dispose()
    }
}
if ($action -notin @('--status', '__dual_auth') -and [IO.File]::Exists($bundle)) {
    Save-DualDevice
}
if (-not [IO.File]::Exists($device)) {
    if ($action -in @('--status', '__dual_auth')) { throw '尚未导入配置。' }
    Save-DualDevice
}
try {
    $credential = ConvertTo-SecureString -String ([IO.File]::ReadAllText($device))
    $entry = (Get-DualText $credential).Split([char]10)
} catch { throw '无法使用当前 Windows 用户解密授权，请重新运行 Mio.ps1 --setup。' }
$endpoint = $entry[0]
$model = $entry[1]
if ($action -eq '__dual_auth') {
    if ([Console]::IsOutputRedirected -and $args[1] -ceq $endpoint) {
        [Console]::Out.WriteLine($entry[2])
        return
    }
    throw '授权仅供同一地址的 Codex 进程读取。'
}
$tier = if ($entry.Count -gt 3) { $entry[3] } else { 'default' }
$entry = $null
if ($tier -cnotmatch '^(fast|default)$') { throw '请选择标准速度或 Fast。' }
if ($action -eq '--status') { Write-Host "Mio · $endpoint · $model · $tier"; return }
if ($action -in @('--fast','--standard')) {
    $tier = if ($action -eq '--fast') { 'fast' } else { 'default' }
    $forward = @($args | Select-Object -Skip 1)
}

$codexApp = Get-Command -Name 'codex.exe','codex.cmd' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $codexApp) { throw '找不到 Codex CLI，请先安装并确认 codex --version 可用。' }
$psExe = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
if ($PSCommandPath.Contains("'''")) { throw '请将接入包移到不含连续三个单引号的文件夹。' }
$provider = 'model_providers.dual_client'
$authArgs = "['-NoProfile','-NonInteractive','-File','''$PSCommandPath''','__dual_auth','$endpoint']"
$cliArgs = @(
    '-c', "model_provider='dual_client'", '-c', "model='$model'",
    '-c', "service_tier='$tier'",
    '-c', 'features.api_key_model_discovery=true', '-c', "$provider.name='openai'",
    '-c', "$provider.base_url='$endpoint'", '-c', "$provider.model_catalog_url='$endpoint/models'",
    '-c', "$provider.wire_api='responses'", '-c', "$provider.supports_websockets=true",
    '-c', "$provider.auth.command='''$psExe'''", '-c', "$provider.auth.args=$authArgs"
)
$previous = @{}
try {
    foreach ($name in @('OPENAI_API_KEY','OPENAI_BASE_URL','CODEX_API_KEY','CODEX_BASE_URL')) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    & $codexApp.Source @cliArgs @forward
    $code = $LASTEXITCODE
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
}
exit $code
