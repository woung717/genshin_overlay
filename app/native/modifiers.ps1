$ErrorActionPreference = 'Stop'
Add-Type @'
using System.Runtime.InteropServices;
public static class GenshinOverlayKeys {
    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int key);
}
'@
$previous = -1
$ticks = 0
while ($true) {
    $state = 0
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x11) -lt 0) { $state = $state -bor 1 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x10) -lt 0) { $state = $state -bor 2 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x12) -lt 0) { $state = $state -bor 4 }
    if (([GenshinOverlayKeys]::GetAsyncKeyState(0x5B) -lt 0) -or ([GenshinOverlayKeys]::GetAsyncKeyState(0x5C) -lt 0)) { $state = $state -bor 8 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x01) -lt 0) { $state = $state -bor 16 }
    if ([GenshinOverlayKeys]::GetAsyncKeyState(0x02) -lt 0) { $state = $state -bor 32 }
    if ($state -ne $previous -or $ticks -ge 12) {
        [Console]::Out.WriteLine($state)
        [Console]::Out.Flush()
        $previous = $state
        $ticks = 0
    }
    $ticks++
    Start-Sleep -Milliseconds 8
}
