//! Private STA bindings. Member names are compile-time constants. No IPC
//! method exposes Invoke, COM identifiers, script evaluation or raw objects.
use super::window::owned;
use anyhow::Result;
use anyhow::ensure;
use std::ptr;
use windows::Win32::Foundation::DISP_E_PARAMNOTFOUND;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com as com;
use windows::Win32::System::Ole::DISPID_PROPERTYPUT;
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::System::Variant::VARIANT_0;
use windows::Win32::System::Variant::VARIANT_0_0;
use windows::Win32::System::Variant::VARIANT_0_0_0;
use windows::Win32::System::Variant::VT_ERROR;
use windows::Win32::UI::Accessibility::AccessibleObjectFromWindow;
use windows::Win32::UI::WindowsAndMessaging::OBJID_NATIVEOM;
use windows::core::BSTR;
use windows::core::GUID;
use windows::core::HSTRING;
use windows::core::Interface;
use windows::core::PCWSTR;

pub(super) struct Apartment;
impl Apartment {
    pub(super) fn enter() -> Result<Self> {
        // SAFETY: one STA per attachment or native execution thread.
        unsafe {
            com::CoInitializeEx(
                None,
                com::COINIT_APARTMENTTHREADED | com::COINIT_DISABLE_OLE1DDE,
            )
            .ok()?
        };
        Ok(Self)
    }

    pub(super) fn bridge() -> Result<Self> {
        let apartment = Self::enter()?;
        // SAFETY: this dedicated process initializes COM security exactly
        // once before accepting interfaces or unmarshaling any object.
        unsafe {
            com::CoInitializeSecurity(
                None,
                -1,
                None,
                None,
                com::RPC_C_AUTHN_LEVEL_PKT_PRIVACY,
                com::RPC_C_IMP_LEVEL_IDENTIFY,
                None,
                com::EOLE_AUTHENTICATION_CAPABILITIES(
                    com::EOAC_DISABLE_AAA.0
                        | com::EOAC_NO_CUSTOM_MARSHAL.0
                        | com::EOAC_SECURE_REFS.0,
                ),
                None,
            )?;
        }
        Ok(apartment)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: balances successful initialization after all objects drop.
        unsafe { com::CoUninitialize() };
    }
}

#[derive(Clone)]
pub(super) struct Object(com::IDispatch);

// Optional positional arguments use the COM missing-parameter sentinel.
// An empty VARIANT instead supplies a value that Excel can coerce to zero.
pub(super) fn missing() -> VARIANT {
    VARIANT {
        Anonymous: VARIANT_0 {
            Anonymous: std::mem::ManuallyDrop::new(VARIANT_0_0 {
                vt: VT_ERROR,
                Anonymous: VARIANT_0_0_0 {
                    scode: DISP_E_PARAMNOTFOUND.0,
                },
                ..Default::default()
            }),
        },
    }
}

fn native_view(hwnd: HWND, pid: u32) -> Result<Object> {
    ensure!(pid != 0 && owned(hwnd, pid), "unexpected window");
    let mut raw = ptr::null_mut();
    // SAFETY: request only IDispatch from the verified view. Transfer
    // its returned reference once, before any fallible post-checks.
    let native = unsafe {
        AccessibleObjectFromWindow(
            hwnd,
            OBJID_NATIVEOM.0 as u32,
            &com::IDispatch::IID,
            &mut raw,
        )?;
        ensure!(!raw.is_null(), "missing native object");
        Object(com::IDispatch::from_raw(raw))
    };
    ensure!(owned(hwnd, pid), "window changed");
    Ok(native)
}

const MAX_PACKET: usize = 65536;

// A strong table entry is released by the originating STA on every exit,
// including a child startup failure. No data returned by the child enters it.
struct Transfer(com::IStream);

impl Drop for Transfer {
    fn drop(&mut self) {
        // SAFETY: the stream was created and marshaled in this apartment.
        unsafe {
            if self.0.Seek(0, com::STREAM_SEEK_SET, None).is_ok() {
                let _ = com::Marshal::CoReleaseMarshalData(&self.0);
            }
        }
    }
}

// The trusted host only obtains the verified native view. It never receives
// member names, arguments or a serialized COM object from a caller.
pub(super) fn with_view(
    hwnd: HWND,
    pid: u32,
    send: impl FnOnce(Vec<u8>) -> Result<()>,
) -> Result<()> {
    let _apartment = Apartment::enter()?;
    let view = native_view(hwnd, pid)?;
    // SAFETY: standard local COM marshaling into a private in-memory stream.
    // Keep both the native view and the table entry alive until acknowledgement.
    let transfer = unsafe {
        let stream = com::StructuredStorage::CreateStreamOnHGlobal(Default::default(), true)?;
        com::Marshal::CoMarshalInterface(
            &stream,
            &com::IDispatch::IID,
            &view.0,
            com::MSHCTX_LOCAL.0 as u32,
            None,
            com::MSHLFLAGS_TABLESTRONG.0 as u32,
        )?;
        Transfer(stream)
    };
    let mut size = 0;
    // SAFETY: the size is checked before allocation and Read may not exceed
    // the destination. Only transfer a complete packet for the original HWND.
    let bytes = unsafe {
        transfer.0.Seek(0, com::STREAM_SEEK_CUR, Some(&mut size))?;
        ensure!(
            (1..=MAX_PACKET as u64).contains(&size),
            "invalid native view packet"
        );
        transfer.0.Seek(0, com::STREAM_SEEK_SET, None)?;
        let mut buf = vec![0u8; size as usize];
        let mut copied = 0;
        transfer
            .0
            .Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut copied))
            .ok()?;
        ensure!(
            copied as usize == buf.len() && owned(hwnd, pid),
            "native view changed"
        );
        buf
    };
    send(bytes)
}

// Only the first host-generated frame, written before exposing the worker
// to the MCP broker, can supply this reference. Tool data never reaches here.
pub(super) fn application(packet: &[u8]) -> Result<Object> {
    ensure!(
        (1..=MAX_PACKET).contains(&packet.len()),
        "invalid native view packet"
    );
    // SAFETY: the private initialization packet comes from with_view. The
    // stream owns a copy and COM returns an owned IDispatch on success.
    let view = unsafe {
        let stream = com::StructuredStorage::CreateStreamOnHGlobal(Default::default(), true)?;
        let mut written = 0;
        stream
            .Write(
                packet.as_ptr().cast(),
                packet.len() as u32,
                Some(&mut written),
            )
            .ok()?;
        ensure!(written as usize == packet.len(), "short native view packet");
        stream.Seek(0, com::STREAM_SEEK_SET, None)?;
        Object(com::Marshal::CoUnmarshalInterface(&stream)?)
    };
    view.object("Application")
}

impl Object {
    fn invoke(
        &self,
        name: &'static str,
        flags: com::DISPATCH_FLAGS,
        mut args: Vec<VARIANT>,
    ) -> Result<VARIANT> {
        let mut id = 0;
        let name = HSTRING::from(name);
        let mut value = VARIANT::default();
        let mut property = DISPID_PROPERTYPUT;
        let mut params = com::DISPPARAMS::default();
        if !args.is_empty() {
            args.reverse();
            params.rgvarg = args.as_mut_ptr();
            params.cArgs = args.len() as u32;
        }
        if flags == com::DISPATCH_PROPERTYPUT {
            params.rgdispidNamedArgs = &mut property;
            params.cNamedArgs = 1;
        }
        // SAFETY: name, arguments (in COM reverse order), output and property
        // DISPID all outlive both synchronous calls in this apartment.
        unsafe {
            self.0
                .GetIDsOfNames(&GUID::zeroed(), &PCWSTR(name.as_ptr()), 1, 0x0409, &mut id)?;
            self.0.Invoke(
                id,
                &GUID::zeroed(),
                0x0409,
                flags,
                &params,
                Some(&mut value),
                None,
                None,
            )?;
        }
        Ok(value)
    }

    pub(super) fn get(&self, name: &'static str) -> Result<VARIANT> {
        self.invoke(name, com::DISPATCH_PROPERTYGET, vec![])
    }
    pub(super) fn call(&self, name: &'static str, args: Vec<VARIANT>) -> Result<VARIANT> {
        self.invoke(name, com::DISPATCH_METHOD | com::DISPATCH_PROPERTYGET, args)
    }
    pub(super) fn set(&self, name: &'static str, value: impl Into<VARIANT>) -> Result<()> {
        self.invoke(name, com::DISPATCH_PROPERTYPUT, vec![value.into()])?;
        Ok(())
    }
    pub(super) fn object(&self, name: &'static str) -> Result<Self> {
        Ok(Self(com::IDispatch::try_from(&self.get(name)?)?))
    }
    pub(super) fn invoke_object(&self, name: &'static str, args: Vec<VARIANT>) -> Result<Self> {
        Ok(Self(com::IDispatch::try_from(&self.call(name, args)?)?))
    }
    pub(super) fn variant(&self) -> VARIANT {
        self.0.clone().into()
    }
    pub(super) fn string(&self, name: &'static str) -> Result<String> {
        Ok(String::from_utf16(&BSTR::try_from(&self.get(name)?)?)?)
    }
    pub(super) fn int(&self, name: &'static str) -> Result<i32> {
        Ok(i32::try_from(&self.get(name)?)?)
    }
    pub(super) fn number(&self, name: &'static str) -> Result<f64> {
        Ok(f64::try_from(&self.get(name)?)?)
    }
    pub(super) fn flag(&self, name: &'static str) -> Result<bool> {
        Ok(bool::try_from(&self.get(name)?)?)
    }
    pub(super) fn item(&self, index: i32) -> Result<Self> {
        self.invoke_object("Item", vec![index.into()])
    }
    pub(super) fn count(&self, name: &'static str) -> Result<i32> {
        self.object(name)?.int("Count")
    }
}
