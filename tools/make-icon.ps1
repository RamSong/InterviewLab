$ErrorActionPreference='Stop'
$dest=Join-Path (Split-Path $PSScriptRoot -Parent) 'src-tauri\icons\icon.ico'
New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
$w=32
$ms=[IO.MemoryStream]::new()
$bw=[IO.BinaryWriter]::new($ms)
$bw.Write([UInt16]0);$bw.Write([UInt16]1);$bw.Write([UInt16]1)
$bw.Write([Byte]$w);$bw.Write([Byte]$w);$bw.Write([Byte]0);$bw.Write([Byte]0)
$bw.Write([UInt16]1);$bw.Write([UInt16]32)
$bw.Write([UInt32](40+($w*$w*4)+($w*4)));$bw.Write([UInt32]22)
$bw.Write([UInt32]40);$bw.Write([Int32]$w);$bw.Write([Int32]($w*2));$bw.Write([UInt16]1);$bw.Write([UInt16]32)
1..6 | ForEach-Object { $bw.Write([UInt32]0) }
$h=@(5,9,15,10,6,11,4)
for($y=0;$y -lt $w;$y++){
    for($x=0;$x -lt $w;$x++){
        $a=if($x -lt 1 -or $y -lt 1 -or $x -gt 30 -or $y -gt 30){0}else{255}
        $col=27
        for($j=0;$j -lt $h.Length;$j++){if($x -in (6+3*$j),(7+3*$j) -and [Math]::Abs($y-15.5) -le ($h[$j]/2)){$col=242;break}}
        $bw.Write([Byte]$col);$bw.Write([Byte]$col);$bw.Write([Byte]$col);$bw.Write([Byte]$a)
    }
}
$bw.Write([Byte[]]::new($w*4))
[IO.File]::WriteAllBytes($dest,$ms.ToArray())
$bw.Dispose()
