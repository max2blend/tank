plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.max2blend.tanksurvey"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.max2blend.tanksurvey"
        minSdk = 26
        targetSdk = 33
        versionCode = 3
        versionName = "1.1.2"
    }

    signingConfigs {
        create("release") {
            val ksPath = System.getenv("TANK_SURVEY_KEYSTORE_PATH") ?: "release.jks"
            storeFile = file(ksPath)
            storePassword = System.getenv("TANK_SURVEY_KEYSTORE_PASS") ?: "tanksurvey123"
            keyAlias = System.getenv("TANK_SURVEY_KEY_ALIAS") ?: "tanksurvey"
            keyPassword = System.getenv("TANK_SURVEY_KEY_PASS") ?: "tanksurvey123"
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = false
            isDebuggable = false
            signingConfig = signingConfigs.getByName("release")
        }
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
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
}
