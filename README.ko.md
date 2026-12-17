<p align="center"><img src="src/assets/app-icon-256.png" width="96" height="96" alt="Window Use 앱 아이콘"></p>

<h1 align="center">Azrael Window Use</h1>

<p align="center"><b>Not Skydive. But it runs on Windows.</b><br>Please star it ⭐ I am begging you. It is my only parachute. 🪂<br>Let AI agents use your apps while you keep your own cursor.</p>

<p align="center">AI 에이전트가 Windows 앱을 조작하는 동안, 마우스와 키보드는 내가 계속 씁니다.</p>

<p align="center"><a href="README.md">English</a> · <b>한국어</b></p>

<p align="center"><a href="https://github.com/felrer/azrael-window-use/releases/latest"><b>최신 버전 내려받기</b></a> · <a href="#시작하기">시작하기</a> · <a href="#권한">권한</a> · <a href="#개발">개발</a></p>

<p align="center"><img src="docs/media/window-use-demo-ko.webp" width="860" alt="에이전트 둘이 각자의 커서로 그림판에 풍경을 그리고 Blender에서 로봇을 조립하는 동안 사용자 커서는 제자리에 있는 녹화 화면"></p>

<p align="center"><sub>한 번에 이어서 찍은 실제 화면을 4–8배속으로 편집했습니다. 작업 순서는 미리 정해 두었습니다. <a href="https://github.com/felrer/azrael-window-use/raw/master/docs/media/window-use-demo-ko.mp4">고화질 영상 내려받기 (44초, 2.5MB)</a></sub></p>

![사용자가 편집기에서 일하는 동안 에이전트 커서가 다른 창을 조작하는 모습](docs/images/side-by-side.svg)

Window Use는 MCP 클라이언트에 창을 보고 조작하는 도구를 제공하는 Windows 프로그램입니다. Azrael, VS Code, Node.js 없이 단독으로 실행됩니다.

## 화면 나눠 쓰기

에이전트가 쓸 자리와 내 자리를 정해 둘 수 있습니다. 에이전트가 조작하는 창은 **작업 칸**으로 옮겨지고, **사용자 우선** 칸에는 배치되지 않습니다.

![화면을 3×2 칸으로 나눠 에이전트 창은 작업 칸에, 내 창은 사용자 우선 칸에 두는 모습](docs/images/screen-area.svg)

**설정 → 화면 → 작업 영역 격자**에서 가로 2–6칸, 세로 1–4칸을 고르고, 칸을 눌러 내 자리를 지정합니다.

| 상황 | 동작 |
| --- | --- |
| 창을 처음 조작할 때 | 비어 있는 작업 칸으로 옮깁니다. 보기만 할 때는 옮기지 않습니다. |
| 더 넓은 자리가 필요할 때 | 에이전트가 여러 칸을 합친 자리를 요청합니다. |
| 작업 칸이 부족할 때 | 한 칸에 창을 2개까지 둡니다. 자리가 없으면 창이 있던 곳에서 조작합니다. |
| 내가 창을 다시 옮겼을 때 | 자동으로 되돌리지 않습니다. |

격자는 주 모니터에만 적용되며, 별도 승인이 필요한 전체 데스크톱 입력은 작업 칸으로 제한되지 않습니다.

## 내 작업과 겹치지 않게

| 기능 | 동작 |
| --- | --- |
| **커서 분리** | 에이전트는 색과 번호가 붙은 자기 커서를 씁니다. 내 커서는 움직이지 않습니다. |
| **타이핑 우선** | 내가 타이핑하면 멈출 때까지 최대 3초 기다리고, 계속 입력 중이면 아무것도 보내지 않습니다. |
| **포커스 복원** | 입력이 끝나면 내가 쓰던 창으로 돌아오고, 그동안 누른 키를 이어서 전달합니다.¹ |

¹ 원래 입력 위치를 확인할 수 없으면 다른 곳에 입력되지 않도록 그 키는 버립니다.

## 권한

![앱 제어 승인창, 세 가지 권한 모드, 보호된 앱과 중지 단축키](docs/images/permissions.svg)

| 모드 | 보기 | 조작 |
| --- | --- | --- |
| **관찰만** | 허용 | 차단 |
| **승인 요청** (기본값) | 허용 | 앱마다 승인 |
| **전체 허용** | 허용 | 승인 없이 허용 |

- **화이트리스트 앱**은 승인 요청 모드에서도 묻지 않고 조작합니다. 승인창의 **이 앱을 항상 허용**을 누르면 여기에 추가됩니다.
- **보호된 앱**은 모든 모드에서 보기와 조작을 막고, 전체 화면 캡처에서도 가립니다.
- **중지**는 `Ctrl+Alt+F12`, 트레이, 설정창에서 할 수 있습니다. 다시 시작은 설정창에서만 됩니다.

## 할 수 있는 입력

버튼 누르기나 값 입력은 접근성 기능으로 직접 처리하고, 그림이나 드래그처럼 위치가 중요한 작업에는 좌표를 씁니다.

![점 개수에 따라 클릭, 직선 드래그, 곡선 드래그가 되고 클릭과 텍스트와 단축키를 한 번에 묶을 수 있다](docs/images/gestures.svg)

같은 창에서 순서가 정해진 작업은 [`batch`](docs/architecture.md#selected-window-batch) 한 번으로 처리합니다. 예를 들어 `capture → invoke → wait_for → capture`는 버튼을 누르기 전과 조건을 충족한 뒤의 이미지 두 장을 순서대로 반환합니다. 이미지 대신 요소만 확인하려면 `inspect`를 쓰세요. 중간 화면을 보고 다음 동작을 결정해야 한다면 호출을 나누세요.

좌표 규칙과 시간 제한은 [구조 문서](docs/architecture.md#public-pointer-coordinates-and-gestures)에 있습니다.

## 여러 에이전트 함께 쓰기

![Azrael과 여러 MCP 클라이언트가 공용 서비스 하나에 연결되고, 연결마다 다른 색의 에이전트 커서로 창을 조작한다](docs/images/shared-service.svg)

설정과 중지는 모든 연결에 함께 적용되고, 승인과 커서는 연결마다 따로 관리합니다. 한 창은 한 번에 한 에이전트만 조작합니다.

## 시작하기

**1. 내려받기** — [최신 릴리스](https://github.com/felrer/azrael-window-use/releases/latest)에서 `WindowUseMCP-<버전>-win32-x64.zip`을 받아 압축을 모두 풉니다. `WindowUseMCP.exe`와 `resources` 폴더는 함께 두세요.

**2. 등록** — MCP 클라이언트 설정에 실행 파일을 추가합니다. 형식은 클라이언트마다 다를 수 있습니다.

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

**3. 승인** — 에이전트가 앱을 조작하려 하면 승인창이 뜹니다. 프로그램을 미리 켜 둘 필요는 없습니다. 설정을 바꾸려면 `WindowUseMCP.exe`를 직접 실행하세요.

> [!TIP]
> 서명되지 않은 프로그램이라 Windows가 알 수 없는 게시자 경고를 표시할 수 있습니다. 받은 파일은 릴리스의 `SHA256SUMS`와 비교해 확인하세요. 자동 업데이트는 없습니다.

## 지원 환경

Windows x64는 WebView2가 필요합니다. 위 설치 예시는 Windows용입니다. 다른 운영체제에서는 [최신 릴리스](https://github.com/felrer/azrael-window-use/releases/latest)의 해당 압축 파일 전체를 풀고 아래 실행 파일의 절대 경로에 `--mcp`를 사용합니다.

- macOS 14 이상 Apple Silicon (`darwin-arm64`): `WindowUseHost.app/Contents/MacOS/azrael-window-use`. 손쉬운 사용과 화면 기록 권한이 별도로 필요합니다. 임시 서명이며 Apple 공증을 받지 않았습니다.
- Linux x64 (`linux-x64`, Ubuntu 24.04 기준): `WindowUseMCP`. WebKitGTK 4.1, Python 3, PyGObject, AT-SPI 2, GTK 3 및 Pillow가 필요합니다. X11 캡처에는 합성기와 XComposite가 필요합니다. Wayland에서는 캡처를 지원하지 않습니다.

| 기능 | Windows | macOS | Linux X11 | Linux Wayland |
| --- | :---: | :---: | :---: | :---: |
| 접근성 기반 보기·조작 | ✅ | 🧪 | ✅ | ✅ |
| 창 캡처 | ✅ | 🧪 | ✅¹ | — |
| 좌표 입력 | ✅ | — | — | — |
| 화면 나눠 쓰기 | ✅ | — | — | — |
| 전체 데스크톱 캡처·조작 | ✅ | — | — | — |

✅ 지원 · 🧪 구현됨, 실제 화면 미검증 · — 없음 ([자세히](docs/platforms.md))<br>
¹ 화면 합성(컴포지터)이 켜져 있어야 합니다. 대부분의 데스크톱 환경은 기본으로 켜져 있습니다.

## 알아 둘 점

- 화면과 앱 내용은 연결한 MCP 클라이언트로 전달되며, 클라이언트가 이를 모델 서비스로 보낼 수 있습니다. 보여 주고 싶지 않은 앱은 보호된 앱에 추가하세요.
- 보호 설정은 Window Use를 통한 접근만 막습니다. 같은 PC의 다른 프로그램까지 막지는 않습니다.
- 앱마다 접근성 지원이 달라 모든 요소를 조작할 수 있는 것은 아닙니다.
- ARM64, 원격 세션, UAC 보안 화면, 관리자 권한 자동 상승은 지원하지 않습니다.

## 개발

Windows x64, Node.js/npm, Rust(MSVC), Visual Studio C++와 CMake가 필요합니다.

```powershell
git clone https://github.com/felrer/azrael-window-use.git
cd azrael-window-use
npm ci
npm run build:native
npm test
```

앱을 실행하거나 패키지를 만들려면 이어서 [Tauri 호스트 안내](docs/tauri-host.md#개발과-패키징)를 따르세요.

| 경로 | 내용 |
| --- | --- |
| `src/` | MCP 서버, 설정·승인 UI, 권한 |
| `src-tauri/` | Rust Tauri 호스트 |
| `native/` | 창 제어와 입력 엔진 |
| `vendor/azrael/` | Azrael에서 가져온 코드 |
| `docs/` | [구조](docs/architecture.md) · [공용 서비스](docs/shared-service.md) · [권한 UI](docs/permission-ui.md) · [플랫폼](docs/platforms.md) |

## 라이선스

[MIT](LICENSE). 재사용한 코드와 커서의 고지는 [Azrael 출처](vendor/azrael/SOURCE.md)와 [커서 고지](native/multi-pointer/CURSOR-NOTICES.md)에 있습니다.
