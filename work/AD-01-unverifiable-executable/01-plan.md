# AD-01 확인할 수 없는 실행 파일 경로

## 증상

`list_windows`가 `Invalid Window Use executable path`로 전체 실패했다. 실행 중에 릴리스 폴더가 휴지통으로 옮겨진 `azrael-maintenance-console.exe`의 이미지 경로가 `C:\$Recycle.Bin\<SID>\.<해시>`(확장자 없음)로 보고되었고, 창마다 보호 앱 여부를 확인하는 `permissions.blocked()`·`observationAllowed()`가 `normalizeExecutable()` 예외를 그대로 던졌다.

## 변경

- `src/platform-paths.cjs`: 예외 없이 정규화 결과 또는 `null`을 돌려주는 `executableKey()` 추가.
- `src/permissions.cjs` `blocked()`, `src/runtime.cjs`의 로컬 정책 판정: 정규화할 수 없는 경로는 보호 목록과 대조할 수 없으므로 보호 앱으로 취급(fail closed). 목록에는 제목 없이 남고 관찰·제어는 `security_app_blocked`로 거절된다.
- 설정 입력(`main.cjs`)과 저장 형식 검증은 기존처럼 잘못된 경로를 거절한다. `vendor/azrael`은 수정하지 않았다.

## 검증

- `tests/runtime.test.cjs`에 휴지통 경로 창을 포함한 목록 테스트 추가. 수정 전 실패, 수정 후 통과.
- `npm test`: 83개 중 78 통과, 0 실패, 5 건너뜀(플랫폼 전용).
- 실행 중인 Azrael 내장 사본(azrael-0-1-8-r6)에는 반영되지 않는다. 내장 해제 작업이 별도로 진행 중이다.
