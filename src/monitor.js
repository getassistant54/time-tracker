const { spawn, execFile } = require('node:child_process');
const EventEmitter = require('node:events');

const WIN_PS_SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public class WinTracker {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll")]
    public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    public static uint GetIdleSeconds() {
        LASTINPUTINFO lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref lii)) return 0;
        uint tickCount = (uint)Environment.TickCount;
        uint elapsedMs = unchecked(tickCount - lii.dwTime);
        return elapsedMs / 1000;
    }

    public static bool IsZoomCallActive() {
        try {
            if (Process.GetProcessesByName("CptHost").Length > 0) return true;
            foreach (Process p in Process.GetProcessesByName("Zoom")) {
                string t = p.MainWindowTitle ?? "";
                if (t.IndexOf("Zoom Конференция", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    t.IndexOf("Zoom Meeting", StringComparison.OrdinalIgnoreCase) >= 0) {
                    return true;
                }
            }
        } catch {}
        return false;
    }

    public static string[] GetSnapshot() {
        IntPtr hwnd = GetForegroundWindow();
        string title = "";
        string appName = "";

        if (hwnd != IntPtr.Zero) {
            StringBuilder sb = new StringBuilder(1024);
            int len = GetWindowText(hwnd, sb, sb.Capacity);
            if (len > 0) title = sb.ToString();

            uint pid = 0;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid > 0) {
                try {
                    appName = Process.GetProcessById((int)pid).ProcessName;
                } catch {}
            }
        }

        uint idle = GetIdleSeconds();
        bool zoomCall = IsZoomCallActive();
        return new string[] { appName, title, idle.ToString(), zoomCall ? "1" : "0" };
    }
}
"@

$intervalMs = __POLL_MS__

while ($true) {
    try {
        $snap = [WinTracker]::GetSnapshot()
        $obj = @{
            app = $snap[0]
            title = $snap[1]
            idleSec = [int]$snap[2]
            inZoomCall = ($snap[3] -eq "1")
            ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        }
        $json = $obj | ConvertTo-Json -Compress
        [Console]::WriteLine($json)
    } catch {
        # Ignore transient window errors
    }
    Start-Sleep -Milliseconds $intervalMs
}
`;

// macOS AppleScript: gets frontmost app name and (if Accessibility allowed) front window title
const MAC_APPLESCRIPT = `
tell application "System Events"
  set frontApp to first application process whose frontmost is true
  set appName to name of frontApp
  set winTitle to ""
  try
    set winTitle to name of front window of frontApp
  end try
  return appName & linefeed & winTitle
end tell
`;

function normalizeMacAppName(name) {
  const lower = (name || '').toLowerCase();
  if (lower === 'google chrome') return 'chrome';
  if (lower === 'zoom.us') return 'zoom';
  if (lower === 'microsoft word') return 'winword';
  if (lower === 'microsoft excel') return 'excel';
  if (lower === 'microsoft powerpoint') return 'powerpnt';
  if (lower === 'microsoft edge') return 'msedge';
  if (lower === 'yandex') return 'yandex';
  if (lower === 'telegram' || lower === 'telegram lite') return 'Telegram';
  return name;
}

class WindowMonitor extends EventEmitter {
  constructor(pollMs = 2000) {
    super();
    this.pollMs = pollMs;
    this.proc = null;
    this.macTimer = null;
    this.macBusy = false;
    this.buffer = '';
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    if (process.platform === 'win32') {
      this._startWindows();
    } else if (process.platform === 'darwin') {
      this._startMac();
    } else {
      this.emit('error_log', `Unsupported OS for active window tracking: ${process.platform}`);
    }
  }

  _startWindows() {
    if (this.proc) return;
    const script = WIN_PS_SCRIPT.replace('__POLL_MS__', String(this.pollMs));
    const encoded = Buffer.from(script, 'utf16le').toString('base64');

    this.proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const data = JSON.parse(line);
          this.emit('sample', data);
        } catch {
          // ignore non-json lines
        }
      }
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (err) => {
      const text = err.trim();
      if (text && !text.startsWith('#< CLIXML')) {
        this.emit('error_log', text);
      }
    });

    this.proc.on('exit', () => {
      this.proc = null;
      if (!this.stopped) {
        setTimeout(() => this._startWindows(), 3000);
      }
    });
  }

  _startMac() {
    if (this.macTimer) return;
    const poll = () => {
      if (this.stopped || this.macBusy) return;
      this.macBusy = true;

      const getAppAndTitle = new Promise((resolve) => {
        execFile('osascript', ['-e', MAC_APPLESCRIPT], { timeout: 1500 }, (err, stdout) => {
          if (err || !stdout) return resolve({ app: '', title: '' });
          const lines = stdout.replace(/\r/g, '').split('\n');
          const rawApp = (lines[0] || '').trim();
          const title = (lines[1] || '').trim();
          resolve({ app: normalizeMacAppName(rawApp), title });
        });
      });

      const getIdleSec = new Promise((resolve) => {
        execFile('ioreg', ['-c', 'IOHIDSystem'], { timeout: 1500 }, (err, stdout) => {
          if (err || !stdout) return resolve(0);
          const m = stdout.match(/"HIDIdleTime"\s*=\s*(\d+)/);
          if (!m) return resolve(0);
          resolve(Math.floor(Number(m[1]) / 1e9));
        });
      });

      Promise.all([getAppAndTitle, getIdleSec])
        .then(([{ app, title }, idleSec]) => {
          if (!this.stopped) {
            this.emit('sample', {
              app,
              title,
              idleSec,
              ts: Date.now(),
            });
          }
        })
        .catch(() => {})
        .finally(() => {
          this.macBusy = false;
        });
    };

    poll();
    this.macTimer = setInterval(poll, this.pollMs);
  }

  stop() {
    this.stopped = true;
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    if (this.macTimer) {
      clearInterval(this.macTimer);
      this.macTimer = null;
    }
  }
}

module.exports = { WindowMonitor };
