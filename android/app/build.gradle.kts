import java.util.Properties
import javax.inject.Inject
import org.gradle.process.ExecOperations

plugins { id("com.android.application") }

abstract class SyncXixiWeb : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val script: RegularFileProperty
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val webFiles: ConfigurableFileCollection
    @get:Internal
    abstract val webRoot: DirectoryProperty
    @get:Input
    abstract val buildVariant: Property<String>
    @get:OutputDirectory
    abstract val output: DirectoryProperty
    @get:Inject
    abstract val executor: ExecOperations

    @TaskAction
    fun sync() {
        executor.exec {
            commandLine("sh", script.get().asFile, webRoot.get().asFile, output.get().asFile, buildVariant.get())
        }
    }
}

// Google OAuth 用戶端 ID 不寫死在程式裡：依序讀 gradle 屬性、環境變數、android/google-client.properties（不進 git）
val googleProps = Properties().apply { val f = rootProject.file("google-client.properties"); if (f.exists()) f.inputStream().use { load(it) } }
val googleClientId: String = (providers.gradleProperty("xixiGoogleClientId").orNull
    ?: providers.environmentVariable("XIXI_GOOGLE_CLIENT_ID").orNull
    ?: googleProps.getProperty("serverClientId") ?: "").trim()
// debug 版預設使用假雲端（QA 用）；加 -PfakeCloud=false 可讓 debug 版走真的 Google 流程
val fakeCloudDebug: Boolean = providers.gradleProperty("fakeCloud").orNull != "false"
val webSource = rootProject.projectDir.parentFile

android {
    namespace = "com.hoda.xixi"; compileSdk = 36
    defaultConfig {
        applicationId = "com.hoda.xixi"; minSdk = 26; targetSdk = 36; versionCode = 11; versionName = "0.2.13"
    }
    signingConfigs {
        create("release") {
            val f = providers.gradleProperty("storeFile").orElse(providers.environmentVariable("XIXI_STORE_FILE")).orNull
            val sp = providers.gradleProperty("storePassword").orElse(providers.environmentVariable("XIXI_STORE_PASSWORD")).orNull
            val ka = providers.gradleProperty("keyAlias").orElse(providers.environmentVariable("XIXI_KEY_ALIAS")).orNull
            val kp = providers.gradleProperty("keyPassword").orElse(providers.environmentVariable("XIXI_KEY_PASSWORD")).orNull
            if (f != null && sp != null && ka != null && kp != null) { storeFile = file(f); storePassword = sp; keyAlias = ka; keyPassword = kp }
        }
    }
    buildFeatures { buildConfig = true }
    sourceSets.getByName("main").assets.setSrcDirs(emptyList<String>())
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.getByName("release"); isMinifyEnabled = false
            buildConfigField("boolean", "FAKE_CLOUD", "false")
            buildConfigField("String", "GOOGLE_SERVER_CLIENT_ID", "\"" + googleClientId + "\"")
        }
        getByName("debug") {
            buildConfigField("boolean", "FAKE_CLOUD", fakeCloudDebug.toString())
            buildConfigField("String", "GOOGLE_SERVER_CLIENT_ID", "\"" + googleClientId + "\"")
        }
    }
    testOptions { unitTests.isReturnDefaultValues = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    lint { abortOnError = false }
}

androidComponents.onVariants { variant ->
    val output = layout.buildDirectory.dir("generated/xixiWeb/${variant.name}")
    val capitalizedName = variant.name.replaceFirstChar { it.uppercaseChar() }
    val sync = tasks.register<SyncXixiWeb>("sync${capitalizedName}Web") {
        script.set(rootProject.layout.projectDirectory.file("sync-web.sh"))
        webRoot.set(webSource)
        webFiles.from(fileTree(webSource) {
            include("*.js", "*.html", "*.webmanifest", "*.svg", "*.png")
        })
        buildVariant.set(requireNotNull(variant.buildType))
        this.output.set(output)
    }
    variant.sources.assets?.addGeneratedSourceDirectory(sync, SyncXixiWeb::output)
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core:1.15.0")
    implementation("androidx.credentials:credentials:1.5.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("com.google.android.gms:play-services-auth:21.3.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
