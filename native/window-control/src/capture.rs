use crate::protocol::{Error, Result, Window};
use base64::Engine as _;
use std::{
    sync::mpsc,
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows::{
    core::*,
    Foundation::{EventRegistrationToken, TypedEventHandler},
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Graphics::{Direct3D::*, Direct3D11::*, Dxgi::*},
        System::{
            Performance::*,
            WinRT::{Direct3D11::*, Graphics::Capture::*, RoInitialize, RO_INIT_MULTITHREADED},
        },
        UI::WindowsAndMessaging::*,
    },
};

pub struct Frame {
    pub timestamp: i64,
    pub width: i32,
    pub height: i32,
    pub data: String,
    pub protection: &'static str,
}
// The backend dispatches serially. Keep all GPU work on one MTA thread so
// the idle deadlines also run when the backend is blocked on stdin.
const SESSION_IDLE: Duration = Duration::from_secs(2);
const DEVICE_IDLE: Duration = Duration::from_secs(30);
const FRAME_TIMEOUT: Duration = Duration::from_secs(3);
const WARM_WAIT: Duration = Duration::from_millis(25);

struct Request {
    target: Window,
    previous: i64,
    reply: mpsc::SyncSender<Result<Frame>>,
}

struct Worker {
    requests: mpsc::SyncSender<Request>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
pub struct Engine(Option<Worker>);

impl Engine {
    pub fn capture(&mut self, target: &Window, previous: i64) -> Result<Frame> {
        let unavailable = || Error::new("capture-device", "Capture worker unavailable");
        if self.0.is_none() {
            let (requests, rx) = mpsc::sync_channel(0);
            let thread = thread::Builder::new()
                .name("window-capture".into())
                .spawn(move || run(rx))
                .map_err(|_| unavailable())?;
            self.0 = Some(Worker { requests, thread });
        }
        let (reply, result) = mpsc::sync_channel(1);
        self.0
            .as_ref()
            .unwrap()
            .requests
            .send(Request {
                target: target.clone(),
                previous,
                reply,
            })
            .map_err(|_| unavailable())?;
        result.recv().map_err(|_| unavailable())?
    }

    pub fn release(&mut self) {
        if let Some(worker) = self.0.take() {
            drop(worker.requests);
            let _ = worker.thread.join();
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.release();
    }
}

fn run(rx: mpsc::Receiver<Request>) {
    unsafe {
        if RoInitialize(RO_INIT_MULTITHREADED).is_err() {
            return;
        }
    }
    let _apartment = super::Apartment;
    let mut device = None;
    let mut stream = None;
    loop {
        let request = if stream.is_some() {
            rx.recv_timeout(SESSION_IDLE)
        } else if device.is_some() {
            rx.recv_timeout(DEVICE_IDLE - SESSION_IDLE)
        } else {
            rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
        };
        match request {
            Ok(request) => {
                let result = capture(&request.target, request.previous, &mut device, &mut stream);
                if result.is_err() {
                    stream = None;
                    device = None;
                }
                let _ = request.reply.send(result);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if stream.take().is_none() {
                    device = None;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

struct Device {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    projected: IDirect3DDevice,
}
impl Device {
    unsafe fn new() -> Result<Self> {
        let mut device = None;
        let mut context = None;
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            None,
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )?;
        let device = device.ok_or_else(|| {
            Error::new("capture-device", "D3D device creation returned no device")
        })?;
        let context = context.ok_or_else(|| {
            Error::new("capture-device", "D3D device creation returned no context")
        })?;
        let dxgi: IDXGIDevice = device.cast()?;
        let projected: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)?.cast()?;

        Ok(Self {
            device,
            context,
            projected,
        })
    }
}

struct Capture {
    session: GraphicsCaptureSession,
    pool: Direct3D11CaptureFramePool,
    token: Option<EventRegistrationToken>,
    arrived: mpsc::Receiver<()>,
}

impl Drop for Capture {
    fn drop(&mut self) {
        if let Some(token) = self.token.take() {
            let _ = self.pool.RemoveFrameArrived(token);
        }
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

impl Capture {
    fn start(device: &Device, item: &GraphicsCaptureItem, size: SizeInt32) -> Result<Self> {
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &device.projected,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )?;
        let session = pool.CreateCaptureSession(item)?;
        let (notify, arrived) = mpsc::sync_channel(1);
        let mut capture = Self {
            session,
            pool,
            token: None,
            arrived,
        };
        capture.session.SetIsCursorCaptureEnabled(false)?;
        // Coalesce notifications only. Never copy or encode pixels between requests.
        capture.token = Some(
            capture
                .pool
                .FrameArrived(&TypedEventHandler::new(move |_, _| {
                    let _ = notify.try_send(());
                    Ok(())
                }))?,
        );
        capture.session.StartCapture()?;
        Ok(capture)
    }

    fn next(
        &self,
        after: i64,
        deadline: Instant,
        warm: bool,
    ) -> Result<Option<Direct3D11CaptureFrame>> {
        // Waiting for a frame that a quiet window will never produce adds a
        // refresh interval per request. Only wait on a recently active stream.
        let mut active = !warm;
        while Instant::now() < deadline {
            if let Ok(frame) = self.pool.TryGetNextFrame() {
                let timestamp = frame.SystemRelativeTime()?.Duration;
                if timestamp > after {
                    return Ok(Some(frame));
                }
                active |= after.saturating_sub(timestamp) <= (WARM_WAIT.as_nanos() / 100) as i64;
                frame.Close()?;
                continue;
            }
            if !active
                || self
                    .arrived
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .is_err()
            {
                break;
            }
        }
        Ok(None)
    }
}

struct Stream {
    target: Window,
    item: GraphicsCaptureItem,
    size: SizeInt32,
    capture: Capture,
    staging: Option<ID3D11Texture2D>,
}

fn freshness_barrier(previous_timestamp: i64) -> Result<i64> {
    unsafe {
        let mut frequency = 0;
        let mut counter = 0;
        QueryPerformanceFrequency(&mut frequency)?;
        QueryPerformanceCounter(&mut counter)?;
        if frequency <= 0 {
            return Err(Error::new(
                "capture-clock",
                "Invalid monotonic capture clock frequency",
            ));
        }
        let fresh_after = ((counter as i128 * 10_000_000) / frequency as i128) as i64;
        Ok(previous_timestamp.max(fresh_after))
    }
}

impl Stream {
    fn fresh_frame(
        &mut self,
        gpu: &Device,
        after: i64,
        warm: bool,
    ) -> Result<Direct3D11CaptureFrame> {
        let deadline = Instant::now() + FRAME_TIMEOUT;
        if self.item.Size()? != self.size {
            return Err(Error::new(
                "capture-size-changed",
                "Window resized while capturing; observe again",
            ));
        }
        if warm {
            if let Some(frame) = self.capture.next(after, Instant::now() + WARM_WAIT, true)? {
                return Ok(frame);
            }
            // Static windows may not publish another frame. Request a new first
            // frame on the same item without relaxing the clock or deadline.
            self.capture = Capture::start(gpu, &self.item, self.size)?;
        }
        if let Some(frame) = self.capture.next(after, deadline, false)? {
            return Ok(frame);
        }
        if self.item.Size()? != self.size {
            return Err(Error::new(
                "capture-size-changed",
                "Window resized while capturing; observe again",
            ));
        }
        Err(Error::new(
            "capture-timeout",
            "Selected HWND did not provide a fresh WGC frame within 3 seconds",
        ))
    }

    unsafe fn read_pixels(
        &mut self,
        gpu: &Device,
        frame: &Direct3D11CaptureFrame,
    ) -> Result<Vec<u8>> {
        let content = self.size;
        let access: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
        let source: ID3D11Texture2D = access.GetInterface()?;
        let mut description = D3D11_TEXTURE2D_DESC::default();
        source.GetDesc(&mut description);
        if description.Width != content.Width as u32
            || description.Height != content.Height as u32
            || description.Format
                != windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM
        {
            return Err(Error::new(
                "capture-format",
                "Unexpected WGC texture size or format",
            ));
        }
        description.Usage = D3D11_USAGE_STAGING;
        description.BindFlags = 0;
        description.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        description.MiscFlags = 0;
        if self.staging.is_none() {
            gpu.device
                .CreateTexture2D(&description, None, Some(&mut self.staging))?;
        }
        let staging = self
            .staging
            .as_ref()
            .ok_or_else(|| Error::new("capture-device", "No staging texture"))?;
        let context = &gpu.context;
        context.CopyResource(staging, &source);
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        context.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        let converted = (|| -> Result<Vec<u8>> {
            let width = content.Width as usize;
            let height = content.Height as usize;
            if mapped.pData.is_null() || (mapped.RowPitch as usize) < width * 4 {
                return Err(Error::new(
                    "capture-format",
                    "Invalid mapped texture stride",
                ));
            }
            let mut pixels = vec![0; width * height * 4];
            for (y, dest) in pixels.chunks_exact_mut(width * 4).enumerate() {
                let row = std::slice::from_raw_parts(
                    (mapped.pData as *const u8).add(y * mapped.RowPitch as usize),
                    width * 4,
                );
                for (bgra, rgba) in row.chunks_exact(4).zip(dest.chunks_exact_mut(4)) {
                    rgba.copy_from_slice(&[bgra[2], bgra[1], bgra[0], bgra[3]]);
                }
            }
            Ok(pixels)
        })();
        context.Unmap(staging, 0);
        converted
    }
}

fn capture(
    target: &Window,
    previous_timestamp: i64,
    gpu: &mut Option<Device>,
    stream: &mut Option<Stream>,
) -> Result<Frame> {
    let hwnd = super::handle(target)?;
    unsafe {
        let mut affinity = 0;
        let protection_before = protection_state(
            GetWindowDisplayAffinity(hwnd, &mut affinity).is_ok(),
            affinity,
        )?;
        if stream.as_ref().is_some_and(|s| {
            !s.target.same_identity(target)
                || s.target.width_px != target.width_px
                || s.target.height_px != target.height_px
                || s.target.dpi != target.dpi
        }) {
            *stream = None;
        }
        if gpu.is_none() {
            if !GraphicsCaptureSession::IsSupported()? {
                return Err(Error::new(
                    "capture-unsupported",
                    "Windows Graphics Capture is unavailable",
                ));
            }
            *gpu = Some(Device::new()?);
        }
        let gpu = gpu.as_ref().unwrap();
        let after = freshness_barrier(previous_timestamp)?;
        let warm = stream.is_some();
        if !warm {
            // Device initialization can be slow; recheck lifetime before binding a new HWND.
            super::verify(target)?;
            let interop: IGraphicsCaptureItemInterop =
                factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
            let item: GraphicsCaptureItem = interop.CreateForWindow(hwnd)?;
            let size = item.Size()?;
            validate_size(size.Width, size.Height)?;
            let capture = Capture::start(gpu, &item, size)?;
            *stream = Some(Stream {
                target: target.clone(),
                item,
                size,
                capture,
                staging: None,
            });
        }
        let stream = stream.as_mut().unwrap();
        let size = stream.size;
        let frame = stream.fresh_frame(gpu, after, warm)?;
        let timestamp = frame.SystemRelativeTime()?.Duration;
        let content = frame.ContentSize()?;
        validate_size(content.Width, content.Height)?;
        if content != size {
            return Err(Error::new(
                "capture-size-changed",
                "Capture frame dimensions changed; observe again",
            ));
        }
        let pixels = stream.read_pixels(gpu, &frame)?;
        let mut output = Vec::new();
        {
            let mut encoder =
                png::Encoder::new(&mut output, content.Width as u32, content.Height as u32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder
                .write_header()
                .map_err(|_| Error::new("capture-encode", "PNG header encoding failed"))?;
            writer
                .write_image_data(&pixels)
                .map_err(|_| Error::new("capture-encode", "PNG image encoding failed"))?;
        }
        frame.Close()?;
        affinity = 0;
        let protection_after = protection_state(
            GetWindowDisplayAffinity(hwnd, &mut affinity).is_ok(),
            affinity,
        )?;
        Ok(Frame {
            timestamp,
            width: content.Width,
            height: content.Height,
            data: base64::engine::general_purpose::STANDARD.encode(output),
            protection: if protection_before == "unknown" || protection_after == "unknown" {
                "unknown"
            } else {
                "noneDetected"
            },
        })
    }
}
// Query is documented to be unavailable for ordinary non-layered windows. WGC remains the
// sole capture path and enforces OS protection; unknown metadata is not a bypass switch.
fn protection_state(query_succeeded: bool, affinity: u32) -> Result<&'static str> {
    if !query_succeeded {
        return Ok("unknown");
    }
    if affinity != WDA_NONE.0 {
        return Err(Error::new(
            "protected-target",
            "Selected window has capture protection",
        ));
    }
    Ok("noneDetected")
}
fn validate_size(width: i32, height: i32) -> Result<()> {
    if width <= 0
        || height <= 0
        || width > 16384
        || height > 16384
        || width as i64 * height as i64 > 32 * 1024 * 1024
    {
        return Err(Error::new(
            "capture-size",
            "Zero or excessive selected-window capture dimensions",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn freshness_requires_both_request_time_and_last_observation() {
        let first = freshness_barrier(0).unwrap();
        assert!(first > 0);
        assert_eq!(freshness_barrier(i64::MAX).unwrap(), i64::MAX);
        assert!(freshness_barrier(0).unwrap() >= first);
    }

    #[test]
    fn reject_empty_and_excessive_frames() {
        assert!(validate_size(1920, 1080).is_ok());
        assert!(validate_size(0, 480).is_err());
        assert!(validate_size(16384, 16384).is_err());
    }
    #[test]
    fn unavailable_affinity_query_retains_unknown_diagnostic() {
        assert_eq!(protection_state(false, 0).unwrap(), "unknown");
        assert_eq!(protection_state(true, 0).unwrap(), "noneDetected");
        assert!(protection_state(true, 1).is_err());
        assert!(protection_state(true, 17).is_err());
    }
}
