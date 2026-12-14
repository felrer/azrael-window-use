#pragma once
#include "platform.hpp"
#include <functional>

namespace mp {
// UI-thread owned. The low-level hook only appends fixed-size records and marks
// an abort; identity, focus and SendInput work run outside the hook callback.
struct KeyboardBuffer {
    struct Event { DWORD vk=0, scan=0, flags=0; };
    static constexpr size_t capacity=4096, highWater=3072;
    std::array<Event,capacity> events{};
    size_t count=0, delivered=0;
    bool overflow=false;
    bool append(Event event) noexcept {
        if (count==capacity) { overflow=true; return false; }
        events[count++]=event; return true;
    }
    void reset() noexcept { count=delivered=0; overflow=false; }
};

class KeyboardReservation {
    std::atomic<bool>& reserved;
    ULONG_PTR& tag;
    Target origin;
    HWND focus=nullptr;
    DWORD focusThread=0;
    std::array<bool,256> initial{}, neutralized{}, modelHeld{};
    bool rootDestroyed=false, focusDestroyed=false, finishing=false;
    bool restored=false, abortRequested=false, abortNotified=false, deliveryUncertain=false;
    uint64_t deadline=0;
    size_t replayed=0, dropped=0;
    const char* failure="";
    // Deferred restoration keeps the model target in front between operations.
    // Physical keys during the wait are buffered and trigger restoration at once.
    bool deferred=false, restoreRequested=false;
    uint64_t deferredUntil=0;
    HWND modelRoot=nullptr;
    bool userSelected=false, cleaning=false;
    const char* restoreOutcome="idle";
    unsigned restoreAttempts=0;

    // Never infer ownership from the foreground observed at the end of input:
    // it may already be a different application. Follow only explicit owners.
    bool modelForeground(HWND current) const {
        if (!modelRoot || !IsWindow(modelRoot)) return false;
        for (unsigned depth=0; current && depth<32; ++depth) {
            if (current==modelRoot) return true;
            current=GetWindow(current,GW_OWNER);
        }
        return false;
    }
    bool mayRestore() const {
        const HWND current=GetForegroundWindow();
        return !userSelected && (current==origin.hwnd || modelForeground(current));
    }

    static bool keyboardKey(unsigned vk) noexcept {
        return vk>VK_XBUTTON2 && vk!=VK_SHIFT && vk!=VK_CONTROL && vk!=VK_MENU;
    }
    // Keys that only change the meaning of other keys. Pressing one again does
    // not type or delete anything, unlike an ordinary key.
    static bool modifierKey(unsigned vk) noexcept {
        return (vk>=VK_LSHIFT && vk<=VK_RMENU) || vk==VK_LWIN || vk==VK_RWIN;
    }
    INPUT input(const KeyboardBuffer::Event& event) const noexcept {
        INPUT out{}; out.type=INPUT_KEYBOARD;
        out.ki.wVk=static_cast<WORD>(event.vk);
        out.ki.wScan=static_cast<WORD>(event.scan);
        out.ki.dwFlags=(event.flags&LLKHF_UP?KEYEVENTF_KEYUP:0) |
            (event.flags&LLKHF_EXTENDED?KEYEVENTF_EXTENDEDKEY:0);
        if (event.scan) { out.ki.wVk=0; out.ki.dwFlags|=KEYEVENTF_SCANCODE; }
        out.ki.dwExtraInfo=tag; return out;
    }
    KeyboardBuffer::Event key(unsigned vk,bool up) const noexcept {
        const UINT scan=MapVirtualKeyExW(vk,MAPVK_VK_TO_VSC_EX,GetKeyboardLayout(origin.thread));
        return {vk,scan&0xff,static_cast<DWORD>((up?LLKHF_UP:0)|((scan&0xff00)?LLKHF_EXTENDED:0))};
    }
    void validateOrigin() {
        require(!rootDestroyed && !focusDestroyed,"keyboard_restore","Original keyboard window was destroyed");
        origin.validate();
        DWORD pid=0; const DWORD thread=GetWindowThreadProcessId(focus,&pid);
        require(IsWindow(focus) && thread==focusThread && pid==origin.pid &&
            GetAncestor(focus,GA_ROOT)==origin.hwnd,"keyboard_restore","Original focused window identity changed");
    }
    bool hasDestinationFocus() const {
        GUITHREADINFO info{sizeof(info)};
        return GetForegroundWindow()==origin.hwnd && GetGUIThreadInfo(origin.thread,&info) &&
            (info.hwndFocus==focus || (focus==origin.hwnd && !info.hwndFocus));
    }
    void requireDestination() {
        validateOrigin();
        require(hasDestinationFocus(),
            "keyboard_restore","Original keyboard focus is not restored; buffered input remains pending");
    }
    // Best effort: browsers and Electron apps may move focus to another child
    // after activation, so exact restoration is not always observable. When it
    // fails the model operation still completes; keys buffered from the user
    // are then dropped instead of being delivered to an unverified window.
    void restoreFocus() {
        restored=false;
        const auto until=GetTickCount64()+240;
        for (;;) {
            if (!mayRestore()) { restoreOutcome=userSelected?"user_selection":"foreground_changed"; break; }
            const auto now=GetTickCount64();
            const bool activate=!restoreAttempts || (restoreAttempts==1 && now>=until-160);
            // Full token/process verification is needed at activation and confirmation,
            // not during every 2ms wait interval.
            if (activate || hasDestinationFocus()) {
                try { validateOrigin(); } catch (...) { restoreOutcome="origin_invalid"; break; }
                if (hasDestinationFocus() && !userSelected) { restored=true; restoreOutcome="restored"; break; }
            }
            if (now>=until) { restoreOutcome="focus_unconfirmed"; break; }
            if (activate) {
                if (!mayRestore()) { restoreOutcome="foreground_changed"; break; }
                ++restoreAttempts;
                forceForegroundWindow(origin.hwnd,focus);
            }
            if (waitTick) waitTick();
            Sleep(2);
        }
        if (!restored || restoreAttempts>1) diagnostic("INFO","focus_return",restoreOutcome);
    }
    void send(const KeyboardBuffer::Event& event,bool destination) {
        if (destination) requireDestination();
        INPUT out=input(event);
        // A failed/partial injection has no automatic retry. Windows supplies
        // insertion counts, not a receipt from the destination application.
        if (SendInput(1,&out,sizeof(out))!=1) {
            deliveryUncertain=true;
            throw Failure("keyboard_delivery","Keyboard delivery failed; automatic replay is disabled",status());
        }
    }
public:
    KeyboardBuffer buffer;
    std::function<void()> waitTick;
    // Set while a deferral only waits for the target to consume model input.
    std::function<bool()> settled;
    KeyboardReservation(std::atomic<bool>& active,ULONG_PTR& ownTag):reserved(active),tag(ownTag) {}
    bool active() const noexcept { return reserved.load(); }
    bool intercept(const KBDLLHOOKSTRUCT& event) noexcept {
        if (event.flags&LLKHF_INJECTED) return false;
        if (deferred) { buffer.append({event.vkCode,event.scanCode,event.flags}); restoreRequested=true; return true; }
        if (!active() && !finishing) return false;
        buffer.append({event.vkCode,event.scanCode,event.flags});
        if (buffer.count>=KeyboardBuffer::highWater) requestAbort("buffer_high_water");
        if (buffer.overflow) failure="buffer_overflow";
        return true;
    }
    void observeOwn(const KBDLLHOOKSTRUCT& event) noexcept {
        if (active() && !finishing && event.vkCode<256)
            modelHeld[event.vkCode]=(event.flags&LLKHF_UP)==0;
    }
    void destroyed(HWND window) noexcept {
        if (!active() && !deferred) return;
        if (window==modelRoot) modelRoot=nullptr;
        if (window==origin.hwnd) rootDestroyed=true;
        if (window==focus) focusDestroyed=true;
        if (rootDestroyed || focusDestroyed) requestAbort("original_window_destroyed");
    }
    bool requestAbort(const char* reason) noexcept {
        if (!active() || abortRequested) return false;
        abortRequested=true; failure=reason; return true;
    }
    void startCleanup() noexcept { cleaning=true; }
    bool expired(uint64_t now) const noexcept { return active() && !cleaning && now>=deadline; }
    bool takeAbortNotification() noexcept {
        if (!abortRequested || abortNotified) return false;
        abortNotified=true; return true;
    }
    json status() const {
        return {{"active",active()},{"bufferedEvents",buffer.count},{"replayedEvents",replayed},{"droppedEvents",dropped},
            {"restoreOutcome",restoreOutcome},{"restoreAttempts",restoreAttempts},{"restored",restored},{"pending",active() || deliveryUncertain || buffer.overflow || buffer.delivered<buffer.count},
            {"failure",*failure?json(failure):json(nullptr)},{"abortRequested",abortRequested},{"deferredRestore",deferred}};
    }
    void begin(unsigned maxMs, HWND targetRoot) {
        // A following operation inside the deferral keeps the original user
        // window as the restore destination; nothing is restored in between.
        bool resume=false;
        if (deferred) {
            if (!mayRestore() || deferredDue(GetTickCount64())) finishDeferred();
            else { deferred=false; try { validateOrigin(); resume=true; } catch (...) {} }
        }
        require(!active(),"keyboard_reservation","A keyboard reservation is already active");
        require(!deliveryUncertain && !buffer.overflow && buffer.delivered==buffer.count,"keyboard_reservation","Undelivered keyboard input prevents a new reservation");
        // Public batches are capped at 2000ms. Mouse drags can run for 2000ms
        // and additionally need their bounded foreground-preparation allowance.
        require(maxMs>0 && maxMs<=3000,"invalid_params","Keyboard reservation must be between 1 and 3000 ms");
        checkDesktop();
        if (!resume) {
        origin.hwnd=GetForegroundWindow();
        require(origin.hwnd && GetAncestor(origin.hwnd,GA_ROOT)==origin.hwnd,"keyboard_reservation","Cannot pin original foreground root");
        origin.thread=GetWindowThreadProcessId(origin.hwnd,&origin.pid);
        origin.process=Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,origin.pid));
        require(origin.process.value!=nullptr,"keyboard_reservation","Cannot pin original keyboard process");
        origin.born=creation(origin.process.value); origin.path=normalizedPath(executable(origin.process.value));
        origin.destroyed->store(false); rootDestroyed=focusDestroyed=false;
        GUITHREADINFO info{sizeof(info)};
        require(GetGUIThreadInfo(origin.thread,&info),"keyboard_reservation","Cannot pin original keyboard focus");
        // A foreground window without a focused child restores to its root.
        focus=info.hwndFocus?info.hwndFocus:origin.hwnd; focusThread=GetWindowThreadProcessId(focus,nullptr);
        validateOrigin(); requireDestination();
        }
        modelRoot=targetRoot; userSelected=cleaning=false;
        restoreOutcome="active"; restoreAttempts=0;
        buffer.reset(); initial.fill(false); neutralized.fill(false); modelHeld.fill(false);
        restored=false; abortRequested=abortNotified=false; failure=""; replayed=0; dropped=0;
        // Sample before injecting releases: GetAsyncKeyState is shared logical
        // state, so querying after neutralization would lose initially held keys.
        for (unsigned vk=1;vk<256;++vk) if (keyboardKey(vk)) initial[vk]=(GetAsyncKeyState(vk)&0x8000)!=0;
        deadline=GetTickCount64()+maxMs; reserved.store(true); finishing=true;
        try {
            // Every held key is released for the model. Only modifiers are pressed
            // again afterwards: re-pressing an ordinary key would type or delete once
            // more, and a key still held continues through its own auto-repeat.
            for (unsigned vk=1;vk<256;++vk) if (initial[vk]) { send(key(vk,true),!resume); neutralized[vk]=modifierKey(vk); }
            finishing=false;
        } catch (...) { finishing=false; requestAbort("neutralization_failed"); throw; }
    }
    // Ends model suppression without restoring focus; restoration happens at
    // deferredUntil, on the next physical key, or never after a user click.
    bool defer(uint64_t until, std::function<bool()> whenSettled={}) {
        if (!active() || !mayRestore() || deliveryUncertain || *failure || abortRequested || buffer.overflow || buffer.delivered!=buffer.count) return false;
        for (unsigned vk=1;vk<256;++vk) if (neutralized[vk]) return false;
        finishing=true;
        try { for (unsigned vk=1;vk<256;++vk) if (modelHeld[vk]) { send(key(vk,true),false); modelHeld[vk]=false; } }
        catch (...) { finishing=false; if (!*failure) failure="restore_or_delivery_failed"; throw; }
        settled=std::move(whenSettled);
        restoreOutcome="deferred";
        deferredUntil=until; restoreRequested=false; restored=false; deferred=true;
        reserved.store(false); finishing=false;
        return true;
    }
    bool deferredDue(uint64_t now) const { return deferred && (restoreRequested || now>=deferredUntil || (settled && settled())); }
    void userClick() noexcept {
        if (!active() && !deferred && !finishing) return;
        userSelected=true;
        if (deferred && !restoreRequested) { deferred=false; restoreOutcome="user_selection"; }
    }
    void finishDeferred() {
        if (!deferred) return;
        deferred=false;
        finishing=true;
        try {
            restoreFocus();
            while (buffer.delivered<buffer.count) {
                if (restored && !userSelected && hasDestinationFocus()) { send(buffer.events[buffer.delivered],true); ++replayed; } else ++dropped;
                SecureZeroMemory(&buffer.events[buffer.delivered],sizeof(KeyboardBuffer::Event));
                ++buffer.delivered;
            }
        } catch (...) {
            finishing=false; restoreRequested=false;
            dropped+=buffer.count-buffer.delivered;
            SecureZeroMemory(buffer.events.data(),sizeof(KeyboardBuffer::Event)*buffer.count);
            buffer.delivered=buffer.count;
            throw;
        }
        finishing=false; restoreRequested=false;
    }
    void end() {
        if (!active()) {
            require(!deliveryUncertain && !*failure,"keyboard_delivery","Previous keyboard reservation failed");
            return;
        }
        require(!deliveryUncertain,"keyboard_delivery","Uncertain keyboard delivery requires explicit recovery; replay is disabled");
        startCleanup();
        finishing=true;
        try {
            // Covers a watchdog/disconnect handoff after broker releases its
            // owned keys. Releasing an already-up model key is harmless.
            for (unsigned vk=1;vk<256;++vk) if (modelHeld[vk]) { send(key(vk,true),false); modelHeld[vk]=false; }
            restoreFocus();
            if (!restored) {
                neutralized.fill(false);
                dropped=buffer.count-buffer.delivered;
                SecureZeroMemory(buffer.events.data(),sizeof(KeyboardBuffer::Event)*buffer.count);
                buffer.delivered=buffer.count;
            }
            for (unsigned vk=1;vk<256;++vk) if (neutralized[vk]) { send(key(vk,false),true); neutralized[vk]=false; }
            while (buffer.delivered<buffer.count) {
                send(buffer.events[buffer.delivered],true);
                SecureZeroMemory(&buffer.events[buffer.delivered],sizeof(KeyboardBuffer::Event));
                ++buffer.delivered; ++replayed;
            }
            // No dispatching Win32 call between observing an empty buffer and
            // clearing the gate: such a call can reenter the physical hook and
            // append an event after the drain has already finished.
            reserved.store(false); finishing=false;
        } catch (...) { finishing=false; if (!*failure) failure="restore_or_delivery_failed"; throw; }
        if (*failure) throw Failure("keyboard_reservation_aborted","Keyboard reservation aborted",status());
    }
};
} // namespace mp
