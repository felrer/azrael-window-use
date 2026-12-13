# Passive recorder for cursor and focus problems while Window Use is in use.
# It installs no input hooks, sends no input and records no keys, window titles
# or screen content. Physical mouse motion is read through Raw Input.
#   Ctrl+Alt+F9  two cursors overlap
#   Ctrl+Alt+F10 cursor jumped
#   Ctrl+Alt+F11 focus did not come back
#   Ctrl+Alt+F8  stop recording
param([string]$OutputDirectory = (Join-Path $PSScriptRoot '..\artifacts\verification\pointer-trace'))
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$file = Join-Path (Resolve-Path $OutputDirectory) ('trace-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.jsonl')
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.IO; using System.Runtime.InteropServices; using System.Text;
public static class PointerRecorder {
  [StructLayout(LayoutKind.Sequential)] struct P { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct R { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w, l; public uint t; public P p; }
  [StructLayout(LayoutKind.Sequential)] struct GTI { public int cb, flags; public IntPtr active, focus, capture, menu, move, caret; public R rc; }
  [StructLayout(LayoutKind.Sequential)] struct RID { public ushort page, usage; public uint flags; public IntPtr target; }
  [StructLayout(LayoutKind.Sequential)] struct HDR { public uint type, size; public IntPtr device, wparam; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSE { public ushort flags, pad; public ushort buttons, data; public uint raw; public int dx, dy; public uint extra; }
  [StructLayout(LayoutKind.Sequential)] struct RAW { public HDR h; public MOUSE m; }
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowExW(uint ex, string c, string n, uint s, int x, int y, int w, int h, IntPtr p, IntPtr m, IntPtr i, IntPtr l);
  [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(RID[] d, uint n, uint s);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr h, uint c, out RAW d, ref uint s, uint hs);
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mod, uint vk);
  [DllImport("user32.dll")] static extern bool PeekMessageW(out MSG m, IntPtr h, uint a, uint b, uint r);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref MSG m);
  [DllImport("user32.dll")] static extern uint MsgWaitForMultipleObjects(uint n, IntPtr h, bool all, uint ms, uint mask);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out P p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, string n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint t, ref GTI g);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("kernel32.dll")] static extern bool Beep(uint f, uint d);
  class Sample { public long t; public P c; public string overlays; public string fg; public int rawN, dx, dy; }
  static StreamWriter o; static readonly Queue<Sample> ring = new Queue<Sample>(); static readonly Stopwatch sw = Stopwatch.StartNew();
  static readonly DateTime zero = DateTime.UtcNow;
  static string Iso(long t) { return zero.AddMilliseconds(t).ToString("yyyy-MM-ddTHH:mm:ss.fffZ"); }
  static string Esc(string s) { return (s ?? "").Replace("\\", "/").Replace("\"", "'"); }
  static void Write(long t, string ev, string rest) { o.WriteLine("{\"ts\":\"" + Iso(t) + "\",\"event\":\"" + ev + "\"" + (rest.Length > 0 ? "," + rest : "") + "}"); o.Flush(); }
  static readonly Dictionary<uint, string> names = new Dictionary<uint, string>();
  static string Name(uint pid) { string n; if (names.TryGetValue(pid, out n)) return n; try { n = Process.GetProcessById((int)pid).ProcessName; } catch { n = "?"; } if (names.Count > 500) names.Clear(); names[pid] = n; return n; }
  static string Foreground() {
    var h = GetForegroundWindow(); if (h == IntPtr.Zero) return "none"; uint pid; var th = GetWindowThreadProcessId(h, out pid);
    var s = new StringBuilder(96); GetClassNameW(h, s, 96); var g = new GTI(); g.cb = Marshal.SizeOf(typeof(GTI)); GetGUIThreadInfo(th, ref g);
    return Name(pid) + ":" + pid + ":" + h.ToInt64().ToString("x") + ":" + Esc(s.ToString()) + ":focus=" + g.focus.ToInt64().ToString("x");
  }
  static string Overlays(P c, out string identity) {
    var sb = new StringBuilder(); var id = new StringBuilder(); var h = IntPtr.Zero;
    for (int i = 0; i < 64; i++) { h = FindWindowExW(IntPtr.Zero, h, "AzraelSwitchedCursor", null); if (h == IntPtr.Zero) break; if (!IsWindowVisible(h)) continue;
      uint pid; GetWindowThreadProcessId(h, out pid); R r; GetWindowRect(h, out r); sb.Append(pid + "@" + (r.l - c.x) + "," + (r.t - c.y) + " "); id.Append(pid + "/" + h.ToInt64().ToString("x") + " "); }
    identity = id.ToString().Trim(); return sb.ToString().Trim();
  }
  static void Dump(long t, string why) {
    foreach (var s in ring) o.WriteLine("{\"ts\":\"" + Iso(s.t) + "\",\"event\":\"sample\",\"for\":\"" + why + "\",\"x\":" + s.c.x + ",\"y\":" + s.c.y + ",\"overlaysRel\":\"" + s.overlays + "\",\"raw\":[" + s.rawN + "," + s.dx + "," + s.dy + "],\"fg\":\"" + s.fg + "\"}");
    o.Flush(); ring.Clear();
  }
  public static void Run(string path) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    o = new StreamWriter(path, false, new UTF8Encoding(false));
    var win = CreateWindowExW(0, "STATIC", "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    bool raw = RegisterRawInputDevices(new[] { new RID { page = 1, usage = 2, flags = 0x100, target = win } }, 1, (uint)Marshal.SizeOf(typeof(RID)));
    var keys = new[] { RegisterHotKey(IntPtr.Zero, 1, 0x4003, 0x78), RegisterHotKey(IntPtr.Zero, 2, 0x4003, 0x79), RegisterHotKey(IntPtr.Zero, 3, 0x4003, 0x7A), RegisterHotKey(IntPtr.Zero, 4, 0x4003, 0x77) };
    Write(0, "started", "\"raw\":" + raw.ToString().ToLower() + ",\"hotkeys\":\"" + string.Join(",", keys) + "\",\"virtualScreen\":[" + GetSystemMetrics(76) + "," + GetSystemMetrics(77) + "," + GetSystemMetrics(78) + "," + GetSystemMetrics(79) + "]");
    string lastFg = "", lastId = ""; P last; GetCursorPos(out last); int rn = 0, dx = 0, dy = 0; long next = 0, lastRaw = -1000, still = 0, rest = 0; long stalls = 0, injected = 0, lastStat = 0, lastInj = -10000, lastJump = -10000; string[] marks = { "", "overlap", "jump", "focus" };
    for (;;) {
      MsgWaitForMultipleObjects(0, IntPtr.Zero, false, 15, 0x1CFF);
      MSG m; long now = sw.ElapsedMilliseconds;
      while (PeekMessageW(out m, IntPtr.Zero, 0, 0, 1)) {
        if (m.m == 0xFF) { RAW d; uint size = (uint)Marshal.SizeOf(typeof(RAW));
          if (GetRawInputData(m.l, 0x10000003, out d, ref size, (uint)Marshal.SizeOf(typeof(HDR))) != uint.MaxValue && d.h.type == 0) {
            if (d.h.device == IntPtr.Zero || (d.m.flags & 1) != 0) { injected++; lastInj = now; }
            else if (d.m.dx != 0 || d.m.dy != 0) { rn++; dx += d.m.dx; dy += d.m.dy;
              // Raw motion continuing while the OS cursor stands still is what
              // the broker's hook_observation_lost check (20ms) would see.
              P q; GetCursorPos(out q); if (q.x != last.x || q.y != last.y || now - lastRaw > 60) { rest = now; still = 0; } else if (now - rest > 40 && still == 0) { still = 1; stalls++; }
              lastRaw = now; }
          }
          DispatchMessageW(ref m); continue; }
        if (m.m == 0x312) { int id = (int)m.w; if (id == 4) { Write(now, "stopped", "\"stalls\":" + stalls); Beep(400, 200); o.Dispose(); return; }
          if (id >= 1 && id <= 3) { Write(now, "mark", "\"symptom\":\"" + marks[id] + "\",\"fg\":\"" + Foreground() + "\""); Dump(now, "mark_" + marks[id]); Beep(900, 120); } continue; }
        DispatchMessageW(ref m);
      }
      if (now < next) continue; next = now + 15;
      P c; GetCursorPos(out c); string identity; var ov = Overlays(c, out identity); var fg = Foreground();
      if (fg != lastFg) { Write(now, "foreground", "\"fg\":\"" + fg + "\",\"from\":\"" + lastFg + "\",\"msSinceInjected\":" + (now - lastInj)); lastFg = fg; }
      if (identity != lastId) { Write(now, "overlays", "\"visible\":\"" + identity + "\",\"rel\":\"" + ov + "\""); lastId = identity; }
      ring.Enqueue(new Sample { t = now, c = c, overlays = ov, fg = fg, rawN = rn, dx = dx, dy = dy }); while (ring.Count > 0 && now - ring.Peek().t > 12000) ring.Dequeue();
      int jx = c.x - last.x, jy = c.y - last.y, dist = (int)Math.Sqrt((double)jx * jx + (double)jy * jy), phys = (int)Math.Sqrt((double)dx * dx + (double)dy * dy);
      if (dist > 80 && dist > phys * 6 + 60) { Write(now, "jump", "\"px\":" + dist + ",\"rawPx\":" + phys + ",\"from\":[" + last.x + "," + last.y + "],\"to\":[" + c.x + "," + c.y + "],\"msSinceInjected\":" + (now - lastInj) + ",\"overlaysRel\":\"" + ov + "\""); if (now - lastJump > 3000) { Dump(now, "auto_jump"); lastJump = now; } }
      last = c; rn = dx = dy = 0;
      if (now - lastStat > 60000) { Write(now, "stat", "\"slowMotionStalls\":" + stalls + ",\"injectedRaw\":" + injected + ",\"overlays\":\"" + identity + "\""); lastStat = now; }
    }
  }
}
'@
[PointerRecorder]::Run($file)
