plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.spatialspotter.wear"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.spatialspotter.wear"
        minSdk = 30
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"

        // Pre-fillable default Cloud Run base URL.
        // Override at build time with: ./gradlew assembleDebug -PSPATIAL_SERVER_URL=https://smart-rack-xxx.a.run.app
        val defaultServerUrl = (project.findProperty("SPATIAL_SERVER_URL") as String?)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: "https://smart-rack-YOUR-HASH-as.a.run.app"
        val defaultRoomCode = (project.findProperty("SPATIAL_ROOM_CODE") as String?)
            ?.trim()
            ?.uppercase()
            ?.takeIf { it.isNotEmpty() }
            ?: "RACK01"

        buildConfigField(
            "String",
            "DEFAULT_SERVER_URL",
            "\"${defaultServerUrl.replace("\"", "\\\"")}\""
        )
        buildConfigField(
            "String",
            "DEFAULT_ROOM_CODE",
            "\"${defaultRoomCode.replace("\"", "\\\"")}\""
        )
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    composeOptions {
        kotlinCompilerExtensionVersion = "1.5.15"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.06.00")
    implementation(composeBom)

    // Core & Lifecycle
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-compose:1.9.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.4")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.4")

    // Jetpack Compose for Wear OS
    implementation("androidx.wear.compose:compose-material:1.3.1")
    implementation("androidx.wear.compose:compose-foundation:1.3.1")
    implementation("androidx.wear.compose:compose-navigation:1.3.1")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material:material-icons-extended")

    // Wear OS RemoteInput helper (native keyboard / voice / phone-assisted input)
    implementation("androidx.wear:wear-input:1.1.0")

    // Networking (OkHttp WebSocket)
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // Local Persistence (DataStore Preferences)
    implementation("androidx.datastore:datastore-preferences:1.1.1")

    // Coroutines
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    // Tooling & Unit Tests
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.8.1")
}
