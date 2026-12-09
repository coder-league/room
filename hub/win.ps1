# Input helper for the room hub. Reads one command per line from the hub.
# move dx dy | click l|r | scroll dy dx | text <base64> | key <vk> | wake | focus | vol 0..1
$ErrorActionPreference = 'Continue'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, System.Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, System.Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref System.Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }

public static class RoomInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
  // keeps the pc from going to sleep while the hub runs. the screen can still turn off.
  public static void KeepAwake() { SetThreadExecutionState(0x80000001); }

  static void Send(INPUT[] a) { SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT M(int dx, int dy, uint data, uint flags) { var i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags; return i; }
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }

  public static void Move(int dx, int dy) { Send(new[] { M(dx, dy, 0, 0x0001) }); }
  public static void Click(bool right) { Send(right ? new[] { M(0, 0, 0, 0x0008), M(0, 0, 0, 0x0010) } : new[] { M(0, 0, 0, 0x0002), M(0, 0, 0, 0x0004) }); }
  public static void Scroll(int dy, int dx) {
    if (dy != 0) Send(new[] { M(0, 0, unchecked((uint)dy), 0x0800) });
    if (dx != 0) Send(new[] { M(0, 0, unchecked((uint)dx), 0x01000) });
  }
  public static void Key(ushort vk) {
    uint ext = (vk >= 33 && vk <= 46) ? 1u : 0u; // arrows, home, end, delete need the extended flag
    Send(new[] { K(vk, 0, ext), K(vk, 0, ext | 0x0002) });
  }
  public static void Text(string s) {
    foreach (char c in s) {
      if (c == '\n') { Key(13); continue; }
      if (c == '\r') continue;
      Send(new[] { K(0, c, 0x0004), K(0, c, 0x0004 | 0x0002) }); // unicode, so any character types correctly
    }
  }
  public static void Wake() { Move(1, 0); Move(-1, 0); }
  static IAudioEndpointVolume Vol() {
    var en = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev = null; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume v = null; var id = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref id, 23, 0, out v)); return v;
  }
  public static float GetVolume() { float f = 0; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out f)); return f; }
  public static void SetVolume(float f) { var v = Vol(); Marshal.ThrowExceptionForHR(v.SetMasterVolumeLevelScalar(f, Guid.Empty)); v.SetMute(false, Guid.Empty); }
  public static void Focus(IntPtr h) {
    Send(new[] { K(0x12, 0, 0), K(0x12, 0, 0x0002) }); // tapping alt lets us take focus
    ShowWindow(h, 9); SetForegroundWindow(h);
  }
}
"@

function Say($t) { [Console]::Out.WriteLine($t); [Console]::Out.Flush() }
function Report-Volume { try { Say ("vol {0:0.00}" -f [RoomInput]::GetVolume()) } catch { } }
[RoomInput]::KeepAwake()
Report-Volume
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $p = $line.Split(' ')
  try {
    switch ($p[0]) {
      'move'   { [RoomInput]::Move([int]$p[1], [int]$p[2]) }
      'click'  { [RoomInput]::Click($p[1] -eq 'r') }
      'scroll' { [RoomInput]::Scroll([int]$p[1], [int]$p[2]) }
      'text'   { [RoomInput]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))) }
      'key'    { [RoomInput]::Key([uint16]$p[1]) }
      'wake'   { [RoomInput]::Wake() }
      'focus'  {
        $w = Get-Process msedge, chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1
        if ($w) { [RoomInput]::Focus($w.MainWindowHandle) }
      }
      'getvol' { Report-Volume }
      'vol'    { [RoomInput]::SetVolume([float]$p[1]); Report-Volume }
    }
  } catch { Say "error $($_.Exception.Message)" }
}
