package me.colanns.mahoshojo.mobile

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@TauriPlugin
class MahoPlugin(owner: Activity) : Plugin(owner) {
    @Command
    fun execute(call: Invoke) {
        // 插件实例可能比创建它的 Activity 活得更久。只接受本次调用所属的界面。
        val activity = call.activity
        if (activity !is MobileOwner || activity.isFinishing || activity.isDestroyed || activity.isChangingConfigurations) {
            call.reject("页面已关闭")
            return
        }
        MobileHost.execute(activity, call.getArgs()) { call.resolve(JSObject(it.toString())) }
    }
}
