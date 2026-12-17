<p align="center"><img src="src/assets/app-icon-256.png" width="96" height="96" alt="Window Use app icon"></p>

<h1 align="center">Azrael Window Use</h1>

<p align="center"><b>Not Skydive. But it runs on Windows.</b><br>Please star it ⭐ I am begging you. It is my only parachute. 🪂<br>Let AI agents use your apps while you keep your own cursor.</p>

<p align="center"><b>English</b> · <a href="README.ko.md">한국어</a></p>

<p align="center"><a href="https://github.com/felrer/azrael-window-use/releases/latest"><b>Download the latest version</b></a> · <a href="#getting-started">Getting started</a> · <a href="#permissions">Permissions</a> · <a href="#development">Development</a></p>

<p align="center"><img src="docs/media/window-use-demo.webp" width="860" alt="Screen recording of two agents, each with its own cursor, painting a landscape in Paint and building a robot in Blender while the user's cursor stays in place"></p>

<p align="center"><sub>Real screen recording, one take, played at 4–8× speed. The steps were scripted in advance. <a href="https://github.com/felrer/azrael-window-use/raw/master/docs/media/window-use-demo.mp4">Download the full-quality video (44 s, 3 MB)</a></sub></p>

![An agent cursor operates another window while the user works in an editor](docs/images/en/side-by-side.svg)

Window Use is a Windows program that gives MCP clients tools for seeing and operating windows. It runs on its own, without Azrael, VS Code or Node.js. The app's interface is in Korean, so on-screen labels appear in parentheses below.

## Split the screen

You can set aside space for agents and space for yourself. Windows an agent controls are moved into **work cells** (`작업 칸`) and are never placed in **user priority** (`사용자 우선`) cells.

![A screen split into a 3×2 grid, with agent windows in work cells and your window in the user priority cells](docs/images/en/screen-area.svg)

In **Settings → Screen (`화면`) → Work area grid (`작업 영역 격자`)**, choose 2 to 6 columns and 1 to 4 rows, then click cells to make them yours.

| When | What happens |
| --- | --- |
| An agent first controls a window | The window moves to a free work cell. Only looking at a window never moves it. |
| An app needs more room | The agent requests a space that combines several cells. |
| Work cells run short | Each cell holds up to 2 windows. If none has room, the window is controlled where it is. |
| You move the window again | It is not moved back automatically. |

The grid applies to the primary monitor only. Full-desktop input, which needs separate approval, is not limited to work cells.

## Stays out of your way

| Feature | What it does |
| --- | --- |
| **Separate cursors** | Each agent uses its own colored, numbered cursor. Yours does not move. |
| **Your typing comes first** | If you are typing, input waits up to 3 seconds for a pause. If you keep typing, nothing is sent. |
| **Focus comes back** | When input finishes, you return to the window you were using, and keys you pressed meanwhile are delivered.¹ |

¹ If your original input position cannot be confirmed, those keys are dropped so they do not land somewhere else.

## Permissions

![The app control approval window, the three permission modes, protected apps and the stop shortcut](docs/images/en/permissions.svg)

| Mode | See | Control |
| --- | --- | --- |
| **Observe only** (`관찰만`) | Allowed | Blocked |
| **Ask for approval** (`승인 요청`, default) | Allowed | Approval per app |
| **Allow all** (`전체 허용`) | Allowed | Allowed without approval |

- **Whitelisted apps** (`화이트리스트 앱`) are controlled without asking, even in Ask for approval mode. Choosing **Always allow this app** (`이 앱을 항상 허용`) in the approval window adds the app here.
- **Protected apps** (`보호된 앱`) cannot be seen or controlled in any mode, and are masked in full-screen captures.
- **Stop** (`중지`) with `Ctrl+Alt+F12`, the tray or the settings window. You can resume only from the settings window.

## Input

Pressing buttons and entering values go directly through accessibility features. Coordinates are used where position matters, such as drawing and dragging.

![The number of points selects a click, a straight drag or a curved drag, and a click, text and a shortcut can be batched together](docs/images/en/gestures.svg)

Use [`batch`](docs/architecture.md#selected-window-batch) for a known sequence in one window. For example, `capture → invoke → wait_for → capture` returns two images in order: before the button press and after the condition is met. Use `inspect` instead for elements without an image. Split the call when the next action depends on seeing the result.

Coordinate rules and time limits are in the [architecture document](docs/architecture.md#public-pointer-coordinates-and-gestures).

## Use several agents together

![Azrael and several MCP clients connect to one shared service, and each connection operates windows with an agent cursor of a different color](docs/images/en/shared-service.svg)

Settings and Stop apply to every connection, while approvals and cursors are separate for each one. Only one agent controls a window at a time.

## Getting started

**1. Download** — Get `WindowUseMCP-<version>-win32-x64.zip` from the [latest release](https://github.com/felrer/azrael-window-use/releases/latest) and extract all of it. Keep `WindowUseMCP.exe` and the `resources` folder together.

**2. Register** — Add the executable to your MCP client's configuration. The format may differ between clients.

```json
{
  "mcpServers": {
    "az_window_use": {
      "command": "C:\\Tools\\WindowUseMCP\\WindowUseMCP.exe",
      "args": ["--mcp"]
    }
  }
}
```

**3. Approve** — An approval window appears when an agent tries to control an app. You do not need to start the program beforehand. To change settings, run `WindowUseMCP.exe` directly.

> [!TIP]
> The program is unsigned, so Windows may show an unknown publisher warning. Check your download against `SHA256SUMS` in the release. There are no automatic updates.

## Supported platforms

Windows x64 requires WebView2. The setup example above is for Windows. For other systems, extract the entire matching archive from the [latest release](https://github.com/felrer/azrael-window-use/releases/latest) and use the absolute path to the executable below with `--mcp`.

- macOS 14+ on Apple Silicon (`darwin-arm64`): `WindowUseHost.app/Contents/MacOS/azrael-window-use`. Accessibility and Screen Recording require separate grants. Ad-hoc signed, not notarized.
- Linux x64 (`linux-x64`, Ubuntu 24.04 baseline): `WindowUseMCP`. Requires WebKitGTK 4.1, Python 3, PyGObject, AT-SPI 2, GTK 3 and Pillow. X11 capture needs a compositor and XComposite. Wayland capture is unsupported.

| Feature | Windows | macOS | Linux X11 | Linux Wayland |
| --- | :---: | :---: | :---: | :---: |
| Accessibility-based viewing and control | ✅ | 🧪 | ✅ | ✅ |
| Window capture | ✅ | 🧪 | ✅¹ | — |
| Coordinate input | ✅ | — | — | — |
| Screen splitting | ✅ | — | — | — |
| Full-desktop capture and control | ✅ | — | — | — |

✅ Supported · 🧪 Implemented, not verified on a real desktop · — Not available ([details](docs/platforms.md))<br>
¹ Needs a running compositor, which most desktop environments enable by default.

## Good to know

- Screen and app content goes to the MCP client you connect, which may send it to a model service. Add apps you do not want seen to the protected apps.
- Protection only blocks access through Window Use. It does not block other programs on the same PC.
- Accessibility support varies between apps, so not every element can be controlled.
- ARM64, remote sessions, the UAC secure desktop and automatic elevation are not supported.

## Development

You need Windows x64, Node.js/npm, Rust (MSVC), and Visual Studio C++ with CMake.

```powershell
git clone https://github.com/felrer/azrael-window-use.git
cd azrael-window-use
npm ci
npm run build:native
npm test
```

To run the app or build a package, continue with the [Tauri host guide](docs/tauri-host.md#개발과-패키징) (in Korean).

| Path | Contents |
| --- | --- |
| `src/` | MCP server, settings and approval UI, permissions |
| `src-tauri/` | Rust Tauri host |
| `native/` | Window control and input engine |
| `vendor/azrael/` | Code reused from Azrael |
| `docs/` | [Architecture](docs/architecture.md) · [Shared service](docs/shared-service.md) · [Permission UI](docs/permission-ui.md) · [Platforms](docs/platforms.md) |

## License

[MIT](LICENSE). Notices for reused code and cursors are in [Azrael sources](vendor/azrael/SOURCE.md) and [cursor notices](native/multi-pointer/CURSOR-NOTICES.md).
