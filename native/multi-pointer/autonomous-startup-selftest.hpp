#pragma once
#include "mouse-routing.hpp"
namespace mp {
// Future startup checks must not accidentally require an observed human event.
inline int autonomousStartupSelftest() {
    HWND controller=CreateWindowExW(0,L"STATIC",L"",0,0,0,0,0,HWND_MESSAGE,nullptr,GetModuleHandleW(nullptr),nullptr);
    require(controller!=nullptr,"selftest","Cannot create Raw Input controller");
    MouseRouting routing;
    try {
        routing.enable(controller);
        const auto status=routing.status();
        require(status.at("requested")==true && status.at("enabled")==true && status.at("phase")=="ready" &&
            status.at("capability_pending")==false,"selftest","Initialization must be ready synchronously without physical input");
        require(!routing.capture.load() && routing.rawPackets.load()==0 && routing.suppressed.load()==0,
            "selftest","Startup must neither wait for Raw Input nor suppress an idle user");
        routing.tick(GetTickCount64()+86400000ULL);
        routing.beginModel();
        require(routing.modelActive.load() && routing.capture.load(),"selftest","Model must begin before any physical Raw Input");
        routing.endModel(); routing.disable();
        routing.tick(GetTickCount64()+86400000ULL);
        require(routing.phase.load()==MouseRouting::Phase::off && !routing.requested.load() && !routing.capture.load(),
            "selftest","Disable must release routing after autonomous startup");
        // A late packet that ends a slow movement is not hook loss; sustained
        // motion without hook motion is.
        routing.enable(controller); routing.beginModel();
        { const DWORD base=routing.lastSuppressedMotionTime.load(); const auto at=GetTickCount64();
          routing.observeRawMotion(base+30,at); routing.tick(at+60);
          require(routing.phase.load()==MouseRouting::Phase::ready,"selftest","One late RAW packet must not fail routing");
          for (unsigned i=0;i<MouseRouting::hookLostPackets;++i) routing.observeRawMotion(base+60+i*40,at+30+i*40);
          require(routing.phase.load()==MouseRouting::Phase::failed && routing.fault.load()==MouseRouting::Fault::hookLost,"selftest","Sustained RAW motion without hook motion must fail routing"); }
        // A failure at a model position keeps the user's position for restoration
        // instead of adopting the model cursor, for a bounded time only.
        routing.enable(controller); routing.beginModel();
        const POINT kept{routing.userPosition.x+137,routing.userPosition.y+91};
        routing.userPosition=kept;
        routing.fail(MouseRouting::Fault::hookLost);
        require(routing.restorePending.load() && !routing.capture.load(),"selftest","Failure during capture must request cursor restoration");
        routing.tick(routing.failedAt.load()+1);
        require(routing.userPosition.x==kept.x && routing.userPosition.y==kept.y,"selftest","Kept user position must survive the routing timer");
        routing.tick(routing.failedAt.load()+MouseRouting::restoreLimitMs+1);
        require(!routing.restorePending.load(),"selftest","Cursor restoration must expire");
        routing.enable(controller); routing.fail(MouseRouting::Fault::unsupportedDevice);
        require(!routing.restorePending.load(),"selftest","Failure outside capture must not move the user cursor");
        routing.disable(); routing.dormant.store(true);
        require(routing.status().at("requested")==true && routing.status().at("enabled")==false && routing.status().at("dormant")==true,
            "selftest","Dormant collaboration remains requested without interception");
        routing.enable(nullptr);
        require(routing.phase.load()==MouseRouting::Phase::failed && !routing.enabled.load() && !routing.capture.load(),
            "selftest","Actual Raw Input registration failure must remain a failure, never a preparation wait");
        routing.disable(); DestroyWindow(controller); return 0;
    } catch (...) { routing.disable(); DestroyWindow(controller); throw; }
}
}
