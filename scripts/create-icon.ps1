Add-Type -AssemblyName System.Drawing

$assets = Join-Path $PSScriptRoot '..\assets'
[System.IO.Directory]::CreateDirectory($assets) | Out-Null
$frames = @()

foreach ($size in @(16, 24, 32, 48, 64, 128, 256)) {
    $bitmap = New-Object System.Drawing.Bitmap($size, $size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.ScaleTransform($size / 256.0, $size / 256.0)
    $background = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(15, 23, 42))
    $panel = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(30, 58, 80))
    $cyan = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(56, 189, 248))
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(241, 245, 249))
    $red = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(248, 63, 83))
    $border = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(56, 189, 248), 9)
    $check = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(52, 211, 153), 18)
    $check.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $check.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $check.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    try {
        $graphics.Clear([System.Drawing.Color]::Transparent)
        $graphics.FillEllipse($background, 4, 4, 248, 248)
        $graphics.FillRectangle($panel, 44, 60, 168, 130)
        $graphics.DrawRectangle($border, 44, 60, 168, 130)
        $graphics.DrawLine($border, 44, 91, 212, 91)
        $graphics.FillEllipse($cyan, 57, 71, 8, 8)
        $graphics.FillEllipse($cyan, 72, 71, 8, 8)
        $graphics.FillEllipse($cyan, 87, 71, 8, 8)
        $points = [System.Drawing.PointF[]]@(
            (New-Object System.Drawing.PointF(79, 139)),
            (New-Object System.Drawing.PointF(111, 166)),
            (New-Object System.Drawing.PointF(166, 116))
        )
        $graphics.DrawLines($check, $points)
        $graphics.FillEllipse($background, 166, 166, 66, 66)
        $graphics.FillEllipse($white, 174, 174, 50, 50)
        $graphics.FillEllipse($red, 180, 180, 38, 38)
        $stream = New-Object System.IO.MemoryStream
        try {
            $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
            $frames += ,$stream.ToArray()
        } finally {
            $stream.Dispose()
        }
        if ($size -eq 256) {
            $bitmap.Save((Join-Path $assets 'qa-skill-recorder.png'), [System.Drawing.Imaging.ImageFormat]::Png)
        }
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
        $background.Dispose()
        $panel.Dispose()
        $cyan.Dispose()
        $white.Dispose()
        $red.Dispose()
        $border.Dispose()
        $check.Dispose()
    }
}

# An ICO directory points to PNG frames for each Windows display size.
$output = [System.IO.File]::Create((Join-Path $assets 'qa-skill-recorder.ico'))
$writer = New-Object System.IO.BinaryWriter($output)
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$frames.Count)
    $offset = 6 + 16 * $frames.Count
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    for ($i = 0; $i -lt $frames.Count; $i++) {
        $dimension = if ($sizes[$i] -eq 256) { 0 } else { $sizes[$i] }
        $writer.Write([byte]$dimension)
        $writer.Write([byte]$dimension)
        $writer.Write([byte]0)
        $writer.Write([byte]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([uint32]$frames[$i].Length)
        $writer.Write([uint32]$offset)
        $offset += $frames[$i].Length
    }
    foreach ($frame in $frames) {
        $writer.Write([byte[]]$frame)
    }
} finally {
    $writer.Dispose()
    $output.Dispose()
}
Write-Output "Icone criado em $assets"
