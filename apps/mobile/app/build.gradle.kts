import java.io.File

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

val repositoryRoot = rootProject.projectDir.parentFile.parentFile
val agentboardEnvFiles = buildList {
  providers.environmentVariable("AGENTBOARD_ENV_FILE").orNull
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?.let { configuredPath ->
      val configuredFile = File(configuredPath)
      add(if (configuredFile.isAbsolute) configuredFile else repositoryRoot.resolve(configuredPath))
    }
  add(repositoryRoot.resolve(".env"))
  add(File(System.getProperty("user.home")).resolve(".config/agentboard/agentboard.env"))
}.distinctBy { it.absolutePath }

fun readAgentboardEnv(name: String): String? = agentboardEnvFiles.firstNotNullOfOrNull { envFile ->
  if (!envFile.isFile) return@firstNotNullOfOrNull null
  envFile.useLines { lines ->
    lines.map(String::trim)
      .filter { it.isNotEmpty() && !it.startsWith("#") }
      .map { it.removePrefix("export ").trimStart() }
      .mapNotNull { line ->
        val separator = line.indexOf('=')
        if (separator <= 0 || line.substring(0, separator).trim() != name) return@mapNotNull null
        line.substring(separator + 1)
          .trim()
          .removeSurrounding("\"")
          .removeSurrounding("'")
          .takeIf { it.isNotEmpty() }
      }
      .firstOrNull()
  }
}

fun String.asBuildConfigString(): String =
  "\"" + replace("\\", "\\\\")
    .replace("\"", "\\\"")
    .replace("\r", "\\r")
    .replace("\n", "\\n")
    .replace("\t", "\\t") + "\""

val envFileServerUrl = readAgentboardEnv("AGENTBOARD_DEFAULT_URL")
val envFileServerUrls = readAgentboardEnv("AGENTBOARD_DEFAULT_URLS")
  ?: readAgentboardEnv("AGENTBOARD_SERVER_URLS")
val defaultServerUrlEnvironment = providers.environmentVariable("AGENTBOARD_DEFAULT_URL")
  .map(String::trim)
  .filter(String::isNotEmpty)
val defaultServerUrlsEnvironment = providers.environmentVariable("AGENTBOARD_DEFAULT_URLS")
  .map(String::trim)
  .filter(String::isNotEmpty)
  .orElse(
    providers.environmentVariable("AGENTBOARD_SERVER_URLS")
      .map(String::trim)
      .filter(String::isNotEmpty),
  )
  .orElse(defaultServerUrlEnvironment)
val defaultServerUrl = defaultServerUrlEnvironment.orElse(envFileServerUrl.orEmpty())
val defaultServerUrls = defaultServerUrlsEnvironment.orElse(
  envFileServerUrls ?: envFileServerUrl.orEmpty(),
)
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
