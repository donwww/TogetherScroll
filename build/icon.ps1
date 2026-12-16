Add-Type -AssemblyName System.Drawing
$bitmap = [System.Drawing.Bitmap]::new(256,256)
$g = [System.Drawing.Graphics]::FromImage($bitmap)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([System.Drawing.Color]::Transparent)
$path = [System.Drawing.Drawing2D.GraphicsPath]::new()
$path.AddArc(4,4,108,108,180,90)
$path.AddArc(144,4,108,108,270,90)
$path.AddArc(144,144,108,108,0,90)
$path.AddArc(4,144,108,108,90,90)
$path.CloseFigure()
$g.FillPath([System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(32,33,36)),$path)
foreach ($y in 62,131) {
    $c = if ($y -eq 62) { [System.Drawing.Color]::White } else { [System.Drawing.Color]::FromArgb(90,226,179) }
    $p=[System.Drawing.Pen]::new($c,24)
    $p.StartCap='Round'; $p.EndCap='Round'; $p.LineJoin='Round'
    $g.DrawLines($p,[System.Drawing.Point[]]@([System.Drawing.Point]::new(69,$y),[System.Drawing.Point]::new(128,($y+55)),[System.Drawing.Point]::new(187,$y)))
    $p.Dispose()
}
$png = [System.IO.MemoryStream]::new()
$bitmap.Save($png,[System.Drawing.Imaging.ImageFormat]::Png)
$file = [System.IO.BinaryWriter]::new([System.IO.File]::Create((Join-Path $PSScriptRoot 'app.ico')))
$file.Write([byte[]]@(0,0,1,0,1,0,0,0,0,0,1,0,32,0))
$file.Write([int]$png.Length)
$file.Write(22)
$file.Write($png.ToArray())
$file.Dispose()
$png.Dispose()
$path.Dispose()
$g.Dispose()
$bitmap.Dispose()
