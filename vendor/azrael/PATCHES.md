# Standalone adaptations

- Selected-window `batch`: `window-batch.cjs` validates and sequences explicit observations, input groups, selectors and conditions under the window owner's lease and permissions. The MCP bridge publishes only this one-off batch contract and projects ordered PNG blocks separately from metadata. Direct legacy input and inline macro calls retain their private validation and original behavior.

- Curved drag: bounded physical `points` paths use native centripetal Catmull-Rom alpha 0.5 (cyclic neighbors and tension −0.656854 for matching endpoints only), approximate arc-length delivery and whole generated-path bounds preflight. Native/host schemas, desktop observation bounds and exact first-point target resolution preserve single-operation no-replay; original endpoint drag remains available.

- Keyboard reservation and `batch`: native cooperative key/text and single-call click/text/press batches buffer physical keys, restore the pinned user focus/state and reuse the waiting cursor. Public schemas, operation identity and safe metadata projection preserve one execution/no-replay; no keyboard contents are logged. Focus/device/IME limitations remain explicit in architecture and native documentation.

`SOURCE.json` records the original imported bytes. Local adaptations are reviewed separately:

- `window-control-runtime.cjs` validates the independent native payload without Azrael host/engine paths.
- `window-control-policy.cjs` permits the native `inspect/read` response to contain only requested fields plus identity/password metadata. Summary scans still require name and control type. Password value/text are withheld before property validation, including native null redaction placeholders.
- `window-switched-input.cjs` serializes desktop-retarget HWND and process creation time with the native broker's required `0x` prefixes, retaining the original exact identity internally.
- `window-control-errors.cjs` retains bounded interference counters, event categories and activation metadata for diagnosing interrupted input. It does not expose typed keys, text, device identifiers or raw pointer tags.
- `window-control-backend.cjs` and `window-control-errors.cjs` preserve allowlisted native method/action, native request UUID, UTC failure time, elapsed time, response correlation and exact HRESULT into the standalone logger and MCP response. Original imported hashes in SOURCE.json remain provenance of the original bytes. Raw native/provider messages and tool arguments remain excluded; unknown delivery and user-stop behavior are unchanged.

The read adjustment preserves bounded field retrieval and prevents a future host refactor from rejecting valid partial native descriptors or exposing password fields. Release verification exercises the real native `fields:["value"]` path.
- Removed unreachable DLL `virtual_input` policy/schema branches; Switched shared-foreground input and its release/stop guards remain the sole cooperative input provider. JSON headers and notices now live under `native/vendor/json`; `SOURCE.json` retains the original import paths and hashes.
- `window-switched-input.cjs` requests collaboration enabled by default once per real input session, including replacements after errors or release. Explicit session opt-out is preserved; cosmetic-only rendering never enables interception. Readiness and keyboard limitations remain native runtime behavior.
- Native virtualized mouse operations observe physical keyboard input without routing failure or epoch interruption; model keyboard operations, foreign injection and explicit Stop retain interruption semantics.
- Autonomous startup removes physical-motion waiting and suppressed-Raw probing entirely. Device registration and cursor/guard initialization return ready synchronously without user events; actual runtime faults, Stop and explicit disable remain enforced. Initialization does not fabricate physical Raw Input survival evidence.

- Optional capture includeUIA (default false) reuses bounded UIA summary retrieval and retains pixel geometry and semantic references under one fresh observation; no change to input consumption, protected targets or geometry guards.
- `window-control-backend.cjs` forwards host-only `releaseCapture` to an existing Windows helper so Stop and policy invalidation can retire the warm capture session without starting a process or exposing another MCP tool.

- Add an independent suppression guard with a non-extendable ten-second ceiling, shared physical-Esc consumption, exact-helper termination fallback and conservative model-input release; preserve shorter operation budgets and no replay of uncertain user buffers.

- Error pauses no longer require explicit user resume. A native or identity failure still pauses the selected window, discards its observation and generation and never replays input; the next fresh capture or inspect revalidates the window and clears the pause. User Stop and minimized-window handling are unchanged.

- Native Switched input force-activates the target before input: it attaches to the foreground and target input queues, raises the exact root through the top of the Z-order, activates it and always detaches. Plain `SetForegroundWindow` from the background broker was refused, and custom-drawn title bars (Chrome, Settings, VS Code) left no caption to click. The exposed-caption click remains the last fallback; foreground, hit and identity checks before input are unchanged.

- System cursor hiding no longer blocks input. Each broker's cursor guard holds an exclusive desktop lease until the broker exits, so a second client's broker failed to hide the cursor, stopped cooperative input and then exited abnormally while restoring it. A guard that cannot take the lease or become ready now hides nothing (`systemCursor.skipped`) and input continues with the cursor visible.

- Original keyboard focus restoration is best effort. Chrome and Electron can move focus to another child after activation, so an unobserved exact restore failed delivered operations with `keyboard_restore` and left the reservation active, crashing the next call. The operation now completes and buffered user keys are dropped (`droppedEvents`). Keyboard input after a click no longer rejects browser content windows; the clicked HWND must still hold focus.

- The input-safety guard logs `input_safety_trip` with the abort reason and the published UI-thread phase before terminating the broker. Bounded UI-thread waits (cursor guard acknowledgement up to 1000/750ms, focus restoration polling) now keep the heartbeat alive, so they cannot add up to a 1500ms stall.

- A Switched input session whose broker exit is verified is cleaned up even after an abnormal exit, and reported as `restorationUnverified`. Retaining it blocked every later service replacement until the service was killed. Only unverified termination, where the broker may still own input, keeps the session.

- Original-focus restoration is deferred between operations, so the target stays in front and opened menus or tabs no longer close after every input. It no longer flickers either. The default is immediate; `keepFocus: true` (public `switched_input` input) holds up to 30s and `false` restores immediately. A following operation resumes without restoring. Physical keys during the wait are buffered and restore focus at once, a physical click cancels the restore, and release or cleanup restores it. A foreground window without a focused child now restores to its root instead of failing the reservation.

- The broker forwards allowlisted focus-return codes independently of operation errors. Switched metadata includes restoreOutcome and restoreAttempts, never keyboard contents.
- Deferred focus restoration is opt-in: without `keepFocus`, or with `false`, focus returns immediately after each input. `keepFocus: true` holds the target for up to 30s.

- Screen slots (`window-layout.cjs`): the first control action on an unplaced arrangeable window places it into a free agent cell of the grid from the host's `layoutGrid` (default 3x2, user cells the right-most column); each cell holds at most two agent windows and reservations are shared across Window Use hosts. Results carry `placement`; pointer input after a move asks for a new capture. `place_window` takes only `minWidth`/`minHeight` to request a larger slot. `list_windows` reports reservations, the grid and `cellSize`. The native backend method is `place`. User windows are never moved.

- A `switched_input` request the broker rejects before sending input (`invalid_params`, `invalid_request`, `unsupported_*`) returns `invalid_request` with the broker's reason instead of a fresh-observation error. The `press` description and broker message name the concrete modifier keys (160 left Shift, 162 left Ctrl).

- Before focus restoration, model input is drained instead of waiting a fixed 50ms. The broker waits for posting after hook receipt, an empty target input queue (attached), two `WM_NULL` round trips, and an extra 150ms for Chromium windows, all within 500ms, and reports `inputDrain`. An unconfirmed drain holds the target for 2s. With immediate restoration, Chrome dropped typed text that was still in flight.

- Cursor replacement lasts only while input runs. One second after the last operation the broker becomes `dormant`: it removes the user overlay, shows the system cursor, unregisters Raw Input and releases the cursor lease; the next actuation starts routing again. The user overlay is shown only with the lease and is hidden when routing fails, so two cursors no longer stay on screen. A failure at a model position puts the cursor back at the user's position. One late RAW packet no longer fails routing as `hook_observation_lost`; sustained motion without hook motion does.

- Pointer and key input waits for a 700ms pause in the user's typing (at most 3s) before it takes focus; otherwise it fails with `user_typing`, surfaced as `window_busy` with nothing sent. A key the user holds when input starts is no longer pressed again afterwards, except modifiers: it typed or deleted one more character.

- A session without input for five minutes closes its broker, which removes its cursor and frees its Agent number. The next input starts a new broker, possibly with another number; an explicit collaboration opt-out is kept.

- The user cursor replacement follows the shape Windows shows, in twelve approved shapes generated from `src/assets/user-cursor-shapes.cjs`. Agent cursors keep their arrow.

- The drain above never saw pending keys: `GetQueueStatus` reports the calling thread only, and sent messages overtake queued input. The last characters typed could land in the user's window. The drain now reads the scheduler wait state of the target's root and focused threads, and activation no longer joins the input queues of the old and new foreground windows at the same time. `scripts/verify-input-drain.cjs` checks it on the desktop with two owned windows.

- After an unconfirmed drain the broker returned focus on a fixed 2 s timer, and a target that was still working lost the remaining characters. It now samples the target every 100 ms and returns focus once the input is consumed, for at most 8 s. A thread between two keys can look idle in single samples, so it must also not have run between them, or wait in five samples in a row. A user key or click still returns it at once, so characters pending at that moment can be lost.
