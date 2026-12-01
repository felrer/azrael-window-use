#pragma once
#include "platform.hpp"

namespace mp {
// Shapes of the user cursor replacement, following what Windows shows.
enum class CursorShape { arrow, ibeam, hand, resizeWE, resizeNS, resizeNWSE, resizeNESW, move, cross, no, wait, busy };
inline constexpr size_t cursorShapeCount=12;
inline bool cursorShapeSpins(CursorShape shape) { return shape==CursorShape::wait || shape==CursorShape::busy; }
inline LPCWSTR cursorShapeResource(CursorShape shape) {
    switch (shape) {
    case CursorShape::ibeam: return IDC_IBEAM; case CursorShape::hand: return IDC_HAND;
    case CursorShape::resizeWE: return IDC_SIZEWE; case CursorShape::resizeNS: return IDC_SIZENS;
    case CursorShape::resizeNWSE: return IDC_SIZENWSE; case CursorShape::resizeNESW: return IDC_SIZENESW;
    case CursorShape::move: return IDC_SIZEALL; case CursorShape::cross: return IDC_CROSS;
    case CursorShape::no: return IDC_NO; case CursorShape::wait: return IDC_WAIT;
    case CursorShape::busy: return IDC_APPSTARTING; default: return IDC_ARROW;
    }
}
// Standard cursors are shared handles. An application's own cursor is an arrow.
inline CursorShape cursorShapeOf(HCURSOR cursor) {
    if (cursor) for (size_t i=0;i<cursorShapeCount;++i) {
        const auto shape=static_cast<CursorShape>(i);
        if (LoadCursorW(nullptr,cursorShapeResource(shape))==cursor) return shape;
    }
    return CursorShape::arrow;
}
// The system cursor's current shape; fallback when Windows reports none.
inline CursorShape systemCursorShape(CursorShape fallback) {
    CURSORINFO info{}; info.cbSize=sizeof(info);
    return GetCursorInfo(&info) && info.hCursor ? cursorShapeOf(info.hCursor) : fallback;
}
inline CursorShape hitTestShape(LRESULT hit) {
    switch (hit) {
    case HTLEFT: case HTRIGHT: return CursorShape::resizeWE;
    case HTTOP: case HTBOTTOM: return CursorShape::resizeNS;
    case HTTOPLEFT: case HTBOTTOMRIGHT: return CursorShape::resizeNWSE;
    case HTTOPRIGHT: case HTBOTTOMLEFT: return CursorShape::resizeNESW;
    default: return CursorShape::arrow;
    }
}
// Window edges can be asked for a point away from the system cursor; shapes
// inside a window cannot, so those are an arrow.
inline CursorShape windowEdgeShape(POINT point) {
    const HWND root=GetAncestor(WindowFromPoint(point),GA_ROOT);
    if (!root || IsHungAppWindow(root)) return CursorShape::arrow;
    DWORD_PTR hit=0;
    if (!SendMessageTimeoutW(root,WM_NCHITTEST,0,MAKELPARAM(static_cast<WORD>(point.x),static_cast<WORD>(point.y)),SMTO_ABORTIFHUNG,15,&hit)) return CursorShape::arrow;
    return hitTestShape(static_cast<LRESULT>(hit));
}
} // namespace mp
