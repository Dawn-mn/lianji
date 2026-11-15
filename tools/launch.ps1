# 一起看 · 启动器
# 作用：如果服务没在跑就静默拉起 node.js，然后打开浏览器，缩成托盘图标。
# 全部只用 Windows 自带能力（PowerShell + WinForms），不装任何依赖。

param(
  [switch]$NoBrowser,   # 只起服务，不开浏览器
  [switch]$NoTray,      # 不驻留托盘（调试用）
  [int]$Port = 8080
)

$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$base = "http://127.0.0.1:$Port"
$log  = Join-Path $PSScriptRoot 'launcher.log'

function Write-Log($msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $msg
  Add-Content -Path $log -Value $line -Encoding UTF8
}

function Test-Alive {
  try {
    $r = Invoke-WebRequest "$base/api/health" -UseBasicParsing -TimeoutSec 2
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

function Get-ServerPid {
  try {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
    return $c.OwningProcess
  } catch {
    $m = (netstat -ano | Select-String ":$Port\s+.*LISTENING") | Select-Object -First 1
    if ($m) { return [int](($m.ToString() -split '\s+')[-1]) }
    return 0
  }
}

# ---------- 1. 服务已经在跑：直接开浏览器 ----------
if (Test-Alive) {
  Write-Log "服务已在运行，直接打开浏览器"
  if (-not $NoBrowser) { Start-Process $base }
  if ($NoTray) { exit 0 }
} else {
  # ---------- 2. 拉起服务 ----------
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    [System.Windows.Forms.MessageBox]::Show(
      "没找到 node。请先装 Node.js（https://nodejs.org），再双击启动。",
      "一起看 · 启动失败") | Out-Null
    exit 1
  }

  if (-not (Test-Path (Join-Path $root 'node_modules'))) {
    Write-Log "首次运行，安装依赖"
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'npm install' -WorkingDirectory $root -Wait -WindowStyle Hidden
  }

  Write-Log "启动 node server.js"
  Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $root 'server.out.log') `
    -RedirectStandardError  (Join-Path $root 'server.err.log')

  $ok = $false
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 600
    if (Test-Alive) { $ok = $true; break }
  }
  if (-not $ok) {
    [System.Windows.Forms.MessageBox]::Show(
      "服务没起来。看一下 server.err.log（就在项目目录里），常见原因是 8080 端口被别的程序占了。",
      "一起看 · 启动失败") | Out-Null
    exit 1
  }
  Write-Log "服务已就绪"
  if (-not $NoBrowser) { Start-Process $base }
}

if ($NoTray) { exit 0 }

# ---------- 3. 托盘 ----------
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Application
$tray.Text = "一起看 · 放映厅（右键菜单）"
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$miOpen = $menu.Items.Add("打开小屋")
$miOpen.add_Click({ Start-Process $base })

$miTheater = $menu.Items.Add("打开放映厅")
$miTheater.add_Click({ Start-Process "$base/theater.html" })

$miAddr = $menu.Items.Add("复制手机地址（扫码/微信发过去）")
$miAddr.add_Click({
  try {
    $d = Invoke-RestMethod "$base/api/links" -TimeoutSec 3
    $lan = $d.links | Where-Object { $_.url -notmatch '127\.0\.0\.1' } | Select-Object -First 1
    $addr = if ($lan) { $lan.url } else { $d.links[0].url }
    Set-Clipboard -Value $addr
    $tray.ShowBalloonTip(2000, "已复制", $addr, [System.Windows.Forms.ToolTipIcon]::Info)
  } catch {
    $tray.ShowBalloonTip(2000, "复制失败", "服务可能已经停了", [System.Windows.Forms.ToolTipIcon]::Warning)
  }
})

$miLog = $menu.Items.Add("查看日志")
$miLog.add_Click({ Start-Process notepad.exe (Join-Path $root 'server.out.log') })

$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null

$miExit = $menu.Items.Add("退出（停止服务）")
$miExit.add_Click({
  $p = Get-ServerPid
  if ($p -gt 0) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }
  Write-Log "退出，已停止服务 pid=$p"
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

$tray.ContextMenuStrip = $menu
$tray.add_MouseDoubleClick({ Start-Process $base })
$tray.ShowBalloonTip(1500, "一起看已就绪", "双击托盘图标打开小屋", [System.Windows.Forms.ToolTipIcon]::None)

# 托盘必须有个消息循环才活着
[System.Windows.Forms.Application]::Run()
