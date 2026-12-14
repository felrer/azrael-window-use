#pragma once
#include "overlay.hpp"
namespace mp {
// Retained because later hook-interruption simplifications can accidentally
// reinstate keyboard epoch cancellation inside an explicit reservation.
inline int keyboardReservationSelftest() {
    // Later hook consolidation must preserve the physical/injected distinction
    // and must not refresh the independent, union-of-gates hard deadline.
    InputSafety::Shared safety{};
    KBDLLHOOKSTRUCT esc{}; esc.vkCode=VK_ESCAPE;
    require(!InputSafety::escape(safety,esc,1000),"selftest","Idle Esc must reach the application");
    InputSafety::gate(safety,1,true,1000);
    InputSafety::gate(safety,2,true,2000);
    InputSafety::gate(safety,1,false,3000);
    InputSafety::gate(safety,2,true,4000);
    require(InputSafety::read64(safety.started)==1000,"selftest","Overlapping gates must not extend hard deadline");
    esc.flags=LLKHF_INJECTED;
    require(!InputSafety::escape(safety,esc,4000) && !InputSafety::read(safety.abort),"selftest","Model Esc must not cancel");
    esc.flags=0;
    require(InputSafety::escape(safety,esc,4000) && InputSafety::read(safety.abort)==1,"selftest","Physical Esc must cancel and be consumed");
    safety.tag=123;
    KBDLLHOOKSTRUCT release{}; release.vkCode=VK_ESCAPE; release.flags=LLKHF_INJECTED|LLKHF_UP; release.dwExtraInfo=123;
    require(!InputSafety::protectKeyboardRelease(safety,release,true),"selftest","Consumed emergency Esc must not retain a model Esc down");
    release.vkCode=VK_LCONTROL;
    require(InputSafety::protectKeyboardRelease(safety,release,true),"selftest","Recovery must preserve physically held modifiers");
    require(!InputSafety::protectKeyboardRelease(safety,release,false),"selftest","Unheld model modifiers must be released");
    release.dwExtraInfo=456;
    require(!InputSafety::protectKeyboardRelease(safety,release,true),"selftest","Recovery must not filter another injector");
    InputSafety::gate(safety,2,false,4100);
    require(InputSafety::escape(safety,esc,4200),"selftest","Held Esc repeats must remain consumed after cleanup");
    esc.flags=LLKHF_UP;
    require(InputSafety::escape(safety,esc,4300) && !InputSafety::read(safety.escapeHeld),"selftest","Matching Esc release must be consumed");
    esc.flags=0;
    require(!InputSafety::escape(safety,esc,4400),"selftest","Next idle Esc must pass through");
    InputSafety::Shared expiry{};
    InputSafety::gate(expiry,1,true,1000);
    InterlockedExchange64(&expiry.heartbeat,10749);
    InputSafety::check(expiry,10749);
    require(!InputSafety::read(expiry.abort),"selftest","Hard-limit cancellation must not fire early");
    InterlockedExchange64(&expiry.heartbeat,10750);
    InputSafety::check(expiry,10750);
    require(InputSafety::read(expiry.abort)==2,"selftest","Hard-limit cleanup must start before ten seconds even with healthy heartbeat");
    Signals signals;
    signals.tag=123;
    KeyboardReservation reservation(signals.keyboardReserved,signals.tag);
    KBDLLHOOKSTRUCT event{}; event.vkCode='A'; event.scanCode=30;
    require(!reservation.intercept(event),"selftest","Inactive reservation must not suppress input");
    signals.keyboardReserved.store(true);
    signals.modelKeyboardActive.store(true);
    const auto epoch=signals.epoch.load();
    require(!signals.observeForeignKeyboard(WM_KEYDOWN,event) && signals.physical['A'].load(),
        "selftest","Reserved physical key must be tracked without interruption");
    require(signals.epoch.load()==epoch,"selftest","Reserved keyboard must not advance mouse interruption epoch");
    require(reservation.intercept(event),"selftest","Reserved physical key must be suppressed");
    event.flags=LLKHF_UP;
    require(reservation.intercept(event),"selftest","Physical release must be buffered");
    require(reservation.buffer.count==2 && reservation.buffer.events[0].flags==0 &&
        reservation.buffer.events[1].flags==LLKHF_UP,"selftest","Buffered key edges must preserve order and held-state transition");
    event.flags=LLKHF_INJECTED;
    require(!reservation.intercept(event) && signals.observeForeignKeyboard(WM_KEYUP,event),
        "selftest","Foreign injection must pass through and retain interruption");
    require(reservation.buffer.count==2,"selftest","Foreign injection must never enter physical replay buffer");
    event.flags=0;
    for (size_t n=2;n<KeyboardBuffer::highWater;++n) reservation.intercept(event);
    require(reservation.takeAbortNotification() && !reservation.takeAbortNotification(),
        "selftest","High-water must request exactly one immediate abort notification");
    require(reservation.status().at("failure")=="buffer_high_water","selftest","Abort failure must remain visible");
    for (size_t n=KeyboardBuffer::highWater;n<KeyboardBuffer::capacity;++n) reservation.intercept(event);
    require(reservation.intercept(event) && reservation.buffer.count==KeyboardBuffer::capacity && reservation.buffer.overflow,
        "selftest","Overflow must stay suppressed and never overrun fixed storage");
    require(reservation.status().at("failure")=="buffer_overflow" && reservation.status().at("pending")==true,
        "selftest","Overflow cannot report successful delivery");
    reservation.buffer.reset();
    require(reservation.buffer.count==0 && reservation.buffer.delivered==0 && !reservation.buffer.overflow,
        "selftest","New buffer resets progress and overflow");
    return 0;
}

// Exercise the actual guard process against an owned stalled injector. Retained
// because future startup/handle-list changes can leave pure state tests passing.
inline int inputSafetyLiveSelftest() {
    {
        InputSafety guard; guard.start(0x314159);
        guard.setGate(1,true); guard.setGate(2,true);
        guard.setGate(1,false); guard.setGate(2,false);
        Sleep(1700);
        require(guard.healthy(),"selftest","Idle guard must not terminate a normally released helper");
        guard.setGate(1,true); guard.setGate(1,false);
    }
    wchar_t executable[32768]{};
    require(GetModuleFileNameW(nullptr,executable,32768)!=0,"selftest","Cannot locate fixture executable");
    for (const bool heartbeat:{false,true}) {
        std::wstring command=L"\""+std::wstring(executable)+L"\" --input-safety-selftest-victim "+(heartbeat?L"heartbeat":L"stalled");
        STARTUPINFOW startup{}; startup.cb=sizeof(startup); PROCESS_INFORMATION process{};
        require(CreateProcessW(executable,command.data(),nullptr,nullptr,FALSE,CREATE_NO_WINDOW,nullptr,nullptr,&startup,&process)!=FALSE,
            "selftest","Cannot start owned input safety fixture");
        Handle victim(process.hProcess), thread(process.hThread);
        const auto began=GetTickCount64();
        const DWORD waited=WaitForSingleObject(victim.value,12500);
        DWORD exit=STILL_ACTIVE; GetExitCodeProcess(victim.value,&exit);
        if (waited!=WAIT_OBJECT_0) { TerminateProcess(victim.value,75); WaitForSingleObject(victim.value,1000); }
        const auto elapsed=GetTickCount64()-began;
        require(waited==WAIT_OBJECT_0 && exit==74 && elapsed<(heartbeat?11500:3500) && (!heartbeat || elapsed>=9750),
            "selftest","Independent guard must recover a stalled fixture and enforce ten seconds despite heartbeat");
    }
    return 0;
}

// Retained to catch future focus-reconstruction edits that pass queue-only
// checks. This uses real SendInput and real EDIT controls, but feeds the buffer
// directly; it does not claim to test physical low-level-hook arrival.
inline int keyboardReservationLiveSelftest(bool focusOnly=false) {
    checkDesktop();
    for (unsigned vk=1;vk<256;++vk)
        require(!(GetAsyncKeyState(vk)&0x8000),"selftest","Release all physical keys/buttons before live keyboard fixture");
    struct Fixture {
        HWND saved=GetForegroundWindow(), savedFocus=nullptr, first=nullptr, second=nullptr;
        DWORD savedPid=0, savedThread=0;
        Handle savedProcess;
        uint64_t savedBorn=0;
        bool shiftOwned=false;
        bool classRegistered=false;
        ULONG_PTR tag=0x314159;
        Fixture() {
            savedThread=GetWindowThreadProcessId(saved,&savedPid);
            savedProcess=Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,savedPid));
            require(saved && savedProcess.value,"selftest","Cannot pin pre-test foreground");
            savedBorn=creation(savedProcess.value);
            GUITHREADINFO info{sizeof(info)};
            require(GetGUIThreadInfo(savedThread,&info)!=FALSE,"selftest","Cannot capture pre-test focus");
            savedFocus=info.hwndFocus;
            WNDCLASSW wc{}; wc.hInstance=GetModuleHandleW(nullptr);
            wc.lpfnWndProc=DefWindowProcW; wc.lpszClassName=L"AzraelKeyboardReservationFixture";
            require(RegisterClassW(&wc)!=0,"selftest","Cannot register keyboard fixture top-level class");
            classRegistered=true;
        }
        void shift(bool down) {
            INPUT input{}; input.type=INPUT_KEYBOARD; input.ki.wVk=VK_LSHIFT;
            input.ki.dwFlags=down?0:KEYEVENTF_KEYUP; input.ki.dwExtraInfo=tag;
            require(SendInput(1,&input,sizeof(input))==1,"selftest","Cannot inject fixture Shift edge");
            shiftOwned=down;
        }
        bool restore() noexcept {
            try {
                const HWND current=GetForegroundWindow();
                if (current && current!=saved && GetWindowThreadProcessId(current,nullptr)!=GetCurrentThreadId()) return false;
                DWORD pid=0; const DWORD thread=GetWindowThreadProcessId(saved,&pid);
                if (IsWindow(saved) && pid==savedPid && thread==savedThread &&
                    WaitForSingleObject(savedProcess.value,0)==WAIT_TIMEOUT && creation(savedProcess.value)==savedBorn) {
                    const DWORD self=GetCurrentThreadId();
                    const bool attached=self==thread || AttachThreadInput(self,thread,TRUE)!=FALSE;
                    const bool foreground=GetForegroundWindow()==saved || SetForegroundWindow(saved)!=FALSE;
                    if (attached && foreground && IsWindow(savedFocus) && GetAncestor(savedFocus,GA_ROOT)==saved) SetFocus(savedFocus);
                    if (attached && self!=thread) AttachThreadInput(self,thread,FALSE);
                    GUITHREADINFO info{sizeof(info)};
                    return GetForegroundWindow()==saved && GetGUIThreadInfo(thread,&info) && info.hwndFocus==savedFocus;
                }
            } catch (...) {}
            return false;
        }
        ~Fixture() {
            // Release fixture-owned state before returning the user foreground.
            if (shiftOwned) {
                HWND own=IsWindow(first)?first:second;
                if (IsWindow(own)) SetForegroundWindow(own);
                INPUT input{}; input.type=INPUT_KEYBOARD; input.ki.wVk=VK_LSHIFT;
                input.ki.dwFlags=KEYEVENTF_KEYUP; input.ki.dwExtraInfo=tag;
                SendInput(1,&input,sizeof(input));
            }
            // Try the exact original focus while the fixture can still own
            // foreground; destroying the foreground first loses that ability.
            restore();
            if (first && IsWindow(first)) DestroyWindow(first);
            if (second && IsWindow(second)) DestroyWindow(second);
            if (classRegistered) UnregisterClassW(L"AzraelKeyboardReservationFixture",GetModuleHandleW(nullptr));
        }
    } fixture;
    auto pump=[] {
        const auto until=GetTickCount64()+100;
        do {
            MSG message{};
            while (PeekMessageW(&message,nullptr,0,0,PM_REMOVE)) { TranslateMessage(&message); DispatchMessageW(&message); }
            MsgWaitForMultipleObjects(0,nullptr,FALSE,5,QS_ALLINPUT);
        } while (GetTickCount64()<until);
    };
    auto window=[](int x) {
        // STATIC is a control class with its own enable/activation semantics;
        // use an ordinary DefWindowProc top-level for the product availability
        // predicate, and retain standard EDIT controls beneath it.
        return CreateWindowExW(0,L"AzraelKeyboardReservationFixture",L"Azrael keyboard reservation fixture",WS_OVERLAPPEDWINDOW|WS_VISIBLE,
            x,80,340,180,nullptr,nullptr,GetModuleHandleW(nullptr),nullptr);
    };
    fixture.first=window(80); fixture.second=window(450);
    require(fixture.first && fixture.second,"selftest","Cannot create fixture windows");
    HWND firstEdit=CreateWindowExW(0,L"EDIT",L"xz",WS_CHILD|WS_VISIBLE|WS_TABSTOP|ES_AUTOHSCROLL,
        20,30,260,30,fixture.first,nullptr,GetModuleHandleW(nullptr),nullptr);
    HWND secondEdit=CreateWindowExW(0,L"EDIT",L"",WS_CHILD|WS_VISIBLE|WS_TABSTOP|ES_AUTOHSCROLL,
        20,30,260,30,fixture.second,nullptr,GetModuleHandleW(nullptr),nullptr);
    require(firstEdit && secondEdit,"selftest","Cannot create fixture EDIT controls");
    auto available=[](HWND root,const char* stage) {
        const bool visible=IsWindowVisible(root)!=FALSE, enabled=IsWindowEnabled(root)!=FALSE, iconic=IsIconic(root)!=FALSE;
        if (!visible || !enabled || iconic)
            throw Failure("selftest",std::string(stage)+": fixture visible="+(visible?"true":"false")+
                ", enabled="+(enabled?"true":"false")+", iconic="+(iconic?"true":"false"));
    };
    auto activate=[&](HWND root,HWND edit) {
        const HWND current=GetForegroundWindow();
        require(current==fixture.saved || GetWindowThreadProcessId(current,nullptr)==GetCurrentThreadId(),
            "selftest","Foreground changed before fixture activation");
        // windowsHide launchers can supply STARTF_USESHOWWINDOW/SW_HIDE. The
        // first ShowWindow may honor that startup value instead of SW_SHOW;
        // the second call explicitly shows this owned fixture.
        ShowWindow(root,SW_SHOW);
        ShowWindow(root,SW_SHOW);
        EnableWindow(root,TRUE);
        available(root,"fixture activation");
        // A test launched by a background build process may have no foreground
        // activation entitlement. Attach once to the current foreground queue;
        // this route activates only our fixture, without sending any user-app
        // input. Production foreground policy is deliberately unaffected.
        if (GetForegroundWindow()!=root && !SetForegroundWindow(root)) {
            const DWORD self=GetCurrentThreadId();
            const HWND foreground=GetForegroundWindow();
            const DWORD foregroundThread=GetWindowThreadProcessId(foreground,nullptr);
            require(foregroundThread && (foregroundThread==self || AttachThreadInput(self,foregroundThread,TRUE)),
                "selftest","Cannot attach foreground queue for owned fixture activation");
            BringWindowToTop(root);
            SetForegroundWindow(root);
            SetActiveWindow(root);
            if (foregroundThread!=self) AttachThreadInput(self,foregroundThread,FALSE);
        }
        SetFocus(edit); pump();
        require(GetForegroundWindow()==root,"selftest",
            GetWindowThreadProcessId(GetForegroundWindow(),nullptr)==GetCurrentThreadId()
                ?"Another fixture window took foreground":"Foreground left test windows during setup");
        require(GetFocus()==edit,"selftest","Fixture edit lost focus during setup");
    };
    auto queued=[](KeyboardReservation& reservation,DWORD vk,unsigned repeat=1) {
        KBDLLHOOKSTRUCT event{}; event.vkCode=vk;
        for(unsigned i=0;i<repeat;++i)
            require(reservation.intercept(event),"selftest","Fixture key down or repeat was not buffered");
        event.flags=LLKHF_UP;
        require(reservation.intercept(event),"selftest","Fixture key up was not buffered");
    };
    Signals signals; signals.tag=fixture.tag;
    KeyboardReservation reservation(signals.keyboardReserved,signals.tag);
    activate(fixture.first,firstEdit);
    if (focusOnly) {
        auto start=[&] {
            activate(fixture.first,firstEdit);
            reservation.begin(1000,fixture.second);
            activate(fixture.second,secondEdit);
            reservation.startCleanup();
            require(!reservation.expired(GetTickCount64()+5000),"selftest","Cleanup must not expire as input");
        };
        auto hold=[&] {
            start();
            require(reservation.defer(GetTickCount64()+30000),"selftest","Expected a deferred return");
        };
        start(); reservation.end();
        require(GetForegroundWindow()==fixture.first && GetFocus()==firstEdit && reservation.status().at("restored"),
            "selftest","Immediate return missed original edit");
        // Simulate a control taking focus back just after activation.
        for (bool userTakesOver:{false,true}) {
            start();
            bool displaced=false;
            reservation.waitTick=[&] {
                if (displaced || GetFocus()!=firstEdit) return;
                displaced=true;
                SetFocus(fixture.first);
                if (userTakesOver) {
                    reservation.userClick();
                    SetForegroundWindow(fixture.second); SetFocus(secondEdit);
                }
            };
            reservation.end(); reservation.waitTick={};
            require(displaced && reservation.status().at("restoreAttempts")== (userTakesOver?1:2) &&
                GetFocus()==(userTakesOver?secondEdit:firstEdit),
                "selftest","Retry must recover transient focus loss but yield to a new selection");
        }
        start(); reservation.userClick(); reservation.end();
        require(GetForegroundWindow()==fixture.second && reservation.status().at("restoreOutcome")=="user_selection",
            "selftest","Immediate cleanup overrode a physical selection");
        start(); bool consumed=false;
        require(reservation.defer(GetTickCount64()+30000,[&] { return consumed; }) && !reservation.deferredDue(GetTickCount64()),
            "selftest","Return did not wait for the target");
        consumed=true;
        require(reservation.deferredDue(GetTickCount64()),"selftest","Return did not follow the consumed input");
        reservation.finishDeferred();
        require(GetForegroundWindow()==fixture.first,"selftest","Return after consumed input missed the original window");
        hold(); reservation.userClick(); reservation.finishDeferred();
        require(GetForegroundWindow()==fixture.second && !reservation.status().at("deferredRestore").get<bool>(),
            "selftest","Release overrode a physical selection");
        hold();
        HWND popup=window(820);
        require(popup!=nullptr,"selftest","Cannot create popup");
        SetWindowLongPtrW(popup,GWLP_HWNDPARENT,reinterpret_cast<LONG_PTR>(fixture.second));
        activate(popup,popup);
        reservation.finishDeferred();
        require(GetForegroundWindow()==fixture.first && GetFocus()==firstEdit,
            "selftest","Owned popup prevented release");
        hold(); activate(popup,popup); reservation.userClick(); reservation.finishDeferred();
        require(GetForegroundWindow()==popup,"selftest","User-selected popup lost focus");
        SetWindowLongPtrW(popup,GWLP_HWNDPARENT,0);
        hold(); activate(popup,popup); queued(reservation,'C'); reservation.finishDeferred();
        require(GetForegroundWindow()==popup && reservation.status().at("droppedEvents")==2 &&
            reservation.status().at("restoreOutcome")=="foreground_changed",
            "selftest","Unrelated foreground must not lose focus or receive buffered keys");
        DestroyWindow(popup);
        hold(); reservation.begin(1000,fixture.second); reservation.end();
        require(GetForegroundWindow()==fixture.first && GetFocus()==firstEdit,
            "selftest","Continuation lost original edit");
        hold(); queued(reservation,'C'); reservation.userClick(); reservation.finishDeferred();
        require(GetForegroundWindow()==fixture.second && reservation.status().at("droppedEvents")==2 &&
            GetWindowTextLengthW(secondEdit)==0,"selftest","A click during queued return must not redirect keys");
        hold(); DestroyWindow(firstEdit); reservation.finishDeferred();
        require(reservation.status().at("restoreOutcome")=="origin_invalid" && GetForegroundWindow()==fixture.second,
            "selftest","Missing original control must not trigger blind activation");
        require(fixture.restore(),"selftest","Pre-test focus restoration failed");
        return 0;
    }
    SendMessageW(firstEdit,EM_SETSEL,1,1);
    available(fixture.first,"plain begin");
    reservation.begin(1000,fixture.second);
    activate(fixture.second,secondEdit);
    queued(reservation,'A',3); available(fixture.first,"plain end"); reservation.end(); pump();
    wchar_t text[16]{}; GetWindowTextW(firstEdit,text,16);
    require(GetForegroundWindow()==fixture.first && GetFocus()==firstEdit,
        "selftest","Replay did not restore original EDIT");
    require(std::wstring(text)==L"xaaaz",
        "selftest","Replay must restore original EDIT and insert all repeats at original caret (Latin input required)");
    require(GetWindowTextLengthW(secondEdit)==0,"selftest","Model fixture must receive no buffered key");
    require(reservation.status().at("replayedEvents")==4 && !reservation.status().at("pending").get<bool>(),
        "selftest","Successful replay must account for every buffered edge");
    require(reservation.buffer.events[0].vk==0 && reservation.buffer.events[1].flags==0,
        "selftest","Consumed key contents must be zeroized without losing statistics");
    SetWindowTextW(firstEdit,L"xy"); SendMessageW(firstEdit,EM_SETSEL,1,1);
    fixture.shift(true); pump();
    require((GetAsyncKeyState(VK_LSHIFT)&0x8000)!=0,"selftest","Fixture Shift did not become held");
    available(fixture.first,"held Shift begin"); reservation.begin(1000,fixture.second); pump();
    require((GetAsyncKeyState(VK_LSHIFT)&0x8000)==0,"selftest","Reservation must neutralize initially held Shift");
    activate(fixture.second,secondEdit);
    queued(reservation,'B'); available(fixture.first,"held Shift end"); reservation.end(); pump();
    GetWindowTextW(firstEdit,text,16);
    require(std::wstring(text)==L"xBy" && (GetAsyncKeyState(VK_LSHIFT)&0x8000)!=0,
        "selftest","Replay must restore initial held Shift before buffered typing");
    fixture.shift(false); pump();
    require((GetAsyncKeyState(VK_LSHIFT)&0x8000)==0,"selftest","Fixture Shift cleanup failed");
    // An ordinary key held at begin must not act a second time afterwards.
    activate(fixture.first,firstEdit); SetWindowTextW(firstEdit,L"xy"); SendMessageW(firstEdit,EM_SETSEL,1,1);
    INPUT held{}; held.type=INPUT_KEYBOARD; held.ki.wVk='D'; held.ki.dwExtraInfo=fixture.tag;
    require(SendInput(1,&held,sizeof(held))==1,"selftest","Cannot hold fixture key"); pump();
    available(fixture.first,"held key begin"); reservation.begin(1000,fixture.second);
    activate(fixture.second,secondEdit); available(fixture.first,"held key end"); reservation.end(); pump();
    held.ki.dwFlags=KEYEVENTF_KEYUP; SendInput(1,&held,sizeof(held)); pump();
    GetWindowTextW(firstEdit,text,16);
    require(std::wstring(text)==L"xdy","selftest","A held ordinary key must not be pressed again after the reservation");
    available(fixture.first,"destroyed-origin begin"); reservation.begin(1000,fixture.second);
    activate(fixture.second,secondEdit); queued(reservation,'C');
    // This fixture has no WinEvent hook; deliver the same destruction notice.
    DestroyWindow(fixture.first); reservation.destroyed(fixture.first); fixture.first=nullptr;
    bool rejected=false;
    try { reservation.end(); } catch (const Failure&) { rejected=true; }
    pump();
    const auto finalState=reservation.status();
    require(rejected && GetWindowTextLengthW(secondEdit)==0 && finalState.at("pending")==false &&
        finalState.at("restored")==false && finalState.at("restoreOutcome")=="origin_invalid" &&
        finalState.at("failure")=="original_window_destroyed" && finalState.at("droppedEvents")==2 &&
        finalState.at("replayedEvents")==0 && reservation.buffer.events[0].vk==0,
        "selftest","Destroyed original must reject restoration without sending buffered keys elsewhere");
    require(fixture.restore(),"selftest","Pre-test foreground/focus restoration failed");
    return 0;
}
} // namespace mp
