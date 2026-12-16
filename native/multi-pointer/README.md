# Switched multi-pointer prototype

Status: source prototype. Native compilation, desktop input, rendering and app
effects require separate Windows x64 acceptance. This is an independent Win32
implementation, with no target DLL, injection hook, MouseMux patch or installation.

## Scope and authority

Windows x64, MSVC/C++17, same-user non-elevated local processes in the broker's
session, interactive `WinSta0\\Default` desktop only. Linux, macOS, remote/isolated
desktops and elevated targets are unsupported. The process requires per-monitor-v2
DPI awareness; coordinates are physical screen pixels, including negative origins.
Absolute input uses the center of each pixel's normalized 16-bit bin and requires
virtual desktop width and height of at most 32,768 pixels each. Larger dimensions
return `screen_precision` before movement. The observed OS cursor must still equal
the exact requested pixel; there is no tolerance or direct `SetCursorPos` fallback.

The absolute `--targets` JSON file is the complete startup authority. The caller
must independently approve and freshly resolve every target. Tools cannot add or
rebind targets. File changes after startup are ignored. Example shape (values must
be replaced with real identities):

```json
{"schema":1,"targets":[{"id":"paint-1","pid":1234,"createdFileTime":"0x1db000000000000","hwnd":"0x12345","executable":"C:/Windows/System32/mspaint.exe"}]}
```

Startup pins process handles, creation FILETIME, executable path, same user,
non-elevated token, session, root HWND and owning thread. Every ordinary request
revalidates all pinned targets, including window availability; stop/shutdown always
attempt cleanup even when identities fail. Window-destruction events invalidate
the pinned HWND for the broker lifetime. File identities cannot encode a window
generation before the broker starts: callers must create the file immediately
before launch. There remains an unavoidable user-mode check/input race if windows
or the desktop change between the last check and Windows consuming an event.

An approved main root also includes its currently visible, enabled, same-process
top-level `WS_POPUP` surfaces whose `GW_OWNER` chain reaches that exact pinned main
within 16 owner edges. Every chain window must remain a live top-level window of
the pinned process on the Default desktop; threads and ownership edges are checked
again before acceptance. Null/unrelated owners, cycles, changed identities and
over-depth chains fail explicitly. An unowned same-process sibling is excluded.
Main-root visibility/enabled checks remain required, so a modal surface that
disables the main root does not pass this prototype's current availability gate.
Input coordinates remain inside the main root's client rectangle even when the
actual hit is on an owned popup. No popup becomes a new target or allows input
outside those bounds. An accepted foreground popup is preserved during preparation
instead of activating away its menu. Preparatory caption activation still requires
the exact main root and excludes popup captions.

## Build and launch

Use an authorized frozen source/build owner. CMake requires Windows MSVC x64 and
produces the console executable `azrael-multi-pointer.exe` with `/W4 /utf-8`.
It reuses `../vendor/json/single_include/nlohmann/json.hpp`
(nlohmann/json 3.11.3, MIT; license at that vendor's `LICENSE.MIT`). Other libraries
are Windows system libraries, including user32, gdi32, GDI+, ole32, advapi32, bcrypt
and Magnification. There is no
dependency download or product installation.

## Cursor presentation

The layered overlays use premultiplied per-pixel alpha and antialiased vectors.
The white user arrow preserves the approximate Windows silhouette using straight
edges and rounded corners. The model uses the adopted 90%-width Fluent-derived
rounded arrow with a white outline. Concurrent cursors reserve different colors
across independent MCP processes in the Windows logon session, starting with
LAIO Sky Blue Bright `#38BDF8` and contrasting hue families.
`create_pointer.color` can select any of the 72 registered palette colors; the
label uses the matching family's Pastel/Clear colors. Custom HEX still works,
but a color already reserved by a visible cursor is rejected.
Agent corners use radius 1.2 with the original leg angle. `src/assets/cursor-geometry.cjs`
and `scripts/generate-cursor-assets.cjs` generate the same tangent-continuous cubic
contour for the logo SVG and native `modelBody`; segments span at most 45 degrees
to avoid arc/stroke join artifacts. Every Agent color/state uses this shared body.
The user/system pointer silhouette, routing and hotspot transform are unchanged.

Vector and palette data live in `cursor-assets.hpp`; attribution and the complete
upstream license are in `CURSOR-NOTICES.md` and copied to runtime notices.

Labels are always `User` and `Agent 1`, `Agent 2`, etc., independent of locale.
Named Windows object handles reserve the lowest available agent number and a
unique color until the overlay's exit fade ends or the process terminates. Numbers
may be reused afterward; they are presentation identities, not authority. Automatic
allocation supports the 72 registered colors and fails explicitly on exhaustion.
Older running binaries do not participate and need a reconnect to adopt this.
A user gesture waiting in the real
FIFO queue adds a save badge without changing white fill. Model actuation makes
the model opaque immediately; dragging fades/shrinks it in place into a dot.
After activity completes, the model stays opaque for 1000ms, then fades over
200ms to 32% idle opacity. Repeated idle notifications do not extend the hold;
new activity starts a new hold on completion. Reduced motion retains the hold
and skips the fade. This visual timer never prolongs input suppression, focus
ownership or a tool response. Explicit logical moves change coordinates immediately and leave a soft,
body-only 180ms ghost at the prior position. Removal fades/shrinks for 220ms;
stop/shutdown destroy overlays immediately. Proven cooperation activation
crossfades from the native arrow and grows the user arrow from a dot. Physical
tracking is not interpolated or delayed for animation. Reduced Windows client-area
animation settings skip transitions and ghosts. These visual states never submit
input, alter targets or change FIFO admission.

`node scripts/check-multi-pointer-native.cjs --render-only` freezes source and
compiles the runtime for non-actuating native verification without a target
allowlist. It runs source, raw-origin, visibility-guard and cursor rendering checks.
The guard check temporarily tests system-pointer visibility and restores it.
The rendering test writes light/dark frames, checks alpha and motion, and uploads
to a hidden click-through window at 96/144/192 DPI. It does not establish live
mouse collaboration or installed availability. Output belongs to its managed
run and follows the same owner-based cleanup procedure as target preparation.

```text
azrael-multi-pointer.exe --targets C:\absolute\targets.json
```

The parent should launch with `windowsHide: true`, drain stdout and stderr, and keep
stdin open until responses arrive. Send `stop`, then `shutdown` (or EOF) to finish.
EOF cancels active and queued operations; an unterminated final line never runs.
The broker never starts or kills target applications.

## JSONL protocol

One request/response per line. Stdout contains JSON only; no startup banner.
Requests have `{id,method,params}`; `params` defaults to `{}`. IDs are null, integer
or strings of at most 128 UTF-8 bytes. Responses are `{id,result}` or
`{id,error:{code,message,actionExecuted,partial?}}`. Invalid requests do not replay.
Line limit: 65,536 bytes. Shared input queue limit: 16; separate logical-move mailbox
limit: 16. Oversize/overflow errors use a null ID. Input operations execute FIFO;
logical moves are serviced at safe operation boundaries without taking an input
turn. For real-app acceptance, send one model request at a time and observe its
effect; physical mouse operations can still arrive during that model request.

| Method | Parameters / effect |
| --- | --- |
| `hello`, `status` | Observe targets, logical pointers, system cursor and foreground. |
| `create_pointer` | `{pointerId,targetId,x,y,color?}`; at most eight cursors. Color is `#RRGGBB`. |
| `move` | `{pointerId,x,y}`; move the logical state/overlay only. No OS cursor move or foreground activation. |
| `click` | `{pointerId,button}`; button is `left`, `right` or `middle`. |
| `drag` | `{pointerId,x,y,durationMs?}`; left drag to absolute screen end; duration 1–2000ms, default 300ms. |
| `scroll` | `{pointerId,delta}`; nonzero signed Windows wheel units, -12000 to 12000. |
| `key` | `{pointerId,vk,down}`; concrete Windows virtual key (8–254), boolean down. |
| `press` | `{pointerId,keys}`; atomic 1–8 unique concrete VKs, down in order/up in reverse, fully released. |
| `text` | `{pointerId,text}`; UTF-8 converted to Unicode input; 1–4096 bytes and at most 1024 UTF-16 units. |
| `collaboration` | `{enabled:boolean}`; synchronous cooperative routing initialization or release; see below. |
| `remove_pointer` | `{pointerId}`; release that pointer's own synthetic state, remove overlay. |
| `stop` | Release all own synthetic state and destroy every overlay; permits creating new pointers afterward. |
| `shutdown` | Successful stop followed by normal exit. Cleanup failure leaves the broker alive for retry. |

Pointer and target IDs: 1–32 ASCII letters, digits, `_` or `-`. Coordinates are
bounded to +/-1,000,000 and must lie inside the bound root's client rectangle and
the current virtual screen. Generic modifier VKs (`SHIFT`, `CONTROL`, `MENU`),
`VK_PACKET` and `VK_PROCESSKEY` are rejected; use left/right modifier VKs. Key-up
can release only an owned synthetic down. There is no automatic repeated key-down.
Windows keys, both Alt keys, application-menu, screenshot, browser, media and
app-launch keys are unsupported. This excludes Win shortcuts and Alt+Tab/Escape/F4.
Ctrl+Escape and Ctrl+Shift+Escape are rejected in either key order using the active
pointer's tracked modifier state. Cooperative key/text reservations neutralize and
restore physical held keys; outside reservations physical modifiers are rejected
for model keyboard operations. Virtualized mouse operations observe them without cancellation. Windows
still shares modifier state, so a held Ctrl/Shift may change an application's mouse
semantics. App commands and third-party global remapping of otherwise
permitted keys can still have effects beyond their default key meaning.
While collaboration is requested, `key` returns `unsupported_atomicity`; use
`press`. With collaboration off, legacy cross-request key behavior is preserved.

## Autonomous mouse collaboration startup

The native process starts with collaboration off; the public adapter enables it
by default for each real input session. `collaboration({enabled:true})` snapshots
mouse devices, registers only this EXE for Raw Input using `RIDEV_INPUTSINK`, and
initializes the white, dark-outlined `사용자` overlay and system-cursor guard.
Interception covers operations only: one second after the last operation, or at
once after a routing failure outside an operation, the broker unregisters Raw
Input, removes the user overlay, shows the system cursor and releases the cursor
lease (`dormant:true,enabled:false,phase:"off"`). Collaboration stays requested,
and the next actuation initializes routing again before it sends input. Explicit
disable, Stop and shutdown end it as before. Idle device changes, side buttons or
another process's injected input therefore no longer fail a waiting broker.
Successful initialization returns `requested:true,enabled:true,phase:"ready"`
without waiting for physical mouse or keyboard events. There are no
`awaiting_relative_motion` or `probing_suppressed_raw` states, startup suppression
interval, 250ms probe deadline or user-motion admission requirement.

Readiness means synchronous initialization succeeded; it does not assert that
physical Raw Input has already survived suppression. Actual packet origin,
device support, delivery/hook watchdogs, target identity and Stop are checked
during work. An OS registration/initialization failure returns a failure rather
than a pending wait. Startup does not suppress an idle user. Device snapshot,
registration and cursor initialization remain required OS work and can fail.
Physical keyboard events remain counted without failing mouse routing or
advancing its interruption epoch during collaboration. Cooperative model key/text
and batch work buffer physical keyboard input under the reservation described below.
Foreign injection, Stop, disconnect and target invalidation still interrupt.

Immediately before Raw Input registration, enable snapshots at most 256 existing
raw-device entries and verifies every mouse through `RIDI_DEVICEINFO`. Within the
first second after that snapshot, a first `GIDC_ARRIVAL` for an already known mouse
is accepted only when its queried mouse information still matches. This bounded
exception permits initial matching-device notifications; it is not a general
hotplug allowance. Removal, unknown handles/types, changed device information,
duplicate/late arrival and Raw Input from a device outside that snapshot keep the
fail-open policy. The device-list/query itself can fail enable rather than assume
a stable topology. Native `collaboration.deviceDiagnostics` keeps only snapshot
status/count/reason, allowed/rejected counts, one latest device-change sample
(category, opaque device handle, type, phase, known/info-verified flags and reason)
and one latest raw sample (type/handle, mouse/button flags and reason). Device paths,
names, vendor/product IDs and keyboard packet contents are never collected for
these diagnostics. Public projections should omit opaque handles when unnecessary.
With collaboration off, late device-change messages are observation-only; disable
sets phase off and clears the current failure reason without increasing the
lifetime failure counter. Stop/disconnect signals cannot turn an unrequested
collaboration session into a failed one.

Raw packets produced by this EXE's own `SendInput` do not advance the user pointer,
become human gestures or trip the physical absolute-device gate
when a strict own-origin correlation succeeds. The low-level mouse hook records
at most 64 fixed receipts only after exact full-`ULONG_PTR` tag equality and an
injected flag. Raw classification additionally requires a null device, matching
positive-31-bit marker in `RAWMOUSE.ulExtraInformation`, an unconsumed receipt no
older than 100ms, event times within two milliseconds and the matching mouse
message/button transition/wheel delta. An own absolute move must decode to exactly
the receipt's physical point on the same virtual desktop. Each receipt consumes
only one raw packet. No raw/private extra-info value is exposed. Unknown, stale,
foreign, physical-device or absolute packets that do not meet these predicates
still follow the existing fail-open guards. Marker correlation is not an
authentication boundary or a claim about the component producing an event.

`deviceDiagnostics.ignoredOwnRawPackets` counts these excluded packets;
`lastRaw.ownExtraInfoLow32` and `lastRaw.ownReceiptMatched` expose only boolean
classifier observations.

`lastRaw.receiptMismatches` retains at most eight newest trusted receipts when
an own-marker/null-device raw packet fails correlation. Each entry contains only
`kind`, first-rejection `reason`, independent `shapeReason`, signed `timeDeltaMs`,
`ageMs` (`-1` for a future receipt), and `consumed`. Shape diagnostics distinguish
relative nonzero deltas, button kind and button data even when a consumed/stale
receipt was rejected first. Diagnostic copies do not change input admission.
The acceptance predicate and its time, age, tag and consumption limits are unchanged.

The pure classifier is retained in `raw-origin.hpp` with
`raw-origin-selftest.cpp` to catch future edits that broaden the exception to all
zero-device/absolute packets, accept stale/consumed receipts, or hide physical
packets. The optional CMake target `azrael-multi-pointer-raw-origin-selftest` is
excluded from the default build and takes no arguments. It has no input/device
operations; its exit code and check summary validate only deterministic predicate
cases. Actual LL/Raw ordering and metadata preservation remain manual runtime gates.

`hello`/`status` check connection, desktop and pinned target identity independently
of model mutation/routing-failure gates. A failed collaboration session remains
inspectable without calling the mutation boundary or processing logical moves as
part of that query. Request errors retain `partial.collaboration` before synthetic
cleanup so the original raw failure is not concealed by cleanup input. Permission/
identity failures remain errors and retain required held-state safety cleanup.

Ordinary native user input passes through while no input participant owns a turn.
During a model operation or an admitted human gesture, supported physical mouse
legacy events are suppressed, relative Raw Input updates the independent user
overlay, and user down/wheel events enter the same FIFO as model input requests.
A click does not cancel the model or end collaboration. A down admits a position
and target before up completes that same ticket, so subsequent model requests
cannot overtake an incomplete human gesture. The recording must finish in two
seconds, contains at most 128 points, and supports left/right/middle click/drag or
a single vertical wheel event. Replay preserves its bounded duration and recorded
path. Queued human intent expires after five seconds rather than becoming an
unbounded stale click. A model click/drag/chord/text request remains atomic once application input
starts. No model task lease is held while observing, waiting on another tool call
or between completed input requests. Logical moves use a separate mailbox and do
not change the coordinates frozen for the current action.

Human intent pins the exposed window/control, PID/process creation/executable,
user/integrity/session/desktop, thread, focus and window geometry at submission.
It is revalidated before input; unavailable/covered/replaced controls, changed
focus/geometry or paths leaving the original window are skipped without replay.
Human actions can target ordinary same-user non-elevated processes outside the
model allowlist, through this separate physical-user route. They do not add model
targets. Titlebar drags that change window geometry, cross-window drag/capture,
changed application content undetectable from these identity/focus/geometry checks,
absolute mice, touch/pen, horizontal wheel and multiple-button gestures are not
accepted as verified collaboration. Native idle input remains available for those
operations. On turn completion the broker restores the latest user position only
over a freshly verified same-user, non-higher-integrity default-desktop process;
unsafe or failed restoration fails open. If routing fails while the cursor is at a
model position, the last logical user position is kept for at most 1500ms and the
broker moves the cursor back there with `SetCursorPos` after its held buttons are
released. This moves only the user's cursor and sends no click or key. Handback retries only while revalidating the latest user position,
for at most 200ms of cooperative handback time; it does not retain an input lease
indefinitely while the model is idle.

Physical keyboard events outside reservations are observed without cancelling
virtualized mouse work. During cooperative `press`, `text` and `batch`, physical
keys are suppressed and buffered until synchronized original-focus restoration.
Restoration is best effort; if the exact original focus is not observed, the
operation completes and buffered user keys are dropped (`droppedEvents`).
Restoration is deferred only with `keepFocus:true` (up to 30s); omitted or
false restores immediately. During the deferral physical keys are buffered and trigger
restoration plus replay; a physical click cancels it; the next operation resumes
with the same original destination; cleanup restores pending focus.
Keyboard input after a click is verified by the clicked HWND or its root holding
focus (Chromium keeps focus on the top-level window and routes keys to the
clicked content), so browser content windows and single-HWND apps are accepted.
IME composition itself remains shared and unvirtualized. Foreign
injection, unsupported devices/targets, mouse queue overflow and missing Raw Input fail
open in the same way. Own tagged input must be observed by its hook within 20ms;
unmatched suppressed/raw motion has bounded watchdog checks. RAW motion without
hook motion fails routing only when sustained (at least 4 packets over 100ms); one
late packet at the end of a slow movement is ordinary. A silently removed
hook can leak input before its loss is detected; this EXE has no driver-level
guarantee. Other apps consuming Raw Input can receive raw data despite legacy-hook
suppression, and their registrations cannot be reliably inferred here. Such app
compatibility is explicitly unverified, with `rawConsumerAppsVerified:false`.
Relative counts are mapped directly to user pixels while captured; Windows pointer
acceleration is not emulated. Both routing limits require actual device/app tests.

`result.collaboration` exposes `requested`, `enabled`, `capability_pending`,
`failed`, `phase` (`off`, `ready`, `failed`), `suppression`, `modelActive`, `user:{x,y}`,
queue sizes, raw/suppressed-event counters and bounded failure/completion statistics.
There is no hidden auto-enable. Disable, emergency stop, explicit stop and EOF
release routing and synthetic held state. The hook itself contains only bounded
atomic updates and suppression decisions; Raw Input processing, target pinning,
queueing and overlay rendering run outside low-level callbacks.

## Keyboard reservations and batches

Every actuation first waits for a pause in the user's typing: 700ms without a
physical key, for at most 3000ms. Nothing is suppressed and focus does not move
while waiting. A user who keeps typing is not interrupted; the request fails with
`user_typing`, `actionExecuted:false`. Injected keys (remote control included) do
not count as typing. Taking focus during Hangul composition makes Chromium delete
the syllable, which remains possible for a syllable left composing after the pause.

Cooperative standalone `click` and `scroll` now reserve the keyboard for 1000ms;
`drag` reserves its validated duration plus 1000ms (at most 3000ms), before target
activation. Completion and failure cleanup release model input, restore the original
foreground/focused HWND and deliver buffered physical keys in order. This also
runs when no key arrived. Batch steps share their outer reservation and do not
restart or extend its deadline. Explicitly disabled collaboration does not reserve.
DOM focus, caret selection and IME composition are not separately snapshotted.

`batch({pointerId,steps,maxMs?,operationId?})` executes 1–16 `click`, `text`,
`press` or `wait` steps against one pointer/target under a single operation identity.
Click steps require `button` and may provide paired screen `x`/`y`; text steps
require `text`, press steps require existing concrete `keys`, and wait steps
require `durationMs` (integer 1–1000). All fields and
coordinates are validated before reserving. Total text is at most 1024 UTF-16
units. No nested batches, per-step IDs or target switches.
The reservation defaults to 750ms and accepts 100–2000ms. The sum of waits must
be less than that budget, and waiting still observes Stop and reservation expiry. Other queued gestures
and logical moves cannot run between steps. Each chord/text is inserted in one
SendInput call; target focus is observed for up to 100ms and pinned for the packet.
App effects and clicked-element semantics still need independent observation.

The UI-thread hook buffers physical edges in fixed storage (4096 events),
tracks their state separately, and preserves foreign-injection/Stop behavior.
Held physical keys are temporarily released before model work; only modifiers are pressed again afterwards. After model
releases, the original process/root/focused child is revalidated and restored,
held keys reconstructed, and buffered edges inserted in order. Consumed records
are zeroized. The existing user cursor waiting visual covers this reservation.
Results expose counts/restoration/pending/failure, not key contents.
`restoreOutcome` distinguishes idle, active, deferred, restored, user_selection,
foreground_changed, origin_invalid and focus_unconfirmed. `restoreAttempts`
counts activation calls, not input deliveries. Cleanup has a separate drain
and focus window without extending the input deadline or the safety ceiling.
Only the pinned model window, its owned popups or the original foreground
permit return. A physical click vetoes it even between attempts. Unverified
destinations never get buffered keys. Run `--focus-return-live-selftest` on
an idle Windows desktop for real HWND tests with simulated selection signals. Batch progress
uses completedSteps, zero-based failedStep, totalSteps, completed and budgetMs.

At 3072 events or budget expiry, the UI thread requests abort; synchronized broker
cleanup owns replay. The independent input-safety guard recovers hung suppression as described below.
Overflow, destroyed original focus, rejected activation, uncertain insertion or
focus-changing user shortcuts can leave unresolved input; no blind redirection or
replay is allowed. This is cooperative scheduling on shared Windows input, not
independent per-window keyboards or virtualized IME. Physical concurrency and
third-party drivers require separate real-device acceptance.

## Independent input safety

Before any cooperative suppression, an independently responsive process installs a physical-Esc hook and watches an inherited handle to this exact helper. Esc-down, repeat and matching up are consumed only for an emergency started during suppression; model/injected Esc and idle Esc pass through. A hook fallback in the UI uses the same shared Esc latch before keyboard buffering; either hook can consume the down and the other can consume the matching up.

The union of keyboard and mouse gates has an absolute 10000ms ceiling from its first arm. Overlapping gates and heartbeat never extend it. Existing operation budgets remain shorter. The guard requests cancellation at 9750ms, or after 1500ms without a UI heartbeat, or immediately on Esc. Cleanup has at most 250ms; if suppression remains, it terminates only the inherited input-owning helper, waits for process exit, and releases the model key/button ledger. Downs are published before insertion and ups cleared only after confirmed insertion; releases are never application-action retries. Guard failure or a latched cancellation refuses further suppression in that native helper. Normal adapter error cleanup retires the helper; a fresh helper is required for later input. A forced/unknown exit is not automatically retried. Recovery writes bounded metadata to the existing stderr channel; no key contents or buffer are logged.

Normal cancellation retains validated focus restoration and buffered-key replay. During emergency releases, guardian hooks track non-injected physical key/button edges and filter own-tag injected UP events if the same physical key/button is held. Ordinary physical input is not newly suppressed during cleanup. Forced termination removes the helper hooks but loses its in-memory user buffer and may leave focus unresolved. No independent process blindly replays those events. Cursor visibility has its existing separate guard. OS-wide stalls and third-party hooks/drivers remain outside this guarantee. A consumed Esc release remains swallowed after normal cleanup; the separate guard can wait up to ten seconds for that release after helper exit.

`--input-safety-live-selftest` verifies normal disarm, a stalled owned helper, and the ten-second deadline despite continued heartbeat; it does not synthesize physical keyboard input.

## Operation identity and bounded recovery

`click`, `drag`, `scroll`, `key`, `press` and `text` accept optional positive safe
integer `operationId` (1–9007199254740991). The MCP assigns a new increasing ID for
each new intended mutation and reuses it only to query/reissue that same operation.
Native code retains the last 64 operation outcomes/budgets and an admitted high
watermark. A duplicate ID returns the stored outcome with `duplicateOperation:true`
or `operation_pending`; it never repeats application input. Changed parameters
return `operation_conflict`. Evicted IDs at/below the watermark return
`retired_operation`, rather than becoming replayable. Without an explicit ID,
native uses a positive-safe-integer request ID or generates an increasing local
one; string/null legacy correlation IDs alone do not identify a cross-call intent.
Cached observations are historical; obtain status separately for current state.

An intended operation gets at most three fresh preparation rounds and five seconds
of active preparation. Foreground/occlusion failures with zero accepted application
input can re-enter the back of the FIFO with the same operation and counters.
Already waiting human operations run before that recovery continuation. Queue
waiting, captures and status do not reset its budget. Readiness checks use current
identity, main-client geometry and exposed hit/foreground surface; they do not prove
unchanged application content or focus meaning. Existing exact-target activation
is permitted, including at most one caption input attempt per intended operation.
Unrelated covering windows are never moved/closed or clicked through, and minimized
windows are not restored under implicit authority.

After any accepted application button/wheel/key/text input, failures release own
held state and return `observeRequired:true`; the old mutation/path is not retried.
Identity changes, explicit stop/revocation, cleanup uncertainty, routing failure
and physical-keyboard interruption are not preparation recovery conditions. A new
ID after a failed operation is a new explicit intended action, whose prior failure
remains retained; native does not infer that a fresh screenshot makes replay safe.

`result.recovery` / `error.partial.recovery` report operation ID, round/active-time
budget, accepted application inputs, last blocker, exhausted/observe-required/
uncertain-delivery/completed flags. Preparation cursor moves/caption selection are
counted separately from application mutations; total delivery counts cover all
preparation rounds. Exhaustion stops that operation and leaves native physical
input available. Budgets and gesture deadlines are cooperative; Win32 calls and
scheduling can add latency. Successful SendInput remains delivery evidence only.

During initialized mouse cooperation, a separate same-executable guard hides the
system cursor using `MagShowSystemCursor`; logical user/model overlays remain
visible. Hiding lasts while routing is active and requires a visible replacement
user overlay. The replacement and the system cursor are not shown together: the
replacement is shown only with the cursor lease and is hidden as soon as routing
is not ready. Failed initialization or a missing user
overlay does not hide the native pointer. The broker waits for the initial hide
acknowledgment before positional input. Subsequent health checks are nonblocking;
unchanged acknowledged visibility does not issue another guard command. The
`visibilityCommands` counter reports actual control commands, not compositor
observations. At handoff it restores the user position,
then drains and revalidates before a final position restore and nonblocking
capture release while the system pointer remains hidden. The bounded
drain is not a global hardware-input barrier. Routing failure,
disable, stop and shutdown request display restoration. The guard also restores
display on broker exit or a two-second UI heartbeat timeout; a separate broker
heartbeat detects a stalled input worker. No cursor theme, registry settings or
target process are modified. Legacy collaboration-OFF input is unchanged.

`collaboration.systemCursor` reports `supported`, `hidden`, `restorePending`,
`guardReady`, `lastError` and `skipped`. Hiding is visual only: when another
broker's guard holds the exclusive session/desktop lease, or this guard does not
become ready, nothing is hidden, `skipped` is true and cooperative input
continues without a replacement overlay. The lease is taken for active routing,
released when the cursor is shown, and retried every 250ms while another broker
holds it. A guard without the lease never changes cursor visibility. No other
cursor-hiding mechanism is substituted.
Whole-process-tree termination or a hung visibility API can prevent recovery;
the independent guard must remain runnable. Visibility does not establish input
isolation or fix coordinate jumps. Native API/lifecycle checks and real desktop
visual acceptance are distinct.

Successful results include `mode:"switched"`, `globalInput:true`,
`appEffectVerified:false`, `actionExecuted`, `deliveredInputs`, `targets`, `pointers`,
`physicalCursorObserved`, optional `physicalCursor:{x,y}`, `foregroundHwnd`,
`foregroundRootHwnd`, `syntheticOwner`, `cleanupPending`, and
`emergencyHotkey:{chord:"Ctrl+Alt+Pause",registered:boolean}`. Per-request
`activationPath` is `none`, `already_foreground`, `forced_foreground`,
`caption_scan` or `caption_click`; `activationDeliveredInputs` counts accepted
caption activation inputs. `deliveredInputs` includes those activation inputs;
cleanup releases are separate. Error partial records also include activation path
and count, so a failed client action never conceals a preparatory caption click.
Target records use `targetId,pid,createdFileTime,hwnd,executable`; pointer records
use `pointerId,targetId,x,y`. Handles/FILETIMEs are hex strings.
For `hello`/`status`, each pointer also has `hitObservation:{worker,ui}`: read-only
`WindowFromPoint` observations taken sequentially on the broker worker and overlay
UI thread. Each contains the point, observer PID/thread/tick, expected target
PID/root/thread, observed HWND/PID/root/thread/visible/enabled/broker-owned flag,
foreground HWND/root/PID/thread, and exact-hit/foreground match flags. These are
bounded to the existing eight pointers and include no window titles or unrelated
executable paths. The snapshots may differ because of caller-thread behavior or
changes between samples; they do not authorize input or prove app effects.
`hitSurface` and `foregroundSurface` describe the same main-or-owned-popup decision
used by input checks, including accepted/owned-popup flags, a stable rejection
reason and at most 17 HWND/thread entries in `ownerChain`.

Client hit/foreground rejection errors include the exact guard's observed snapshot
as `error.partial.hitObservation`, captured before cleanup. They preserve the same
strict hit and foreground predicates; observation does not bypass an occluder.

Results include `interference`, and ordinary errors include
`error.partial.interference` captured before synthetic-release cleanup. It reports
request `baselineEpoch`, atomic `currentEpoch`, `epochChanged`, cumulative
`ownTaggedMouseEvents`, `ownTaggedKeyboardEvents`, `foreignMouseEvents`,
`foreignKeyboardEvents`, `targetWindowDestroyEvents`, `emergencyRequested`, and
`disconnected`. `lastForeign` contains at most one latest mouse, keyboard or
target-window-destroy sample: kind/message category, capture `observedAtTick64`,
and Windows `eventTime`. Mouse/keyboard samples also include `injected`,
`lowerIntegrityInjected`, `extraInfoZero`, `low32MatchesOwnTag` and
`extraInfoUpper32Zero`; only mouse samples include a point. The two width flags
compare bits without exposing either extra-info value; they are diagnostics only
and never make a mismatched full-width tag count as an own event.
It never exposes private own-tag values, foreign extra-info values, keyboard
virtual keys/scancodes/text or event history. Hook callbacks only update lock-free
atomics, with no allocation, logging, waiting or locks. Snapshot reads try at most
three times: `snapshotCoherent:false` means the latest sample is omitted and
counters are individual atomic observations. Epoch/disconnect/emergency fields
are separate atomic observations and may advance during sampling. A later foreign
event can replace the event that first caused interruption before the error is
sampled. An untagged event is not proof of human input: these fields distinguish
observed tags/flags and cannot identify its originating process or prove that an
injected tag was preserved or transformed. All interruption guards and pass-through
behavior remain unchanged.

Errors after actuation include partial delivery count, foreground activation
attempt and synthetic release outcome where available. `actionExecuted` also
becomes true after successful foreground activation, even if later input fails.
The logical drag position commits at completion; after interruption it remains at
its pre-drag position while the OS cursor may be partway along the path. Query
status for the observed cursor; do not replay the failed action automatically.

## Input and interference limits

Switched mode intentionally changes the real foreground window and system cursor.
It is global OS input, not simultaneous application-local independent input. Each
pointer retains a separate logical position; actuation from one never changes
another pointer's state. No invisible global fallback exists behind `move`.

Before actuation the broker refuses physical buttons/modifiers already held,
force-activates the bound root (below), verifies actual OS foreground,
and checks that the visible hit window belongs to that exact process and bound
main-or-owned-popup surface. An accepted foreground owned popup needs no activation.
Each mouse event and keyboard packet rechecks identity, client point, hit and foreground.
A background broker has no foreground entitlement, so a plain
`SetForegroundWindow` is normally refused. Forced activation therefore attaches
the broker thread to the current foreground and target input queues, raises the
exact root to `HWND_TOPMOST` and back to `HWND_NOTOPMOST` without activation,
calls `BringWindowToTop`, `SetForegroundWindow` and `SetActiveWindow`, always
detaches both queues, and observes foreground for at most 200ms. It sends no
application input and changes no setting.

If forced activation does not make the exact root foreground, the
only preparatory input exception is one natural click on that bound root's exposed
nonclient caption. This is explicit global Switched input, outside the client
rectangle; it never substitutes a client or another window's click. At most 64
candidate points are scanned in the top strip from the outer window top to
`ClientToScreen(0,0).y`, within one cooperative 750ms scan/input budget.
Near-edge offsets of 48/64 pixels and center/quarter positions across four rows
are tried before the remaining coarse grid, with clamping and deduplication under
the same 64-point cap, to cover narrow exposed caption strips. Occluded
points are skipped before sending `WM_NCHITTEST`. The exact root must return
`HTCAPTION` within a timeout of at most 100ms; system-menu, resize, min/max and close
hit codes are excluded. Coordinates outside the message's signed 16-bit range are
not candidates. Identity, desktop, geometry, visible exact process/root hit,
physical-held state, interference generation and exact `HTCAPTION` are rechecked
before each of the tagged absolute move, left-down and left-up events. The button
is tracked for ordinary interruption cleanup. This exception requires no synthetic
keys/buttons already held, so modifiers cannot alter the preparatory click.

After the click, foreground is observed for at most 200ms before proceeding to the
ordinary client hit gate and requested input. If no exposed caption is found, no
activation clicks are sent; if checks fail after delivery, the partial error
reports accepted inputs and does not replay. There is no key/Alt emulation,
setting change or timeout reset.
Custom titlebars extending entirely into the client area and occluded captions
therefore cannot use this exception. Caption scan/wait budgets are cooperative;
OS calls and scheduling add latency, and check/input races remain possible.

Failed activation, occlusion, target disappearance, desktop change or short
`SendInput` delivery returns an error. Forced model activation and exact original
user-focus restoration may temporarily attach input threads, with mandatory detach. No `SetKeyboardState`, PostMessage
input, or APIs in a target process are used.

A keyboard step after a batch click waits for the exact child HWND hit before
the click to receive focus. Standalone text requires the child HWND at its input
point to be focused; it does not implicitly click. The broker revalidates the hit
and focus around insertion. If the hit is only a root or a shared Chromium render
window, this path cannot prove control focus and rejects keyboard delivery.
Application-level verification still requires observing the result separately.

WH_MOUSE_LL / WH_KEYBOARD_LL run in this EXE on the original responsive message
thread. With collaboration off, callbacks pass physical input through; explicit
collaboration suppression is described above. A per-process `dwExtraInfo` marker is
generated with `BCryptGenRandom` into a DWORD, masked to a positive 31-bit value,
rejected if zero, stored as `ULONG_PTR`, and sent unchanged. The positive 31-bit
width is intended to preserve the value across common 32/64-bit zero/sign-extension
paths; compatibility still requires actual transport evidence. Own-event detection
continues to require exact full-width callback equality. The marker is a correlation
hint, not an authentication boundary; target identity and authority gates remain
independent. A mismatch does not identify the component that changed or originated
an event, and no responsible transport or third-party product is established by
the marker alone. With collaboration off, physical and foreign injected
events increment an interruption generation; active drag/text stop at the next
checked event boundary and release tracked own held keys/buttons. Idle held state
also releases on interference. Changing the active input pointer releases the
previous owner's state first. Cooperative key/text reservations have a 750ms budget; drag
duration is capped at two seconds. Win32 validation/dispatch and scheduling may
add latency, so neither is a hard real-time guarantee.

Ctrl+Alt+Pause stops input and clears overlays if OS hotkey registration succeeds.
Status reports actual registration, which may fail if the chord is reserved.
Outside explicit mouse suppression and keyboard reservations, physical input passes through.
There is no guaranteed physical/synthetic key
ownership separation in Windows: a human pressing the same key during a synthetic
hold can overlap a cleanup release outside reservations. Reservations separate
tracked key state through suppression/replay; they do not create independent OS focus.
Hooks may be removed by Windows after an OS timeout; installation success is not
continuous hook-health proof. The small callbacks avoid blocking work, but this
prototype requires actual interference and emergency-stop tests.

Cleanup sends up events only for tracked own synthetic downs. Cleanup may occur
after a physical foreground change; releases still act globally
on the current OS input state and may be observed by the new foreground window.
A failed release
sets `cleanupPending`, blocks new actions, is retried while idle, and makes stop or
shutdown return `cleanup_failed`; a failed final disconnect cleanup exits with code
2. A successful stop clears all cursors and allows recreation. A process crash or
forced termination cannot guarantee release. SendInput acceptance never proves
the target application changed; all results keep `appEffectVerified:false`.

## Curved drag

In addition to endpoint x/y, `drag` accepts `points:[[x,y],...]` with 2..32 integer physical-screen anchors, including start/end. The coordinate forms are mutually exclusive. Start position is the first anchor; button-down occurs only after complete generated delivery-pixel bounds validation and normal preparation. Consecutive duplicates collapse; an entirely stationary path is invalid. Centripetal Catmull-Rom alpha 0.5 uses reflected neighbors and zero tension for open strokes. Only an exact first/last pixel match closes a stroke. Closed strokes use cyclic neighbors and tension 5 - 4*sqrt(2) (about -0.656854) throughout. For a near-circle, pass the top, right, bottom, left and top points of the same circle in order. Piece conversion to cubic Bezier and adaptive control-hull subdivision bound chord error to 0.25px before pixel rounding; approximate arc-length sampling includes every anchor, uses <=2px travel / <=10ms intended cadence and refuses paths above 2048 delivery samples. Duration is 50..2000ms, default 300ms, not an OS timing guarantee. Every event retains existing target/hit/Stop/cleanup/no-replay checks. Cooperative keyboard reservation applies as described above. No obstacle planning or pressure input is implied.

`--curve-selftest` covers exact endpoints/anchors, open and closed seams, five-point circle accuracy, symmetric and uneven-knot geometry, spacing, duplicate handling and bounded refusal. The normal build runs it. Real SDK `scripts/verify-windows.cjs --curve` checks application-observed curved and original straight strokes in an owned canvas; geometry tests alone do not verify application output.

## Overlay and diagnostics

Tiny colored cursor triangles with neutral native-font ID labels use topmost,
layered, transparent, no-activate tool windows, color-key transparency and
`HTTRANSPARENT`. They neither intentionally intercept clicks nor steal focus.
They are visible on the active desktop only. Actual click-through, focus, multi-DPI,
light/dark visibility and app behavior remain visual/runtime acceptance gates.

Stderr emits bounded structured startup/shutdown, operation-name and stable error
code records with UTC timestamps, prototype version and platform. It does not log
raw requests, text, executable paths or request IDs. The parent owns capture,
storage limits and lifecycle of these diagnostic streams; this EXE creates no log
files, caches, target-file backups or app-state fixtures. Exit 1 means startup or
broker failure; exit 2 means final synthetic cleanup failed.
