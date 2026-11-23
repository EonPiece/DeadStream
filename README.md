# DeadSteam

DeadSteam is a lightweight desktop client for discovering Steam titles, managing local collections, and handling manifest and game file installations. Built with Tauri, React, and Rust.

## Features

- **Game Discovery & Search**: Search the Steam catalog and featured games with artwork caching and metadata resolution.
- **Manifest & Library Management**: Automatically synchronize depotcache manifests, Lua configurations, and decryption keys without overwriting personal library state.
- **Placeholder Safeguards**: Detects unverified packages missing depot files or decryption keys before installation to prevent broken Steam states.
- **Download Manager**: Integrated multi-connection downloading powered by an embedded aria2 engine with live transfer statistics, pause/resume, and queue handling.
- **Game Management**: Configure custom installation folders, verify game executables, generate desktop shortcuts, and apply download cache repairs.
- **Profiles**: Support for multiple isolated user profiles with custom favorites and library filters.

## Tech Stack

- **Frontend**: React 18, Vite, Tailwind CSS, Lucide icons
- **Backend**: Tauri v2, Rust
- **Tools**: Embedded aria2 and 7-Zip binaries

## Prerequisites

- [Node.js](https://nodejs.org/) (v18 or newer)
- [Rust](https://www.rust-lang.org/) (latest stable toolchain)
- Windows C++ Build Tools (via Visual Studio Installer)

## Development

Install dependencies:

```bash
npm install
```

Start the application in development mode:

```bash
npm run tauri dev
```

Run test suite:

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

## Building for Production

To create a standalone production release with embedded assets and installers (NSIS and MSI):

```bash
npm run tauri build
```

Compiled outputs will be located in:

- Standalone executable: `src-tauri/target/release/deadsteam.exe`
- NSIS installer: `src-tauri/target/release/bundle/nsis/DeadSteam_0.1.0_x64-setup.exe`
- MSI installer: `src-tauri/target/release/bundle/msi/DeadSteam_0.1.0_x64_en-US.msi`

## Project Structure

```
├── public/              # Static assets, fonts, and fallback artwork
├── src/                 # React frontend
│   ├── app/             # Application shell and main entrypoint
│   ├── components/      # UI components, modals, and navigation
│   ├── hooks/           # Custom React hooks (settings, runtime, steam)
│   ├── lib/             # Storage, aria2 client, and media helpers
│   └── views/           # Primary application views (Home, Library, Search, Downloads, Settings)
├── src-tauri/           # Rust backend
│   ├── resources/       # Embedded binaries (7-Zip, aria2)
│   ├── src/             # Rust core (installer, game bypasses, storage, aria2 engine)
│   └── tauri.conf.json  # Tauri app and window configuration
└── scripts/             # Build and utility scripts
```

## License

Private repository. All rights reserved.
