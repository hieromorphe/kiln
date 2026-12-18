import java.util.Properties

plugins {
    id("com.android.application")
}

val kilnVersion = rootProject.file("../VERSION").readText().trim()
val kilnCode = kilnVersion.substringAfterLast('.').toIntOrNull() ?: 1

android {
    namespace = "studio.kiln"
    compileSdk = 35

    defaultConfig {
        applicationId = "studio.kiln.app"
        minSdk = 26
        targetSdk = 35
        versionCode = kilnCode
        versionName = kilnVersion
    }

    val keystore = Properties()
    val keystoreFile = rootProject.file("keystore.properties")
    if (keystoreFile.exists()) keystore.load(keystoreFile.inputStream())
    signingConfigs {
        create("release") {
            storeFile = rootProject.file(keystore.getProperty("storeFile", "kiln-release.jks"))
            storePassword = keystore.getProperty("storePassword")
            keyAlias = keystore.getProperty("keyAlias")
            keyPassword = keystore.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core:1.15.0")
    implementation("androidx.documentfile:documentfile:1.0.1")
}
