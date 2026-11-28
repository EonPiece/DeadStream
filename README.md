<div align="center">

<img src="public/deadstream-logo.png" width="150" alt="DeadStream Logo">

# DeadStream

A lightweight desktop client for discovering Steam games, managing local libraries, and handling manifests and game installations.

[![Discord](https://img.shields.io/badge/Discord-Join%20Server-5865F2?logo=discord&logoColor=white)](https://discord.gg/yRk5nKPVJ)
[![Official Website](https://img.shields.io/badge/Official%20Website-deadstream.gg-111111?logo=googlechrome&logoColor=white)](https://deadstream.gg/)
[![License](https://img.shields.io/badge/License-FDNM%20v1.0-blue)](LICENSE)
[![Tauri](https://img.shields.io/badge/Tauri-v2-FFC131?logo=tauri)](https://tauri.app/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Rust](https://img.shields.io/badge/Rust-Backend-000000?logo=rust&logoColor=white)](https://www.rust-lang.org/)

</div>

---

## Features

- **Game Discovery** – Search Steam titles and browse featured games with artwork and metadata.
- **Library Management** – Synchronize manifests, Lua configurations, and decryption keys.
- **Manifest & Lua Loader** – Load, manage, and synchronize game manifests and Lua configurations.
- **Game Bypass & Online Fix** – Support for compatible game bypass configurations and online-fix components.
- **Third-Party Downloads** – Download files from supported external sources.
- **Package Validation** – Detect missing depot files and decryption keys before installation.
- **Download Manager** – Multi-connection downloads powered by aria2, with pause, resume, auto-pickup and queue management.
- **Game Management** – Custom installation paths, executable verification, shortcuts, and cache repairs.
- **Profile System** – Multiple isolated user profiles with individual favorites, library filters, and settings.

## Tech Stack

- **Frontend:** React 18, Vite, Tailwind CSS, Lucide
- **Backend:** Tauri v2, Rust

## Requirements

- Node.js 18+
- Rust (stable)
- Visual Studio C++ Build Tools (Windows)
- WebView2 Runtime (Windows)

## Sources & External Resources

DeadStream uses or references the following third-party projects and services:

<ul>
<li><a href="https://github.com/aria2/aria2">aria2</a> – Multi-connection download engine.</li>
<li><a href="https://www.steamgriddb.com/">SteamGridDB</a> – Game artwork and library assets.</li>
<li><a href="https://online-fix.me/">Online-Fix</a> – Third-party online-fix resources.</li>
<li><a href="https://www.steamtools.app/">SteamTools</a> – Third-party Steam manifests generator.</li>
<li><a href="https://cs.rin.ru/">CS Rin</a> – Steam games forum.</li>
<li><a href="https://github.com/madoiscool/BetterSteamTools">BetterSteamTools</a> – Community-developed Steam utility.</li>
<li><a href="https://www.7-zip.org/">7-Zip</a> – File archiving and extraction.</li>
</ul>

## Getting Started

Clone the repository:

```bash
git clone https://github.com/EonPiece/DeadStream.git
cd DeadStream
```

Install dependencies:

```bash
npm install
```

Start the development environment:

```bash
npm run tauri dev
```

## Building

Build the application for production:

```bash
npm run tauri build
```

Build outputs are available in:

```text
src-tauri/target/release/
```

## Running Tests

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

## Project Structure

```text
DeadStream/
├── public/          # Static assets and artwork
├── src/             # React frontend
├── src-tauri/       # Rust backend
├── scripts/         # Utility scripts
└── etc              # Configuration and project files
```

## Contributors

- [@unt1tler](https://github.com/unt1tler)
- [@zenderman2](https://github.com/zenderman2)

## Community

Have questions, suggestions, or feedback?

Join our [Discord server](https://discord.gg/yRk5nKPVJ).

## Disclaimer

DeadStream is an independent project and is not affiliated with, endorsed by, sponsored by, or officially associated with Valve Corporation or Steam. Steam is a trademark of Valve Corporation.

DeadStream is provided as a game library management and download utility. It does not grant ownership, licenses, or authorization to access third-party games or content.

Features involving manifests, Lua configurations, game bypasses, online fixes, and third-party downloads are intended for personal, non-commercial use only. Users are solely responsible for how they use these features.

The Software may interact with third-party platforms, APIs, services, and external resources. Such services are independently operated and subject to their respective terms and policies. The project maintainer is not responsible for their availability, changes, restrictions, or data-handling practices.

The Software is provided "AS IS", without warranties or guarantees of any kind. Use it at your own risk.

## License

DeadStream is distributed under the **Free Distribution, No Modification License (FDNM) v1.0**.

The license permits free personal, non-commercial use and redistribution of the original, unmodified Software, subject to its terms.

Commercial use, selling, monetization, and public distribution of modified versions are prohibited.

Private modifications for personal, non-commercial use are permitted but must not be publicly distributed.

All copyright and ownership rights remain with the original copyright holder, **EonPiece**.

See the [LICENSE](LICENSE) file for the complete license terms.

Third-party dependencies, binaries, services, and other components may be subject to separate licenses and terms.

---

<div align="center">

**DeadStream — Built for the community.**

<sub>© 2026 EonPiece. All rights reserved.</sub>

</div>
