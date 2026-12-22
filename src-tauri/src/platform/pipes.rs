//! Windows local daemon transport. A fresh pipe name is published only after
//! binding. The pipe rejects network clients and grants access to its owner.
use std::{fs, io, path::Path, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    time::timeout,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{
        Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW, SECURITY_ATTRIBUTES,
    },
};

fn instance(name: &str, first: bool) -> io::Result<NamedPipeServer> {
    let acl: Vec<_> = "D:P(A;;GA;;;OW)\0".encode_utf16().collect();
    let mut attrs = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: std::ptr::null_mut(),
        bInheritHandle: 0,
    };
    // SAFETY: null-terminated UTF-16 and valid output pointer. The descriptor
    // is needed only during CreateNamedPipe and is freed on either outcome.
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            acl.as_ptr(),
            1,
            &mut attrs.lpSecurityDescriptor,
            std::ptr::null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let result = ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(name, std::ptr::from_mut(&mut attrs).cast());
        LocalFree(attrs.lpSecurityDescriptor);
        result
    }
}

pub fn connect(path: &Path) -> Result<fs::File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let id = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let id = uuid::Uuid::parse_str(&id).map_err(|e| e.to_string())?;
    let name = format!(r"\\.\pipe\noai-{id}");
    for _ in 0..100 {
        // SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION prevents impersonation.
        match fs::OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags(0x10000)
            .open(&name)
        {
            Err(e) if e.raw_os_error() == Some(231) => {
                std::thread::sleep(Duration::from_millis(10))
            }
            result => return result.map_err(|e| e.to_string()),
        }
    }
    Err("Noai daemon is busy".into())
}

pub fn listen(
    dir: &Path,
    limit: u64,
    dispatch: impl Fn(Vec<u8>) -> Vec<u8> + Send + Sync + 'static,
) -> io::Result<()> {
    let id = uuid::Uuid::new_v4();
    let name = format!(r"\\.\pipe\noai-{id}");
    let mut next = instance(&name, true)?;
    fs::write(dir.join("control.sock"), id.to_string())?;
    let dispatch = std::sync::Arc::new(dispatch);
    tokio::spawn(async move {
        loop {
            if let Err(error) = next.connect().await {
                eprintln!("Cannot accept Noai pipe: {error}");
                let _ = next.disconnect();
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
            let mut pipe = next;
            next = match instance(&name, false) {
                Ok(server) => server,
                Err(error) => {
                    eprintln!("Cannot open Noai pipe: {error}");
                    let _ = pipe.disconnect();
                    next = pipe;
                    continue;
                }
            };
            let dispatch = dispatch.clone();
            tokio::spawn(async move {
                let mut request = Vec::new();
                let mut reader = BufReader::new((&mut pipe).take(limit + 1));
                let wait = Duration::from_secs(10);
                if !matches!(timeout(wait, reader.read_until(b'\n', &mut request)).await, Ok(Ok(n)) if n > 0)
                {
                    return;
                }
                let Ok(reply) = tokio::task::spawn_blocking(move || dispatch(request)).await else {
                    return;
                };
                if let Ok(Ok(())) = timeout(wait, pipe.write_all(&reply)).await {
                    // Closing a pipe discards unread bytes. Wait for the client
                    // to consume the newline and close its end first.
                    let _ = timeout(wait, pipe.read_u8()).await;
                }
            });
        }
    });
    Ok(())
}
