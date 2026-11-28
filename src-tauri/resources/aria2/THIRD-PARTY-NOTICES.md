# aria2

DeadStream bundles the 64-bit Windows build of aria2 1.37.0 from the official
aria2 project release:

- Project: https://github.com/aria2/aria2
- Binary release: https://github.com/aria2/aria2/releases/tag/release-1.37.0
- License: GNU General Public License, version 2 or later (`COPYING`)
- Corresponding source: `aria2-1.37.0.tar.xz`
- Windows build notes: `README.mingw`
- OpenSSL license notice shipped with the binary: `LICENSE.OpenSSL`

The aria2 executable remains a separate child process. DeadStream communicates
with it over a loopback-only JSON-RPC endpoint protected by a per-process token.
