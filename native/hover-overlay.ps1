param([Parameter(Mandatory=$true)][string]$StatePath, [Parameter(Mandatory=$true)][int]$ParentId)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HoverOverlayWindow {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetStyle(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW")] public static extern IntPtr SetStyle(IntPtr window, int index, IntPtr value);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
'@
# Use physical Win32 coordinates in this helper, never change Studio's DPI context.
[void][HoverOverlayWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

$window = New-Object System.Windows.Window
$window.WindowStyle = 'None'; $window.ResizeMode = 'NoResize'
$window.AllowsTransparency = $true; $window.Background = [System.Windows.Media.Brushes]::Transparent
$window.ShowActivated = $false; $window.ShowInTaskbar = $false; $window.Topmost = $true
$window.Width = 1; $window.Height = 1; $window.IsHitTestVisible = $false
$window.Add_SourceInitialized({
    $handle = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
    $style = [HoverOverlayWindow]::GetStyle($handle, -20).ToInt64()
    # Click-through tool window that never activates or intercepts Studio input.
    [void][HoverOverlayWindow]::SetStyle($handle, -20, [IntPtr]($style -bor 0x20 -bor 0x80 -bor 0x08000000))
})
$canvas = New-Object System.Windows.Controls.Canvas
$image = New-Object System.Windows.Controls.Image
$image.Stretch = 'Fill'; [void]$canvas.Children.Add($image)
$label = New-Object System.Windows.Controls.TextBlock
$label.FontSize = 15; $label.FontWeight = 'Bold'; $label.Padding = '6,3'
$label.Foreground = [System.Windows.Media.Brushes]::White
$label.Background = [System.Windows.Media.Brushes]::Black
[void]$canvas.Children.Add($label); $window.Content = $canvas
[System.Windows.Controls.Panel]::SetZIndex($label,10)
$annotations = New-Object System.Windows.Controls.Canvas
[void]$canvas.Children.Add($annotations)
$script:lastVersion = -1
$script:lastMode = ''
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(100)
$timer.Add_Tick({
    try {
        if (-not (Get-Process -Id $ParentId -ErrorAction SilentlyContinue)) { $window.Close(); return }
        if (-not (Test-Path -LiteralPath $StatePath)) { return }
        $state = [IO.File]::ReadAllText($StatePath) | ConvertFrom-Json
        if ($state.closed) { $window.Close(); return }
        if (-not $state.visible) { $window.Hide(); return }
        $owner = [IntPtr]([Convert]::ToInt64($state.owner.hwnd.Substring(2),16))
        $client = New-Object HoverOverlayWindow+Rect
        $origin = New-Object HoverOverlayWindow+Point
        if (-not [HoverOverlayWindow]::GetClientRect($owner,[ref]$client) -or
            -not [HoverOverlayWindow]::ClientToScreen($owner,[ref]$origin) -or
            $client.Right -le 0 -or $client.Bottom -le 0 -or $state.owner.qt_width -le 0 -or $state.owner.qt_height -le 0) { $window.Hide(); return }
        $scaleX = $client.Right / $state.owner.qt_width
        $scaleY = $client.Bottom / $state.owner.qt_height
        $physicalLeft = [int][Math]::Round($origin.X + $state.owner.offset_x*$scaleX)
        $physicalTop = [int][Math]::Round($origin.Y + $state.owner.offset_y*$scaleY)
        $physicalWidth = [int][Math]::Round($state.width*$scaleX)
        $physicalHeight = [int][Math]::Round($state.height*$scaleY)
        if (-not $window.IsVisible) { $window.Show() }
        $handle = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
        [void][HoverOverlayWindow]::SetWindowPos($handle,[IntPtr]::Zero,$physicalLeft,$physicalTop,$physicalWidth,$physicalHeight,0x14)
        $device = [System.Windows.PresentationSource]::FromVisual($window).CompositionTarget.TransformToDevice
        $layoutWidth = $physicalWidth/$device.M11; $layoutHeight = $physicalHeight/$device.M22
        $image.Width = $layoutWidth; $image.Height = $layoutHeight
        $mode = if ($state.mode) { $state.mode } else { 'hover' }
        $changed = $script:lastVersion -ne $state.version -or $script:lastMode -ne $mode
        $annotations.RenderTransform = New-Object System.Windows.Media.ScaleTransform(($scaleX/$device.M11),($scaleY/$device.M22))
        if ($changed) { $annotations.Children.Clear() }
        if ($mode -eq 'labels') {
            $image.Visibility = if ($state.colored) { 'Visible' } else { 'Hidden' }
            if ($changed) {
                foreach ($entry in $state.labels) {
                    $line = New-Object System.Windows.Shapes.Line
                    $line.X1 = $entry.anchor[0]; $line.Y1 = $entry.anchor[1]
                    $line.X2 = $entry.x+$entry.width/2; $line.Y2 = $entry.y+$entry.height/2
                    $line.Stroke = if ($state.colored) { [System.Windows.Media.BrushConverter]::new().ConvertFromString($entry.color_hex) } else { [System.Windows.Media.Brushes]::DeepSkyBlue }
                    $line.StrokeThickness = 1.2
                    [void]$annotations.Children.Add($line)
                }
                foreach ($entry in $state.labels) {
                    $text = New-Object System.Windows.Controls.TextBlock
                    $text.Text = $entry.text; $text.FontFamily = 'Consolas'; $text.FontSize = 12
                    $text.Foreground = if ($state.colored) { [System.Windows.Media.BrushConverter]::new().ConvertFromString($entry.text_color) } else { [System.Windows.Media.Brushes]::White }
                    $text.Padding = '3,1'
                    $box = New-Object System.Windows.Controls.Border
                    $box.Background = if ($state.colored) { [System.Windows.Media.BrushConverter]::new().ConvertFromString($entry.color_hex) } else { [System.Windows.Media.Brushes]::Black }
                    $box.BorderBrush = [System.Windows.Media.Brushes]::Black; $box.BorderThickness = 1
                    $box.Width = $entry.width; $box.Height = $entry.height; $box.Child = $text
                    [System.Windows.Controls.Canvas]::SetLeft($box,$entry.x); [System.Windows.Controls.Canvas]::SetTop($box,$entry.y)
                    [void]$annotations.Children.Add($box)
                }
            }
        } else { $image.Visibility = 'Visible' }
        if ($changed -and ($mode -ne 'labels' -or $state.colored)) {
            $bytes = [IO.File]::ReadAllBytes($state.mask)
            $maximum = if ($mode -eq 'labels') { 2400 } else { 900 }
            if ($state.pixel_width -lt 1 -or $state.pixel_height -lt 1 -or $state.pixel_width -gt $maximum -or $state.pixel_height -gt $maximum -or $bytes.Length -ne $state.pixel_width*$state.pixel_height*4) { throw 'Invalid overlay bitmap dimensions' }
            $bitmap = New-Object System.Windows.Media.Imaging.WriteableBitmap([int]$state.pixel_width, [int]$state.pixel_height, 96, 96, [System.Windows.Media.PixelFormats]::Pbgra32, $null)
            $rectangle = New-Object System.Windows.Int32Rect(0, 0, [int]$state.pixel_width, [int]$state.pixel_height)
            $bitmap.WritePixels($rectangle, $bytes, [int]($state.pixel_width*4), 0)
            $image.Source = $bitmap; $script:lastVersion = $state.version
        }
        $label.Text = $state.label
        $labelX = if ($mode -eq 'labels') { 8 } else { $state.label_x }
        $labelY = if ($mode -eq 'labels') { 8 } else { $state.label_y }
        [System.Windows.Controls.Canvas]::SetLeft($label, [Math]::Max(0,[Math]::Min($labelX*$scaleX/$device.M11,$layoutWidth-180)))
        [System.Windows.Controls.Canvas]::SetTop($label, [Math]::Max(0,[Math]::Min($labelY*$scaleY/$device.M22,$layoutHeight-32)))
        $script:lastVersion = $state.version; $script:lastMode = $mode
        if ($changed) {
            $window.UpdateLayout()
            $actual = New-Object HoverOverlayWindow+Rect
            [void][HoverOverlayWindow]::GetWindowRect($handle,[ref]$actual)
            $start = $image.PointToScreen((New-Object System.Windows.Point(0,0)))
            $end = $image.PointToScreen((New-Object System.Windows.Point($image.ActualWidth,$image.ActualHeight)))
            [IO.File]::WriteAllText($StatePath+'.status.json', (@{ visible=$window.IsVisible; mode=$mode; annotation_items=$annotations.Children.Count; version=$state.version; label=$label.Text; pixel_width=$state.pixel_width; pixel_height=$state.pixel_height; qt_to_physical=@($scaleX,$scaleY); wpf_to_physical=@($device.M11,$device.M22); physical_bounds=@($physicalLeft,$physicalTop,$physicalWidth,$physicalHeight); actual_window_bounds=@($actual.Left,$actual.Top,($actual.Right-$actual.Left),($actual.Bottom-$actual.Top)); image_screen_bounds=@($start.X,$start.Y,($end.X-$start.X),($end.Y-$start.Y)) } | ConvertTo-Json))
        }
    } catch { $window.Hide(); [IO.File]::WriteAllText($StatePath+'.error.txt', $_.Exception.ToString()) }
})
$window.Add_Closed({ $timer.Stop(); [System.Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvokeShutdown('Normal') })
$window.Show(); $window.Hide(); $timer.Start()
[System.Windows.Threading.Dispatcher]::Run()
