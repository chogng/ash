//! A stdio peer independent of the host codec. The executable name selects a
//! bootstrap failure because the production command accepts exactly one flag.

use std::io;
use std::io::Read;
use std::io::Write;
use std::process;
use std::process::Command;
use std::process::Stdio;

fn write_frame(body: &[u8]) -> io::Result<()> {
    let mut output = io::stdout().lock();
    output.write_all(&(body.len() as u32).to_le_bytes())?;
    output.write_all(body)?;
    output.flush()
}

fn hold() -> ! {
    loop {
        std::thread::park();
    }
}

fn fail() -> ! {
    let mut errors = io::stderr().lock();
    for _ in 0..128 {
        errors.write_all(&[0xff; 4096]).unwrap();
    }
    errors.write_all(b"private crash text\n").unwrap();
    errors.flush().unwrap();
    process::exit(37)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let executable = std::env::current_exe()?;
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("hold-output")) {
        #[cfg(unix)]
        let _link = args
            .next()
            .map(std::os::unix::net::UnixStream::connect)
            .transpose()?;
        write_frame(b"child online")?;
        hold()
    }
    assert_eq!(
        std::env::args_os().skip(1).collect::<Vec<_>>(),
        ["--ash-ui-plugin-process"]
    );
    match executable.file_stem().and_then(|name| name.to_str()) {
        Some("bad-version") => {
            write_frame(b"ash-ui-plugin-process/2")?;
            hold()
        }
        Some("bad-size") => {
            io::stdout().write_all(&u32::MAX.to_le_bytes())?;
            io::stdout().flush()?;
            hold()
        }
        Some("startup-exit") => fail(),
        #[cfg(unix)]
        Some("pending") => {
            let mut signal =
                std::os::unix::net::UnixStream::connect(executable.with_extension("sock"))?;
            signal.write_all(&process::id().to_le_bytes())?;
            hold()
        }
        _ => {}
    }

    write_frame(b"ash-ui-plugin-process/3")?;
    write_frame(&process::id().to_le_bytes())?;
    let mut input = io::stdin().lock();
    let mut header = [0; 4];
    while input.read_exact(&mut header).is_ok() {
        let size = u32::from_le_bytes(header);
        assert!(size <= 1 << 20);
        let mut payload = vec![0; size as usize];
        input.read_exact(&mut payload)?;
        match payload.as_slice() {
            b"exit" => fail(),
            bytes if bytes.starts_with(b"fork:") => {
                let mut child = Command::new(&executable);
                child.arg("hold-output").stdin(Stdio::null());
                #[cfg(unix)]
                if !bytes[5..].is_empty() {
                    use std::os::unix::ffi::OsStrExt;
                    child.arg(std::ffi::OsStr::from_bytes(&bytes[5..]));
                }
                // This descendant deliberately outlives the helper's request loop.
                let _descendant = child.spawn()?;
            }
            bytes => write_frame(bytes)?,
        }
    }
    Ok(())
}
