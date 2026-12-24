#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Mio'
$saved = Join-Path $root 'studio-host'
$url = 'http://127.0.0.1:19421'
$target = $args[0]
if ($target -in @('-h', '--help')) {
    Write-Host '用法：连接工作台.cmd [目标 | --change]。可用 SSH 别名、用户名@主机或用户名@主机:/绝对路径/view.sock。'
    return
}
if (-not $target -and [IO.File]::Exists($saved)) { $target = [IO.File]::ReadAllText($saved).Trim() }
if (-not $target -or $target -eq '--change') {
    Write-Host '连接已运行 Mio 工作台的电脑。请只在受信任的个人设备上使用。'
    $target = Read-Host '粘贴工作台连接地址，或输入 SSH 别名、用户名@主机'
}
if ($target -cmatch '^(?<destination>([a-zA-Z0-9_.][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*)(:(?<socket>/[a-zA-Z0-9_./-]+/view[.]sock))?$') {
    $destination = $Matches.destination
    $socket = $Matches.socket
    $endpoint = if ($socket) { $socket } else { '127.0.0.1:19421' }
} else {
    throw '请输入 SSH 别名或用户名@主机。自定义端口或 IPv6 请使用 SSH 别名。'
}
$unavailable = if ($socket) {
    '临时连接不可用。请在运行 Mio 的 Mac 上打开「共享与设备 → 在另一台电脑继续对话」，确认已开启临时连接，再重新运行本脚本。地址有变时加 --change。'
} else {
    '请确认工作台正在运行、连接地址有效且 SSH 允许转发。'
}
function Test-MioStudio {
    $check = [Net.WebRequest]::Create("$url/health")
    $check.Proxy = $null
    $check.AllowAutoRedirect = $false
    $check.Timeout = 6000
    try {
        $result = $check.GetResponse()
        try {
            if ($result.StatusCode -ne 200 -or $result.Headers['X-Dual-Pid'] -notmatch '^\d+$') {
                throw '未识别到 Mio 工作台。'
            }
        } finally { $result.Close() }
        return $true
    } catch [Net.WebException] {
        if ($_.Exception.Status -eq [Net.WebExceptionStatus]::ConnectFailure) { return $false }
        throw $unavailable
    }
}
$ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
if (-not (Test-Path $ssh)) { throw '请在 Windows 可选功能中安装 OpenSSH 客户端。' }
if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 19421) {
    throw '本机 19421 已占用，请先关闭本机工作台或已有连接。'
}
$options = @('-NTax','-S','none','-o','ControlMaster=no','-o','PermitLocalCommand=no','-o','RemoteCommand=none',
    '-o','GatewayPorts=no','-o','ExitOnForwardFailure=yes','-o','StrictHostKeyChecking=ask',
    '-o','ConnectTimeout=15','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=3')
$config = & $ssh -G @options $destination
if ($LASTEXITCODE -ne 0) { throw '请检查 SSH 配置。' }
if ($config -match '^(localforward|remoteforward|dynamicforward) |^clearallforwardings yes$') {
    throw '该 SSH 配置包含其他端口转发或禁用了转发，请使用单独的 SSH 别名。'
}
Write-Host "Mio · 正在连接 $destination 。首次连接请核对 SSH 主机指纹。"
$options += @('-L',"127.0.0.1:19421:$endpoint",$destination)
$tunnel = Start-Process -FilePath $ssh -ArgumentList $options -NoNewWindow -PassThru
try {
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while ($true) {
        if ($tunnel.HasExited) { throw '连接失败，请检查主机地址和授权。可用 --change 更换主机。' }
        if (Test-MioStudio) { break }
        if ([DateTime]::UtcNow -ge $deadline) { throw '等待 SSH 登录超时。' }
        Start-Sleep -Milliseconds 400
    }
    [void][IO.Directory]::CreateDirectory($root)
    [IO.File]::WriteAllText($saved, $target)
    $page = "$url/?mio=remote#board"
    Write-Host "已连接 $target · $page"
    Write-Host '保留此窗口，按 Ctrl+C 断开。更换主机时运行本脚本并加 --change。'
    Start-Process $page
    # A local forward can outlive the temporary socket on the workstation.
    if ($socket) {
        while (-not $tunnel.WaitForExit(10000)) {
            if (-not (Test-MioStudio)) { throw $unavailable }
        }
    } else {
        Wait-Process -InputObject $tunnel
    }
    if ($tunnel.ExitCode -ne 0) { throw '连接已断开，重新运行即可连接原工作台。' }
} finally {
    if (-not $tunnel.HasExited) { $tunnel.Kill() }
}
