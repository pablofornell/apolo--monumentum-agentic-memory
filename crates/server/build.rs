//! `src/ui.rs` embeds `ui/dist`. New files in it must start a new build.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../ui/dist");
}
