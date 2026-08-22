plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

fun String.asBuildConfigString(): String =
  "\"" + replace("\\", "\\\\")
    .replace("\"", "\\\"")
    .replace("\r", "\\r")
    .replace("\n", "\\n")
    .replace("\t", "\\t") + "\""

val defaultServerUrl = providers.environmentVariable("AGENTBOARD_DEFAULT_URL").orElse("")
val defaultServerUrls = providers.environmentVariable("AGENTBOARD_DEFAULT_URLS").orElse(defaultServerUrl)
val keystorePath = providers.environmentVariable("ANDROID_KEYSTORE_PATH").orNull
val keystorePassword = providers.environmentVariable("ANDROID_KEYSTORE_PASSWORD").orNull
val keyAliasValue = providers.environmentVariable("ANDROID_KEY_ALIAS").orNull
val keyPasswordValue = providers.environmentVariable("ANDROID_KEY_PASSWORD").orNull
val hasReleaseSigning = listOf(
  keystorePath,
  keystorePassword,
  keyAliasValue,
  keyPasswordValue,
).all { !it.isNullOrBlank() }

android {
  namespace = "app.agentboard.mobile"
  compileSdk = 35

  defaultConfig {
    applicationId = "app.agentboard.mobile"
    minSdk = 26
    targetSdk = 35
    versionCode = 1
    versionName = "0.1.0"
    buildConfigField("String", "DEFAULT_SERVER_URL", defaultServerUrl.get().asBuildConfigString())
    buildConfigField("String", "DEFAULT_SERVER_URLS", defaultServerUrls.get().asBuildConfigString())
  }

  signingConfigs {
    if (hasReleaseSigning) {
      create("release") {
        storeFile = file(keystorePath!!)
        storePassword = keystorePassword
        keyAlias = keyAliasValue
        keyPassword = keyPasswordValue
      }
    }
  }

  buildTypes {
    getByName("release") {
      isMinifyEnabled = false
      signingConfigs.findByName("release")?.let { signingConfig = it }
      proguardFiles(
        getDefaultProguardFile("proguard-android-optimize.txt"),
        "proguard-rules.pro",
      )
    }
  }

  buildFeatures {
    buildConfig = true
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  kotlinOptions {
    jvmTarget = "17"
  }
}

dependencies {
  testImplementation("junit:junit:4.13.2")
  testImplementation("org.json:json:20240303")
}
