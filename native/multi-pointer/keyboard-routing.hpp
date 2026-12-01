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
    HWND deferredTarget=nullptr;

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
        try { validateOrigin(); } catch (...) { return; }
        if (hasDestinationFocus()) { restored=true; return; }
        // Forced activation attaches to and always detaches from the current
        // foreground and original input queues while restoring exact focus.
        forceForegroundWindow(origin.hwnd,focus);
        for (int attempt=0; attempt<100 && !hasDestinationFocus(); ++attempt) { if (waitTick) waitTick(); Sleep(2); }
        restored=hasDestinationFocus();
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
    KeyboardReservation(std::atomic<bool>& active,ULONG_PTR& ownTag):reserved(active),tag(ownTag) {}
    bool active() const noexcept { return reserved.load(); }
    bool intercept(const KBDLLHOOKSTRUCT& event) noexcept {
        if (event.flags&LLKHF_INJECTED) return false;
        if (deferred) { buffer.append({event.vkCode,event.scanCode,event.flags}); restoreRequested=true; return true; }
        if (!active()) return false;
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
        if (!active()) return;
        if (window==origin.hwnd) rootDestroyed=true;
        if (window==focus) focusDestroyed=true;
        if (rootDestroyed || focusDestroyed) requestAbort("original_window_destroyed");
    }
    bool requestAbort(const char* reason) noexcept {
        if (!active() || abortRequested) return false;
        abortRequested=true; failure=reason; return true;
    }
    bool expired(uint64_t now) const noexcept { return active() && now>=deadline; }
    bool takeAbortNotification() noexcept {
        if (!abortRequested || abortNotified) return false;
        abortNotified=true; return true;
    }
    json status() const {
        return {{"active",active()},{"bufferedEvents",buffer.count},{"replayedEvents",replayed},{"droppedEvents",dropped},
            {"restored",restored},{"pending",active() || deliveryUncertain || buffer.overflow || buffer.delivered<buffer.count},
            {"failure",*failure?json(failure):json(nullptr)},{"abortRequested",abortRequested},{"deferredRestore",deferred}};
    }
    void begin(unsigned maxMs) {
        // A following operation inside the deferral keeps the original user
        // window as the restore destination; nothing is restored in between.
        bool resume=false;
        if (deferred) {
            if (restoreRequested) finishDeferred();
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
    bool defer(uint64_t until) {
        if (!active() || deliveryUncertain || *failure || abortRequested || buffer.overflow || buffer.delivered!=buffer.count) return false;
        for (unsigned vk=1;vk<256;++vk) if (neutralized[vk]) return false;
        finishing=true;
        try { for (unsigned vk=1;vk<256;++vk) if (modelHeld[vk]) { send(key(vk,true),false); modelHeld[vk]=false; } }
        catch (...) { finishing=false; if (!*failure) failure="restore_or_delivery_failed"; throw; }
        deferredTarget=GetAncestor(GetForegroundWindow(),GA_ROOT);
        deferredUntil=until; restoreRequested=false; restored=false; deferred=true;
        reserved.store(false); finishing=false;
        return true;
    }
    bool deferredDue(uint64_t now) const noexcept { return deferred && (restoreRequested || now>=deferredUntil); }
    void cancelDeferredByUser() noexcept { if (deferred && !restoreRequested) deferred=false; }
    void finishDeferred() {
        if (!deferred) return;
        deferred=false;
        // Restore only if the user has not moved focus themselves meanwhile.
        const bool restore=GetAncestor(GetForegroundWindow(),GA_ROOT)==deferredTarget;
        if (restore) restoreFocus();
        // Buffered keys go to the restored window, or to the window the user chose.
        const bool deliver=!restore || restored;
        finishing=true;
        try {
            while (buffer.delivered<buffer.count) {
                if (deliver) { send(buffer.events[buffer.delivered],false); ++replayed; } else ++dropped;
                SecureZeroMemory(&buffer.events[buffer.delivered],sizeof(KeyboardBuffer::Event));
                ++buffer.delivered;
            }
        } catch (...) { finishing=false; buffer.delivered=buffer.count; throw; }
        finishing=false; restoreRequested=false;
    }
    void end() {
        if (!active()) {
            require(!deliveryUncertain && !*failure,"keyboard_delivery","Previous keyboard reservation failed");
            return;
        }
        require(!deliveryUncertain,"keyboard_delivery","Uncertain keyboard delivery requires explicit recovery; replay is disabled");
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
