fn main() {
    println!("cargo:rerun-if-changed=../package.json");
    let package: serde_json::Value =
        serde_json::from_str(include_str!("../package.json")).expect("valid package.json");
    let version = package["version"].as_str().expect("package.json version");
    println!("cargo:rustc-env=NOAI_APP_VERSION={version}");
    tauri_build::build()
}
