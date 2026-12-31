//! home3d-server: serves the built page and keeps the projects. Options: --host (default 127.0.0.1), --port (default 8780).

mod app;
mod client;
mod date;
mod files;
mod home;
mod http;
mod json;
mod py;
mod store;
mod unicode;

use std::io::Write;
use std::net::TcpListener;
use std::process::ExitCode;
use std::sync::Arc;

fn variable(name: &str) -> Option<String> {
    std::env::var_os(name).map(|v| v.to_string_lossy().into_owned())
}

fn start() -> Result<(), String> {
    let (mut host, mut port) = ("127.0.0.1".to_string(), 8780u16);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let value = args.next().ok_or_else(|| format!("{arg} needs a value"))?;
        match arg.as_str() {
            "--host" => host = value,
            "--port" => port = value.parse().map_err(|_| format!("invalid --port value: {value}"))?,
            _ => return Err(format!("unknown option {arg}; usage: home3d-server [--host HOST] [--port PORT]")),
        }
    }
    // HOME3D_DATA and HOME3D_DIST, else data/ and dist/ in the working folder.
    let folder = |name: &str, default: &str| match variable(name) {
        Some(v) if v.is_empty() => ".".into(),
        Some(v) => v.into(),
        None => std::path::PathBuf::from(default),
    };
    let url = |name: &str, default: &str| variable(name).filter(|v| !v.is_empty()).unwrap_or_else(|| default.into());
    let home = home::SmartHome::new(
        &url("SMARTHOME_URL", ""),
        variable("SMARTHOME_TOKEN").unwrap_or_default(),
        &url("PRINTER_URL", ""),
    );
    let tv = home::Tv::new(&url("TV_URL", ""), variable("TV_TOKEN").unwrap_or_default());
    let app = app::App::new(folder("HOME3D_DATA", "data"), folder("HOME3D_DIST", "dist"), home, tv)
        .map_err(|e| format!("cannot start: {e}"))?;
    let listener = TcpListener::bind((host.as_str(), port)).map_err(|e| format!("cannot listen on {host}:{port}: {e}"))?;
    let address = listener.local_addr().map_err(|e| e.to_string())?;
    let _ = writeln!(std::io::stdout(), "Home 3D server on http://{address}");
    http::serve(listener, Arc::new(move |req: &http::Request, body: &mut http::Body| app.handle(req, body)));
    Ok(())
}

fn main() -> ExitCode {
    match start() {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("home3d-server: {why}");
            ExitCode::FAILURE
        }
    }
}
