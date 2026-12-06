param(
    [Parameter(Mandatory = $true)][UInt64]$Hwnd,
    [switch]$Topmost
)

$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class GenshinOverlayWindow {
    // Marshal.SetLastWin32Error는 protected 메서드라 Windows PowerShell에서
    // 호출할 수 없다. 같은 일을 하는 kernel32 SetLastError를 직접 부른다.
    [DllImport("kernel32.dll")]
    public static extern void SetLastError(uint dwErrCode);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
}
'@

$GWL_EXSTYLE = -20
$WS_EX_NOACTIVATE = 0x08000000
$WS_EX_TOOLWINDOW = 0x00000080
# WS_EX_TRANSPARENT is intentionally never set here. Electron's
# setIgnoreMouseEvents already toggles click-through; forcing the bit would
# leave the overlay unable to receive the Ctrl+Shift clicks that open it.
$HWND_TOPMOST = [IntPtr]::new(-1)
$SWP_NOSIZE = 0x0001
$SWP_NOMOVE = 0x0002
$SWP_NOACTIVATE = 0x0010

try {
    $window = [IntPtr][Int64]$Hwnd

    # Clear the shared last-error slot so a legitimately zero ex-style can be
    # distinguished from an invalid HWND.
    [GenshinOverlayWindow]::SetLastError(0)
    $style = [GenshinOverlayWindow]::GetWindowLongPtr($window, $GWL_EXSTYLE).ToInt64()
    if ($style -eq 0) {
        $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($code -ne 0) { throw "GetWindowLongPtr failed (Win32 $code)" }
    }

    $updated = $style -bor $WS_EX_NOACTIVATE -bor $WS_EX_TOOLWINDOW
    [GenshinOverlayWindow]::SetLastError(0)
    $previous = [GenshinOverlayWindow]::SetWindowLongPtr($window, $GWL_EXSTYLE, [IntPtr]$updated).ToInt64()
    if ($previous -eq 0) {
        $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        if ($code -ne 0) { throw "SetWindowLongPtr failed (Win32 $code)" }
    }

    if ($Topmost) {
        $flags = $SWP_NOMOVE -bor $SWP_NOSIZE -bor $SWP_NOACTIVATE
        if (-not [GenshinOverlayWindow]::SetWindowPos($window, $HWND_TOPMOST, 0, 0, 0, 0, $flags)) {
            throw "SetWindowPos failed (Win32 $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
        }
    }

    Write-Output 'ok'
} catch {
    [Console]::Error.WriteLine("overlay-windows: $($_.Exception.Message)")
    exit 1
}
