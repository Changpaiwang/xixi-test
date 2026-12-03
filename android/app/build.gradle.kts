plugins { id("com.android.application") }

android {
    namespace = "com.hoda.xixi"; compileSdk = 36
    defaultConfig {
        applicationId = "com.hoda.xixi"; minSdk = 26; targetSdk = 36; versionCode = 2; versionName = "0.2.5"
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
    buildTypes { getByName("release") { signingConfig = signingConfigs.getByName("release"); isMinifyEnabled = false } }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    lint { abortOnError = false }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core:1.15.0")
}
