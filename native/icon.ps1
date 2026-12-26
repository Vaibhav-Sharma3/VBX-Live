$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
[IO.Directory]::CreateDirectory("$root\build") | Out-Null
$image=[Drawing.Bitmap]::new("$PSScriptRoot\logo.png")
$sizes=16,24,32,48,64,128,256
$icon=[IO.BinaryWriter]::new([IO.File]::Create("$root\build\vbx.ico"))
try {
    $icon.Write([byte[]]@(0,0,1,0,$sizes.Count,0))
    $offset=6+16*$sizes.Count
    $frames=@()
    foreach ($size in $sizes) {
        $bitmap=[Drawing.Bitmap]::new($size,$size)
        $graphic=[Drawing.Graphics]::FromImage($bitmap)
        $graphic.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphic.PixelOffsetMode=[Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $graphic.DrawImage($image,[Drawing.Rectangle]::new(0,0,$size,$size),210,210,660,660,[Drawing.GraphicsUnit]::Pixel)
        $ms=[IO.MemoryStream]::new()
        $bitmap.Save($ms,[Drawing.Imaging.ImageFormat]::Png)
        $bytes=$ms.ToArray()
        $frames+=,$bytes
        if ($size -eq 256) { [IO.File]::WriteAllBytes("$root\web\assets\vbx.png",$bytes) }
        $w=$size % 256
        $icon.Write([byte[]]@($w,$w,0,0,1,0,32,0))
        $icon.Write([int]$bytes.Length)
        $icon.Write([int]$offset)
        $offset+=$bytes.Length
        $graphic.Dispose()
        $ms.Dispose()
        $bitmap.Dispose()
    }
    foreach($bytes in $frames){$icon.Write([byte[]]$bytes)}
} finally { $icon.Dispose(); $image.Dispose() }
