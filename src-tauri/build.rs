fn main() {
    println!("cargo:rerun-if-env-changed=DEADSTREAM_GOOGLE_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=DEADSTREAM_GOOGLE_CLIENT_SECRET");
    tauri_build::build()
}
