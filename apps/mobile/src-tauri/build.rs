fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&["mobile_call"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("mobile ACL");
}
