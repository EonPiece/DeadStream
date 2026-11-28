#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "windows")]
    {
        // Disable CalculateNativeWinOcclusion to eliminate dragging and resizing lag in WebView2
        // Enable GPU rasterization and zero-copy for smooth 60-144 FPS window operations
        let current_args = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        let perf_flags = "--disable-features=CalculateNativeWinOcclusion --enable-gpu-rasterization --enable-zero-copy";
        let new_args = if current_args.is_empty() {
            perf_flags.to_string()
        } else {
            format!("{} {}", current_args, perf_flags)
        };
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", new_args);
    }

    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == "--install-better-steam-tools") {
        deadstream_lib::run_headless_better_steam_tools_install();
        return;
    }
    deadstream_lib::run();
}
