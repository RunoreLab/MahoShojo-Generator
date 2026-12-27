package me.colanns.mahoshojo.mobile

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@TauriPlugin
class MahoPlugin(private val owner: Activity) : Plugin(owner) {
    @Command
    fun execute(call: Invoke) {
        val activity = if (call.isContextual) call.activity else owner
        if (activity == null || activity.isFinishing || activity.isDestroyed) {
            call.reject("页面已关闭")
            return
        }
        MobileHost.execute(activity, call.getArgs()) { call.resolve(JSObject(it.toString())) }
    }
}
