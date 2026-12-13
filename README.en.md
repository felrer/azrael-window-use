<p align="center"><img src="src/assets/app-icon-256.png" width="96" height="96" alt="Window Use app icon"></p>

<h1 align="center">Azrael Window Use</h1>

<p align="center">An AI agent works in its own window while you keep using your mouse and keyboard.</p>

<p align="center"><a href="README.md">한국어</a> · <b>English</b></p>

<p align="center"><a href="https://github.com/felrer/azrael-window-use/releases/latest"><b>Download the latest version</b></a> · <a href="#getting-started">Getting started</a> · <a href="docs/README.md">Documentation</a></p>

![An agent cursor operates another window while the user works in an editor](docs/images/en/side-by-side.svg)

Window Use is a standalone program that gives MCP clients tools for observing and controlling windows. It reuses Azrael's window control engine and protected-app policy. The release package runs on its own, with no separate installation of Azrael, VS Code or Node.js.

The app's interface is currently in Korean. Where this document names a button or mode, the on-screen Korean label follows in parentheses.

## What it can do

### Work side by side with an agent

An agent observes windows through the window list, captures and accessibility information, and operates them with semantic actions or coordinate input. On Windows, virtualized input separates the user's logical cursor from the model's, so your cursor stays where it is while the agent works in another window. The agent cursor is drawn on screen, so you can see what it is touching.

### Clicks, drags, curves and batched input

![The number of points selects a click, a straight drag or a curved drag, and a click, text and a shortcut can be batched together](docs/images/en/gestures.svg)

The number of points determines the input. One point is a click, two are a straight drag, and three or more are a curved drag through every point. A click → text → shortcut sequence that no other input may interrupt runs as a batch in a single call. See [Input in detail](#input-in-detail) for the full rules.

### Only the apps you allow

![The app control approval window, the three permission modes, protected apps and the stop shortcut](docs/images/en/permissions.svg)

When a model tries to operate an app, a small approval window appears. Protected apps cannot be observed or controlled in any mode, and they are masked in full-screen captures. You can stop at any time with the shortcut, the tray or the settings window. Input whose delivery is uncertain is never run again automatically.

### Many agents, one service

![Azrael and several MCP clients connect to one shared service, and each connection operates windows with an agent cursor of a different color](docs/images/en/shared-service.svg)

Within the same Windows user, logon session and desktop, multiple MCP connections and Azrael connect to one shared service. The service owns the tray, the global stop and the settings, while temporary approvals, observations, cursors and window reservations are kept separate for each connection. Ending one connection leaves the others running. Approvals for an Azrael connection go to the corresponding chat UI, and regular MCP connections use the program's own approval window. Azrael's per-conversation permission limits also apply.

## Getting started

### Download

Download `WindowUseMCP-<version>-win32-x64.zip` from the [latest release](https://github.com/felrer/azrael-window-use/releases/latest) and extract all of it. Keep the executable and the `resources` folder together; the executable does not work if moved on its own.

- Supported environment: a local interactive desktop on Windows x64, with WebView2
- No separate installation needed: Azrael, VS Code, Node.js
- The release is unsigned, so Windows may show an unknown publisher warning.
- Integrity check: compare the ZIP's SHA-256 with `SHA256SUMS` in the release. `build-info.json` contains the build inputs and file hashes, and `verification.json` contains the acceptance test results.

```powershell
Get-FileHash .\WindowUseMCP-*-win32-x64.zip -Algorithm SHA256
```

There is no automatic update that downloads new versions from the internet. Get new versions from the releases page and extract them the same way. Changes in each version are listed in the [release notes](https://github.com/felrer/azrael-window-use/releases).

### Connect

1. Opening **WindowUseMCP.exe** shows the settings window. You do not need to start it in advance.
2. Register **WindowUseMCP.exe** as the command in your MCP client and pass `--mcp` as an argument.
3. When a model requests app control, choose one of these in the approval window: deny (`거부`), allow for this connection (`이 연결에서 허용`) or always allow this app (`이 앱을 항상 허용`). Approval for the full desktop lasts only for the connection.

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

The configuration format and location differ between MCP clients. The example above is for clients that use the `mcpServers` format.

Closing the settings or approval window does not end the MCP connection. A new approval window opens when the next permission request arrives. Closing an approval window denies the pending request. The MCP client's own tool approval may be handled separately, before a request reaches this program.

The default MCP registration name and the server's own name are both `az_window_use`. The namespace a model sees comes from the client's registration key, not from the server's own name. When connecting this alongside the version built into Azrael, do not put both configurations under the same key. Azrael uses `az_window_use` for the built-in version and keeps an external configuration that had the same key under a free alias such as `az_window_use_2` or `az_window_use_3`. In other clients, you must choose a unique registration key yourself.

### Permission modes

| Mode | Behavior |
| --- | --- |
| **Observe only** (`관찰만`) | Allows listing windows, capturing the screen and reading accessibility information. |
| **Ask for approval** (`승인 요청`) | Allows observation, and asks for approval before app control or full-desktop input. |
| **Allow all** (`전체 허용`) | Allows control without further approval. Protected apps, the user stop and target verification still apply. |

- **Protected apps**: observation and control are blocked, and the apps are masked in full-screen captures. The settings and approval UI is a protected app that cannot be removed. A window whose executable path cannot be verified (for example, a program whose folder was moved to the Recycle Bin while it was running) is also treated as protected: it stays in the list without a title, and observation and control are blocked.
- **Stop**: halt execution from the tray menu, the settings window or with `Ctrl+Alt+F12`. If another program is using the shortcut, use the tray or the settings window. Resume from the settings window yourself.

Changing settings or revoking permissions invalidates existing screen references, so the screen must be observed again. Input whose delivery is uncertain is not run again automatically. Control conflicts over windows of the same app are resolved by the existing reservation policy.

## Input in detail

### Click and keyboard batches

Pass a `batch` in the `input` of `switched_input`, as below, to run it in a single MCP call. A batch combines 1 to 16 steps of clicks, waits, text and shortcuts within the same pointer and target window. The whole reservation defaults to 750 ms (configurable from 100 to 2000 ms), and the total text is limited to 1024 UTF-16 code units.

```json
{"action":"batch","points":[[200,180]],"maxMs":1500,"steps":[{"action":"click","button":"left"},{"action":"wait","durationMs":1000},{"action":"text","text":"hello"},{"action":"press","keys":[13]}]}
```

The example above is the `input` value. `switched_input` uses pixel coordinates with `(0, 0)` at the top left of the latest window capture image, and `desktop_input` uses physical coordinates on the full screen. For outer request fields such as `windowId` and `observationId`, follow the exposed tool definitions. `wait` is a fixed wait of 1 to 1000 ms per step. The sum of the waits must be less than `maxMs`, and the time taken by clicks and text input counts toward the same limit. If you need to check the screen or app state, end the batch and observe separately.

During a reservation, the existing user cursor shows a waiting indicator. The user's and the model's key states are kept separate, and held keys are delivered in order after the original focus is confirmed. The result includes `batch.completedSteps` and `failedStep` (zero-based), and `keyboardReservation` with the delivered count and the restored and unresolved states. Input content is never logged. A batch is not a transaction that guarantees the app applied the input, so do not rerun a failed batch under a new ID; observe the result again instead.

If the original window disappears, focus restoration is refused or input delivery is uncertain, an error is reported, and the input is not blindly redirected to another window. The buffer is limited to 4096 events, and an abort is requested at 3072. While input is suppressed, the physical Esc key is consumed as abort only, and a separate watchdog process limits continuous keyboard and mouse suppression to at most 10 seconds. If the input helper stops responding or its cleanup after a cancellation stalls, only that helper is terminated to lift the suppression, and an attempt is made to release the keys and buttons the model pressed. Forced recovery may be unable to restore held user input and the original focus, and uncertain input is not replayed. Existing shorter limits on individual actions still apply. Unicode text input does not virtualize Korean IME composition itself. Simultaneous input from a real physical keyboard, and compatibility with IMEs and remapping drivers, require separate testing on real hardware.

The restoration target is the original Windows focus HWND. If the model selected a different DOM input field within the same browser window, or the app recreated the field, restoration of the field and its selection is not guaranteed.

### Curved drags

The number of `input.points` in `switched_input` or `desktop_input` selects the action. One point is a click, 2 are a straight drag, and 3 to 32 are a centripetal Catmull–Rom (α=0.5) curved drag. A drag presses once, moves along the whole path, and then releases.

```json
{"points":[[120,300],[220,180],[380,180],[480,300]],"durationMs":1200}
```

Coordinates for a selected window are relative to the returned capture image, and full-screen input uses physical screen coordinates. If an observation becomes stale because the window moved, was resized or changed DPI, capture again. Public input uses `points`; the earlier `action:"drag"` and `x/y/fromX/fromY` formats are not accepted. Consecutive duplicate points are merged, and input whose points are all identical is rejected. Movement follows the curve's arc length and includes every waypoint. If the generated path leaves the target window or screen, or exceeds 2048 delivered samples, it is rejected before any input is sent. `durationMs` is the target time for the whole drag and is not specified for clicks. It is a target of 50 to 2000 ms (default 300 ms) and may run longer because of OS processing.

Provide a small number of shape-defining anchors in movement order, and add points at sharp bends. The curve bends between points, so leave clearance from obstacles and window edges, and send separate strokes as separate requests. Automatic obstacle avoidance and pen pressure are not provided. You can view the shapes in the [curve comparison HTML](docs/visualizations/curve-preview.html).

### Collaboration mode and input restoration

Real input sessions request virtualized collaboration mode by default, including new sessions after an error. Sessions that only render do not enable input interception. Once device registration and initialization of the cursor and guard process succeed, the session becomes `ready` immediately, with no user input needed. There is no wait for mouse movement and no 250 ms input separation check at startup. Device registration failures, and input delivery or target errors during a run, are still reported. In collaboration mode, clicks, drags and scrolls, and the model's `press`, `text` and `batch`, briefly hold the user's physical keyboard input. After the operation, the original window and Windows input focus are restored and the held keys are delivered in order. A reservation lasts at most 1000 ms for clicks and scrolls, and for drags the specified time plus 1000 ms of preparation, up to 3000 ms. A batch can be aborted even while waiting, and restoration happens once, when the whole batch finishes or is aborted. If collaboration mode is explicitly turned off, this holding and restoration does not apply.

## Platforms

The release package is for **Windows x64**. The macOS and Linux backends are in the source, and their level of support differs. See the [platform guide](docs/platforms.md) for build instructions and verification status.

| Feature | Windows | macOS | Linux X11 | Linux Wayland |
| --- | --- | --- | --- | --- |
| Accessibility-based observation and actions | UI Automation | AXUIElement | AT-SPI | AT-SPI |
| Capture of a selected window | Supported | ScreenCaptureKit | XComposite | None |
| Coordinate input separate from the user | Virtualized input engine | None | None | None |
| Full-desktop capture and control | Supported | None | None | None |

Windows requires WebView2, macOS requires WKWebView and Linux requires WebKitGTK. The host structure and packaging are described in the [Tauri host guide](docs/tauri-host.md).

## Good to know

- ARM64, remote service sessions, the UAC secure desktop and automatic elevation are out of scope. UI Automation support varies between apps, so control of every element in every app is not guaranteed.
- Seeing several agent cursors does not mean there are several independent native input pointers. Control conflicts over windows of the same app are resolved by the reservation policy.

This program returns screen and app content to connected MCP clients. A client may send that information to a model service, so you need to manage your connections and protected-app settings yourself. The protection policy limits what runs through this MCP; it does not isolate other programs running as the same Windows user. Desktop masking checks for window changes, but it does not guarantee complete security isolation against transient changes in the Windows compositor.

### Shared service and version switching

Running an installed copy registers it as a verified installation candidate, then connects to the running shared service or starts one. Running a newer compatible copy switches the service over after in-flight requests and input cleanup finish. Connection adapters reconnect on the next request, and temporary approvals and capture/UIA references must be obtained again. Input whose result is uncertain is not run again automatically. A global stop remains in effect after the switch.

Automatic updates that download new versions from the internet are not included. Older executables that do not support the shared service protocol must be replaced and reconnected to use the new structure. Verification of the source is separate from verification of the actual release package or an installed copy of Azrael. See the [shared service design](docs/shared-service.md) for the detailed boundaries.

## Building from source

If you only want to run the program, use the release ZIP. Development requires an interactive Windows x64 desktop, Node.js/npm, the Rust MSVC toolchain, and Visual Studio C++ with CMake. The Windows verification scripts use the .NET Framework C# compiler to build test apps.

```powershell
git clone https://github.com/felrer/azrael-window-use.git
cd azrael-window-use
npm ci
npm run build:native
npm test
```

Running from source also requires building the Rust Tauri host. Follow the resource preparation and launch steps in the [Tauri host guide](docs/tauri-host.md). Below is an example MCP connection for development. Replace the paths with your actual locations.

```json
{
  "mcpServers": {
    "az_window_use": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Projects\\azrael-window-use\\scripts\\launch.cjs", "--mcp"]
    }
  }
}
```

The latest source changes may differ from a package that has already been built, and reconnecting the MCP does not update the code inside a package.

### Verification

```text
npm ci
npm run build:native
npm test
node scripts/verify-windows.cjs
node scripts/verify-windows.cjs --virtualization
node scripts/verify-windows.cjs --mouse-keyboard
node scripts/verify-windows.cjs --batch
node scripts/verify-windows.cjs --curve
npm run package
node scripts/verify-windows.cjs --executable <release-folder>\WindowUseMCP.exe
```

Verification on real Windows creates an isolated test app and settings profile, then checks standard SDK connection, approval, UIA input, the protection policy, masking, desktop input and shutdown. `--virtualization` checks the default virtualization state without a separate activation request, and records the amount of external input detected separately from whether clicks and text actually took effect. The remaining checks continue even if external events occur; virtualization being turned off, tool errors and mismatched effects are failures. A run with no external events does not count as passing simultaneous use. This option does not bypass the product's input policy or stop function. A debugging port for UI automation is added only by the verification commands; normal runs do not open a network port.

## Repository layout

| Path | Contents |
| --- | --- |
| `src/` | Standalone MCP, settings/approval UI, permissions, logs |
| `src-tauri/` | Rust Tauri host |
| `native/` | Per-platform window control and Windows virtualized input |
| `vendor/azrael/` | Reused Azrael adapters, sources and notices |
| `scripts/`, `tests/` | Build, packaging and verification |
| `docs/`, `work/` | Design and operations documents, and verification records |

`node_modules/`, `artifacts/`, `dist/` and `*.log` are excluded from Git. Do not commit personal settings, approvals or logs to the repository.

## Documentation and sources

Some of the linked documents are in Korean.

- [Architecture and permissions](docs/architecture.md)
- [Shared service design](docs/shared-service.md)
- [Tauri host](docs/tauri-host.md) · [Platform backends](docs/platforms.md)
- [Installation, distribution and logs](docs/distribution.md)
- [Icons and agent cursors](docs/icon-assets.md)
- [Original Azrael code and hashes](vendor/azrael/SOURCE.json)

Released under the MIT License. Individual notices for reused code, cursors and native dependencies are included in both the source and the release package.
