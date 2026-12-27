# 注册名和 JS 可见方法通过反射使用。仅保留需要的插件入口。
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * extends com.getcapacitor.Plugin {
    public <init>();
    @com.getcapacitor.PluginMethod public <methods>;
}
