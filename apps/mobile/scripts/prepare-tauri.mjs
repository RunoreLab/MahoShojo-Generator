// 只维护相对官方模板的差异。CLI 固定版本生成 buildSrc、Gradle wrapper 和本机 CLI 路径。
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const app = resolve('src-tauri/gen/android/app');
const replaceOnce = (text, before, after) => {
  if (text.split(before).length !== 2) throw new Error('Android 模板变化，请核对 ' + before);
  return text.replace(before, () => after);
};
const buildPath = resolve(app, 'build.gradle.kts');
let build = await readFile(buildPath, 'utf8');
if (!build.includes('mobileSharedSources')) {
  build = replaceOnce(build, 'compileSdk = 37', 'compileSdk = 36');
  build = replaceOnce(build, 'targetSdk = 37', 'targetSdk = 36\n        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"');
  build = replaceOnce(build, 'android {', `// mobileSharedSources
android {
    sourceSets["main"].java.srcDirs("../../../../native/src/main/java", "../../../../native/tauri")
    sourceSets["main"].res.srcDir("../../../../native/src/main/res")
    sourceSets["androidTest"].java.srcDir("../../../../native/src/androidTest/java")`);
  build = replaceOnce(build, 'androidTestImplementation("androidx.test.ext:junit:1.1.4")', `androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    implementation("com.squareup.okhttp3:okhttp:5.4.0")`);
  await writeFile(buildPath, build);
}
// 仅验证工程可显式选择 Android 默认调试证书。脚本不配置任何发行密钥。
if (!build.includes('mahoPocTestSigning')) {
  build = replaceOnce(build, 'getByName("release") {', `getByName("release") {
            if (providers.gradleProperty("mahoPocTestSigning").orNull == "true") {
                signingConfig = signingConfigs.getByName("debug")
            }`);
  await writeFile(buildPath, build);
}
const main = resolve(app, 'src/main');
await copyFile('native/tauri/AndroidManifest.xml', resolve(main, 'AndroidManifest.xml'));
await copyFile('native/tauri/MainActivity.kt.in', resolve(main, 'java/me/colanns/mahoshojo/poc/tauri/MainActivity.kt'));

const propertiesPath = resolve(app, '../gradle.properties');
const properties = await readFile(propertiesPath, 'utf8');
if (!/^org\.gradle\.workers\.max=/m.test(properties)) {
  await writeFile(propertiesPath, properties + '\norg.gradle.workers.max=2\nkotlin.compiler.execution.strategy=in-process\n');
}
