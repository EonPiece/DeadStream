#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == "--install-better-steam-tools") {
        deadsteam_lib::run_headless_better_steam_tools_install();
        return;
    }
    deadsteam_lib::run();
}
