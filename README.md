# home-3d

A 3D model of your home in the browser: trace a floor plan, place furniture and lights, and look at it from above, in 3D or walking through.

![The invented sample flat](docs/screenshot.png)

## What it does
- Import a photo or scan of a floor plan, set its scale, trace walls, add doors and windows.
- Furniture, ceiling lights, several floors, room names with areas, measuring, saved layouts.
- "Does it fit?" check for a new piece of furniture, including whether it passes the doors.
- Your own 3D models (GLB or glTF).
- Sun position for a place, date and time.
- A small Rust server saves the project, so several devices show the same one.
- Optional: show and switch real lights, read room sensors and switch a TV, through services of your own.
- View-only modes for a TV (`?tv=1`) and as a light switch (`?control=1`).

## Install
You need Linux, [Node.js](https://nodejs.org/) 22 or newer with npm, [Rust](https://rustup.rs/) 1.97 or newer and a C compiler (Rust links with it). On Debian or Ubuntu: `sudo apt install build-essential git curl`. The `nodejs` package of Debian 13 is version 20, so take Node.js from nodejs.org.

```sh
git clone https://github.com/n-stampfli/home-3d
cd home-3d
npm ci
npm run build                                        # writes the page to dist/
cargo build --release --manifest-path server/Cargo.toml
server/target/release/home3d-server                  # run from this folder
```
Open http://127.0.0.1:8780. It starts with an invented sample flat. The server runs in the foreground; stop it with Ctrl+C.

For work on the page: start the server, then `npm run dev` and open http://localhost:8761.

## Settings
The server reads environment variables; `.env.example` lists them.

| Setting | Meaning |
|---|---|
| `HOME3D_DATA` | folder for projects, plan images and models (default `data`) |
| `HOME3D_DIST` | the built page (default `dist`) |
| `SMARTHOME_URL`, `SMARTHOME_TOKEN` | your smart home service; unset = no real lights |
| `PRINTER_URL` | a 3D printer dashboard that has a room sensor |
| `TV_URL`, `TV_TOKEN` | a service that switches your TV |

`--host` and `--port` change where it listens (default `127.0.0.1:8780`).

### What the optional services must answer
Plain HTTP with JSON:
- Smart home: `GET /api/devices` gives `{"devices": [{"name", "kind": "light" | "plug", "is_on", "brightness", "color_temp", "reachable"}]}`; `POST /api/set {"name", "on"}`; `POST /api/light {"name", "level"}`; `GET /api/climate` gives `{"configured", "online", "temp", "hum", "last_ts"}`.
- Printer dashboard: `GET /api/room` gives `{"state": {"online", "temp", "hum", "last": {"ts"}}}`.
- TV: `GET /api/tv/power` gives `{"on": true | false}`; `POST /api/tv/power {"on"}`.

## Security
The server has **no login**. Anyone who can reach it can read and change your floor plan and, if connected, switch your lights and TV. Keep it on `127.0.0.1`, or put it behind a reverse proxy or VPN that asks for a password.

## Tests
```sh
./run-tests.sh
```
Node tests of the page's logic (rooms, sun, fit, merge, model finishes), then `cargo test`: the real server against a pretend smart home and TV on 127.0.0.1.

## Limits
- The window blinds (the app calls them "Storen") only move in the 3D view; there is no hardware connection.
- Linux only for the server.
- The server was rewritten in Rust from a Python program; comments that mention Python describe behaviour it keeps.

## Layout
`src/` the page (model, scene, tools, panels), `server/` the Rust server, `design/` colours and fonts, `tests/` Node tests.

## Licence and credits
MIT, see `LICENSE`. three.js, the fonts and other third-party parts: `THIRD-PARTY.md`.
