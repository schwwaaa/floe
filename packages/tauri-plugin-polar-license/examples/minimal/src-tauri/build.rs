// The plugin's README says: copy ui/polar-license.js and ui/polar-license.css
// into your front end. This does that copy at build time, so the example
// always uses the plugin's current files. In your app, copy them once by hand.
fn main() {
    let ui = std::path::Path::new("../../../ui");
    for file in ["polar-license.js", "polar-license.css"] {
        println!("cargo:rerun-if-changed=../../../ui/{file}");
        std::fs::copy(ui.join(file), std::path::Path::new("../src").join(file))
            .expect("copy the plugin's drop-in UI into ../src");
    }
    tauri_build::build()
}
