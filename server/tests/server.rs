//! Starts the real server and talks to it over loopback. The smart home and the TV are pretend ones in this file.
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

struct Server {
    child: Child,
    port: u16,
    data: PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.data);
    }
}

impl Server {
    fn start(name: &str, env: &[(&str, &str)]) -> Self {
        let data = std::env::temp_dir().join(format!("home3d-test-{}-{name}", std::process::id()));
        let mut child = Command::new(env!("CARGO_BIN_EXE_home3d-server"))
            .args(["--port", "0"])
            .env_clear()
            .env("HOME3D_DATA", &data)
            .env("HOME3D_DIST", data.join("dist"))
            // never call any address but this computer's
            .env("HOME3D_LOOPBACK_ONLY", "1")
            .envs(env.iter().copied())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let port = line.trim().rsplit(':').next().and_then(|p| p.parse().ok()).expect("no address printed");
        Server { child, port, data }
    }

    /// (status, whole answer)
    fn ask(&self, method: &str, path: &str, body: &str) -> (u16, String) {
        let mut tcp = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        write!(
            tcp,
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut out = vec![];
        tcp.read_to_end(&mut out).unwrap();
        let out = String::from_utf8_lossy(&out).into_owned();
        (out.split(' ').nth(1).unwrap().parse().unwrap(), out)
    }
}

/// A pretend smart home and TV: answers with one plug or "off", and records what was sent to it.
fn pretend() -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(vec![]));
    let log = seen.clone();
    std::thread::spawn(move || {
        for tcp in listener.incoming() {
            let mut reader = BufReader::new(tcp.unwrap());
            let (mut first, mut line, mut length) = (String::new(), String::new(), 0);
            reader.read_line(&mut first).unwrap();
            loop {
                line.clear();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = n.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            log.lock().unwrap().push(format!("{} {}", first.trim(), String::from_utf8_lossy(&body)));
            let answer = if first.contains("/api/tv/power") {
                r#"{"on": false}"#
            } else {
                r#"{"devices": [{"name": "Plug Fan", "kind": "plug", "is_on": false}]}"#
            };
            let _ = write!(
                reader.into_inner(),
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{answer}",
                answer.len()
            );
        }
    });
    (url, seen)
}

#[test]
fn a_project_is_saved_and_an_old_revision_is_refused() {
    let server = Server::start("project", &[]);
    assert_eq!(server.ask("GET", "/api/projects/home", "").0, 404);
    let save = r#"{"base_rev": 0, "project": {"walls": []}}"#;
    assert_eq!(server.ask("PUT", "/api/projects/home", save).0, 200);
    let (status, answer) = server.ask("GET", "/api/projects/home", "");
    assert!(status == 200 && answer.contains("\"walls\""), "{answer}");
    assert_eq!(server.ask("PUT", "/api/projects/home", save).0, 409);
    assert_eq!(server.ask("PUT", "/api/projects/home", r#"{"project": 1}"#).0, 400);
    assert_eq!(server.ask("PUT", "/api/projects/NOT-OK", save).0, 400);
}

#[test]
fn nothing_is_connected_by_default() {
    let server = Server::start("unset", &[]);
    assert_eq!(server.ask("GET", "/api/home/devices", "").0, 501);
    assert_eq!(server.ask("POST", "/api/home/light", r#"{"name": "Plug Fan", "on": true}"#).0, 501);
    assert_eq!(server.ask("POST", "/api/home/tv", r#"{"on": true}"#).0, 501);
    assert_eq!(server.ask("POST", "/api/home/blind", r#"{"dev": "blind.one", "cmd": "up"}"#).0, 501);
    let (status, climate) = server.ask("GET", "/api/home/climate", "");
    assert!(status == 200 && climate.matches("not set up").count() == 2, "{climate}");
    assert!(climate.contains("\"home\"") && climate.contains("\"printer\""), "{climate}");
}

#[test]
fn lights_and_tv_are_passed_on_to_the_configured_services() {
    let (url, seen) = pretend();
    let server = Server::start("connected", &[("SMARTHOME_URL", &url), ("TV_URL", &url)]);
    let (status, devices) = server.ask("GET", "/api/home/devices", "");
    assert!(status == 200 && devices.contains("Plug Fan") && devices.contains("\"Fan\""), "{devices}");
    assert_eq!(server.ask("POST", "/api/home/light", r#"{"name": "Plug Fan", "on": true}"#).0, 200);
    assert_eq!(server.ask("POST", "/api/home/tv", r#"{"on": true}"#).0, 200);
    assert_eq!(server.ask("POST", "/api/home/light", r#"{"name": "Plug Fan", "level": 101}"#).0, 400);
    let seen = seen.lock().unwrap();
    assert!(seen.iter().any(|r| r.starts_with("POST /api/set ") && r.contains("Plug Fan")), "{seen:?}");
    assert!(seen.iter().any(|r| r.starts_with("POST /api/tv/power ")), "{seen:?}");
}
