import java.util.Properties

plugins {
    id("com.android.application")
}

val kilnVersion = rootProject.file("../VERSION").readText().trim()
val kilnCode = kilnVersion.substringAfterLast('.').toIntOrNull() ?: 1

android {
    namespace = "studio.kiln"
    compileSdk = 35
    ndkVersion = "27.2.12479018"

    defaultConfig {
        applicationId = "studio.kiln.app"
        minSdk = 26
        targetSdk = 35
        versionCode = kilnCode
        versionName = kilnVersion
        ndk {
            abiFilters += "arm64-v8a"
        }
        externalNativeBuild {
            cmake {
                cppFlags += "-std=c++17"
            }
        }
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

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
}

dependencies {
    implementation("androidx.documentfile:documentfile:1.0.1")
}
