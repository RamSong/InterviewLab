[CmdletBinding()]
param([ValidateSet('check','dev','build')][string]$Mode='build')
$ErrorActionPreference='Stop'
$project=Split-Path $PSScriptRoot -Parent
Push-Location $project
try{
    $node=Join-Path $env:APPDATA 'fnm\node-versions\v26.13.0\installation'
    if(Test-Path -LiteralPath (Join-Path $node 'npm.cmd')){$env:Path="$node;$env:Path"}
    $rust=Join-Path $HOME '.cargo\bin'
    if(Test-Path -LiteralPath (Join-Path $rust 'cargo.exe')){$env:Path="$rust;$env:Path"}
    if(!(Get-Command npm.cmd -ErrorAction SilentlyContinue)){throw '需要 Node.js（建议打开 PowerShell 后 fnm use 26.13.0）。'}
    if(!(Get-Command cargo.exe -ErrorAction SilentlyContinue)){throw '需要 Rust stable x86_64-pc-windows-msvc，以及 Visual Studio Build Tools 的 C++ 工具和 Windows SDK。'}
    function Run([string]$Program,[string[]]$Argv){
        & $Program @Argv
        if($LASTEXITCODE -ne 0){throw "$Program exit code: $LASTEXITCODE"}
    }
    Run 'npm.cmd' @('ci')
    if($Mode -eq 'dev'){Run 'npm.cmd' @('run','tauri','--','dev');return}
    Run 'npm.cmd' @('run','test')
    Run 'npm.cmd' @('run','build')
    if($Mode -eq 'check'){
        Push-Location (Join-Path $project 'src-tauri')
        try{Run 'cargo.exe' @('test','--locked')}finally{Pop-Location}
        return
    }
    Run 'npm.cmd' @('run','tauri','--','build','--target','x86_64-pc-windows-msvc')
    Write-Host '应用：src-tauri\target\x86_64-pc-windows-msvc\release\interviewlab-test.exe'
    Write-Host 'NSIS：src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\'
}finally{Pop-Location}
