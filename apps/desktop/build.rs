fn main() {
    // With this list, a page can call only the commands that `capabilities/default.json` permits.
    // Keep it equal to `generate_handler!` in `window.rs`.
    let commands = tauri_build::AppManifest::new().commands(&["connection", "open_url", "ready", "shown"]);
    let attributes = tauri_build::Attributes::new().app_manifest(commands);
    tauri_build::try_build(attributes).expect("cannot prepare the desktop app");
}
