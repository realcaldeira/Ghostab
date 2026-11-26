param([string]$Mode = "status")

$silentFlag = "--silent-debugger-extension-api"
$dedicatedName = "Chrome Ghostab (sem faixa).lnk"
$shell = New-Object -ComObject WScript.Shell

function Get-ChromePath {
  $registered = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" -ErrorAction SilentlyContinue)."(default)"
  if ($registered -and (Test-Path $registered)) { return $registered }
  return "C:\Program Files\Google\Chrome\Application\chrome.exe"
}

function Get-UserShortcutFolders {
  return @(
    [Environment]::GetFolderPath("Desktop"),
    (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"),
    (Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar")
  ) | Where-Object { Test-Path $_ }
}

function Get-UserChromeShortcuts {
  foreach ($folder in Get-UserShortcutFolders) {
    foreach ($file in Get-ChildItem $folder -Filter "*.lnk" -Recurse -ErrorAction SilentlyContinue) {
      $shortcut = $shell.CreateShortcut($file.FullName)
      if ($shortcut.TargetPath -like "*chrome.exe") { $shortcut }
    }
  }
}

function Test-HasFlag($shortcut) {
  return $shortcut.Arguments -like "*$silentFlag*"
}

function Set-Flag($shortcut, [bool]$enabled) {
  $withoutFlag = ($shortcut.Arguments -replace [regex]::Escape($silentFlag), "").Trim() -replace "\s{2,}", " "
  $shortcut.Arguments = if ($enabled) { ($withoutFlag + " " + $silentFlag).Trim() } else { $withoutFlag }
  $shortcut.Save()
}

function Get-DedicatedPath {
  return Join-Path ([Environment]::GetFolderPath("Desktop")) $dedicatedName
}

function New-DedicatedShortcut {
  $chromePath = Get-ChromePath
  $shortcut = $shell.CreateShortcut((Get-DedicatedPath))
  $shortcut.TargetPath = $chromePath
  $shortcut.Arguments = "--profile-directory=`"Default`" $silentFlag"
  $shortcut.WorkingDirectory = Split-Path $chromePath
  $shortcut.IconLocation = "$chromePath,0"
  $shortcut.Description = "Chrome sem a faixa de depuração do Ghostab"
  $shortcut.Save()
}

function Show-Status {
  $running = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -notlike "*--type=*" } | Select-Object -First 1
  if (-not $running) {
    "Chrome aberto agora: não está aberto"
  } elseif ($running.CommandLine -like "*$silentFlag*") {
    "Chrome aberto agora: SEM a faixa de depuração (opção ativa)"
  } else {
    "Chrome aberto agora: COM a faixa de depuração (opção inativa)"
  }
  foreach ($shortcut in Get-UserChromeShortcuts) {
    $state = if (Test-HasFlag $shortcut) { "sem faixa" } else { "com faixa" }
    "  [$state] " + $shortcut.FullName
  }
}

switch ($Mode.ToLower()) {
  "on" {
    New-DedicatedShortcut
    "Atalho criado: " + (Get-DedicatedPath)
    "Feche todas as janelas do Chrome e abra por esse atalho para a faixa não aparecer."
  }
  "all" {
    New-DedicatedShortcut
    foreach ($shortcut in Get-UserChromeShortcuts) {
      if (-not (Test-HasFlag $shortcut)) { Set-Flag $shortcut $true }
    }
    "Opção aplicada a todos os atalhos do Chrome deste usuário. Feche todas as janelas do Chrome e abra de novo."
  }
  "off" {
    foreach ($shortcut in Get-UserChromeShortcuts) {
      if ((Test-HasFlag $shortcut) -and $shortcut.FullName -ne (Get-DedicatedPath)) { Set-Flag $shortcut $false }
    }
    if (Test-Path (Get-DedicatedPath)) { Remove-Item (Get-DedicatedPath) -Force }
    "Opção removida dos atalhos. Feche todas as janelas do Chrome e abra de novo para a faixa voltar."
  }
  "status" { }
  default {
    "Uso: silent-debugger.ps1 on | all | off | status"
    exit 1
  }
}
Show-Status
