#[cfg(target_os = "android")]
mod android {
    use serde_json::Value;
    use tauri::{
        plugin::{Builder, PluginHandle},
        Manager, State,
    };

    struct Host(PluginHandle<tauri::Wry>);

    #[tauri::command]
    async fn mobile_call(
        host: State<'_, Host>,
        webview: tauri::Webview,
        operation: String,
        payload: Value,
    ) -> Result<Value, &'static str> {
        host.0
            .run_mobile_plugin_with_webview_async(
                &webview,
                "execute",
                serde_json::json!({
                    "operation": operation, "payload": payload
                }),
            )
            .await
            .map_err(|_| "Android 请求未完成")
    }

    #[tauri::mobile_entry_point]
    pub fn run() {
        tauri::Builder::default()
            .plugin(
                Builder::<tauri::Wry>::new("maho")
                    .on_navigation(|_, url| {
                        url.scheme() == "https"
                            && url.host_str() == Some("tauri.localhost")
                            && url.port().is_none()
                            && url.username().is_empty()
                            && url.password().is_none()
                            && matches!(url.path(), "/" | "/index.html")
                    })
                    .setup(|app, api| {
                        let handle = api
                            .register_android_plugin("me.colanns.mahoshojo.mobile", "MahoPlugin")?;
                        app.manage(Host(handle));
                        Ok(())
                    })
                    .build(),
            )
            .invoke_handler(tauri::generate_handler![mobile_call])
            .run(tauri::generate_context!())
            .expect("mobile runtime");
    }
}
