import java.awt.RenderingHints
import java.awt.image.BufferedImage
import java.io.File
import java.util.Properties
import javax.imageio.ImageIO
import kotlin.math.ceil

plugins {
    id("com.android.application")
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt.android)
    alias(libs.plugins.ksp)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.google.services)
    alias(libs.plugins.firebase.crashlytics)
    alias(libs.plugins.play.publisher)
    alias(libs.plugins.baselineprofile)
    alias(libs.plugins.roborazzi)
}

// The goldens are an output of the test task, so declaring them makes Gradle
// notice when they no longer match the last run. Without this the inputs can
// match an earlier run whose output has since been overwritten — a stale golden
// compared against a stale render is a green gate on a change it never saw.
tasks.matching { it.name == "testDebugUnitTest" }.configureEach {
    outputs.dir(layout.projectDirectory.dir("src/test/screenshots"))
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

val keystoreProperties = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

android {
    namespace = "dev.convocados"

    lint {
        lintConfig = rootProject.file("app/lint.xml")
        abortOnError = true
    }
    compileSdk = 37
    // Coil 3.7 AARs require compileSdk 37.1+ (minor platform revision).
    compileSdkMinor = 1

    signingConfigs {
        create("release") {
            val storePath = keystoreProperties.getProperty("storeFile", "")
            if (storePath.isNotBlank()) {
                val ksFile = rootProject.file(storePath)
                if (ksFile.exists()) {
                    storeFile = ksFile
                    storePassword = keystoreProperties.getProperty("storePassword", "")
                    keyAlias = keystoreProperties.getProperty("keyAlias", "")
                    keyPassword = keystoreProperties.getProperty("keyPassword", "")
                }
            }
        }
    }

    defaultConfig {
        applicationId = "com.cabeda.Convocados"
        minSdk = 26
        targetSdk = 36
        versionCode = (System.currentTimeMillis() / 1000 / 60).toInt()
        versionName = "1.2.0"
        manifestPlaceholders["appAuthRedirectScheme"] = "convocados"

        buildConfigField(
            "String",
            "GOOGLE_SERVER_CLIENT_ID",
            "\"${localProperties.getProperty("GOOGLE_SERVER_CLIENT_ID", "")}\""
        )
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Use the production keystore when configured (CI/release); otherwise fall
            // back to debug signing so the baseline-profile variants (nonMinifiedRelease /
            // benchmarkRelease) can still be built and installed locally.
            val hasReleaseKeystore = keystoreProperties.getProperty("storeFile", "").isNotBlank() &&
                rootProject.file(keystoreProperties.getProperty("storeFile", "")).exists()
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }

    // See :wear — Robolectric 4.17 needs jdk.internal.access exported.
    tasks.withType<Test>().configureEach {
        jvmArgs("--add-exports=java.base/jdk.internal.access=ALL-UNNAMED")
    }
}

play {
    track.set("internal")
    defaultToAppBundles.set(true)
    val credFile = rootProject.file("play-service-account.json")
    if (credFile.exists()) {
        serviceAccountCredentials.set(credFile)
    }
}

// Google Play requires apps to target a recent API level (Android 16 / API 36 as of 2026)
// or they can no longer be updated. Guard against accidental regression.
val googlePlayMinTargetSdk = 36

// Read build values at configuration time and capture them as simple types —
// referencing `android`/script objects inside doLast breaks the
// configuration cache.
val appTargetSdk = android.defaultConfig.targetSdk
tasks.register("validateTargetSdk") {
    val target = appTargetSdk
    val minTargetSdk = googlePlayMinTargetSdk
    doLast {
        if (target == null || target < minTargetSdk) {
            throw GradleException(
                "targetSdk ($target) is below the Google Play minimum ($minTargetSdk). " +
                "Bump targetSdk in build.gradle.kts before publishing."
            )
        }
    }
}

tasks.matching { it.name.contains("Release") && it.name.startsWith("assemble") || it.name.startsWith("bundle") }
    .configureEach { dependsOn("validateTargetSdk") }

val storeListingSource = project.file("src/test/screenshots/store-listing")
val storeListingOutput = rootProject.file("artifacts/store-listing")
val storeListingNames = listOf(
    "event_dark.png",
    "event_light.png",
    "games_dark.png",
    "games_light.png",
    "profile_dark.png",
    "profile_light.png",
    "stats_dark.png",
    "stats_light.png",
)
val storeListingDimensions = mapOf(
    "phone" to (411 to 891),
    "tablet" to (840 to 900),
    "foldable" to (673 to 841),
)

tasks.register("generateStoreListing") {
    notCompatibleWithConfigurationCache("The task validates and copies generated PNGs using JVM image tooling")
    dependsOn("verifyRoborazziDebug")

    doLast {
        if (!storeListingSource.isDirectory) {
            throw GradleException("Store-listing screenshot source directory is missing: $storeListingSource")
        }

        val expectedFiles = storeListingDimensions.keys
            .flatMap { formFactor -> storeListingNames.map { name -> "$formFactor/$name" } }
            .toSet()
        val actualFiles = storeListingSource.walkTopDown()
            .filter { it.isFile && it.extension == "png" }
            .map { it.relativeTo(storeListingSource).invariantSeparatorsPath }
            .toSet()
        if (actualFiles != expectedFiles) {
            throw GradleException(
                "Expected exactly ${expectedFiles.size} store-listing PNGs, " +
                    "but found ${actualFiles.size}: ${actualFiles.sorted()}"
            )
        }

        storeListingDimensions.keys.forEach { formFactor ->
            storeListingOutput.resolve(formFactor).deleteRecursively()
        }
        storeListingOutput.mkdirs()
        storeListingSource.copyRecursively(storeListingOutput, overwrite = true)

        storeListingDimensions.forEach { (formFactor, dimensions) ->
            storeListingNames.forEach { name ->
                val relativePath = "$formFactor/$name"
                val source = storeListingSource.resolve(relativePath)
                val artifact = storeListingOutput.resolve(relativePath)
                listOf(source, artifact).forEach { imageFile ->
                    val image = ImageIO.read(imageFile)
                        ?: throw GradleException("Unable to read store-listing PNG: $imageFile")
                    if (image.width != dimensions.first || image.height != dimensions.second) {
                        throw GradleException(
                            "$imageFile is ${image.width}x${image.height}; " +
                                "expected ${dimensions.first}x${dimensions.second} for $formFactor"
                        )
                    }
                }
            }
        }

        println(
            "Generated ${expectedFiles.size} store-listing screenshots in ${storeListingOutput.absolutePath}"
        )
    }
}

// Copies the validated store-listing PNGs into the Gradle Play Publisher
// listing layout so `./gradlew :app:publishListing` uploads them. Depends on
// generateStoreListing, so Roborazzi verification + dimension checks run first.
// Mapping: phone/ -> phone-screenshots, foldable/ -> tablet-screenshots (7"),
// tablet/ -> large-tablet-screenshots (10"). Play caps each slot at 8 images.
// Play's images endpoint rejects screenshots whose shortest side is under
// 1080px (max side 7680px, max aspect ratio 2.3). Roborazzi sources render at
// natural device dp, so the sync step upscales by the smallest integer factor
// that clears the minimum. Integer factors keep edges crisp; bicubic keeps
// glyphs smooth. Throws when the result still falls outside Play's limits.
fun upscaleForPlay(source: File, target: File): Pair<Int, Int> {
    val image = ImageIO.read(source)
        ?: throw GradleException("Unable to read store-listing PNG: $source")
    val factor = maxOf(1, ceil(1080.0 / minOf(image.width, image.height)).toInt())
    val scaled = BufferedImage(image.width * factor, image.height * factor, BufferedImage.TYPE_INT_ARGB)
    val graphics = scaled.createGraphics()
    graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC)
    graphics.drawImage(image, 0, 0, scaled.width, scaled.height, null)
    graphics.dispose()
    ImageIO.write(scaled, "png", target)
    val shortest = minOf(scaled.width, scaled.height)
    val longest = maxOf(scaled.width, scaled.height)
    if (shortest < 1080 || longest > 7680 || longest.toDouble() / shortest > 2.3) {
        throw GradleException("$target is ${scaled.width}x${scaled.height}; outside Play limits (min side 1080, max side 7680, max aspect 2.3)")
    }
    return scaled.width to scaled.height
}

val playListingGraphics = mapOf(
    "phone-screenshots" to (storeListingSource.resolve("phone") to storeListingNames),
    "tablet-screenshots" to (storeListingSource.resolve("foldable") to storeListingNames),
    "large-tablet-screenshots" to (storeListingSource.resolve("tablet") to storeListingNames),
)

tasks.register("syncPlayListingGraphics") {
    notCompatibleWithConfigurationCache("The task copies generated PNGs with plain file I/O")
    dependsOn("generateStoreListing")

    doLast {
        val graphicsRoot = project.file("src/main/play/listings/en-US/graphics")
        playListingGraphics.forEach { (slot, pair) ->
            val (sourceDir, names) = pair
            val targetDir = graphicsRoot.resolve(slot)
            targetDir.deleteRecursively()
            targetDir.mkdirs()
            names.forEach { name ->
                val source = sourceDir.resolve(name)
                if (!source.isFile) {
                    throw GradleException("Missing store-listing PNG for Play slot $slot: $source")
                }
                val (width, height) = upscaleForPlay(source, targetDir.resolve(name))
                println("$slot/$name -> ${width}x$height")
            }
        }
        println("Synced Play listing graphics into ${graphicsRoot.absolutePath}")
    }
}


dependencies {
    implementation(project(":design-system"))

    // Compose BOM
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material3.adaptive.navigation.suite)
    implementation(libs.androidx.compose.material3.window.size)
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.animation)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material.icons.extended)
    debugImplementation(libs.androidx.compose.ui.tooling)

    // Core
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)

    // Navigation
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.hilt.navigation.compose)

    // Hilt DI
    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)

    // Networking
    implementation(libs.ktor.client.core)
    implementation(libs.ktor.client.okhttp)
    implementation(libs.ktor.client.content.negotiation)
    implementation(libs.ktor.serialization.kotlinx.json)
    implementation(libs.ktor.client.auth)
    implementation(libs.ktor.client.logging)

    // Serialization
    implementation(libs.kotlinx.serialization.json)

    // DataStore (preferences)
    implementation(libs.androidx.datastore.preferences)

    // Security (encrypted shared prefs for tokens)
    implementation(libs.androidx.security.crypto)

    // Browser (Custom Tabs for OAuth — kept as fallback)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.appcompat)

    // Credential Manager (native auth: Google Sign-In, passwords, passkeys)
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play)
    implementation(libs.google.id.identity)

    // Splash screen
    implementation(libs.androidx.core.splashscreen)

    // Baseline profile installer — compiles the bundled baseline-prof.txt at install
    // time for faster cold start and smoother first scroll.
    implementation(libs.androidx.profileinstaller)
    // Consumes the generated profile from the :baselineprofile module.
    baselineProfile(project(":baselineprofile"))

    // WorkManager
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.androidx.hilt.work)
    ksp(libs.androidx.hilt.compiler)

    // Firebase
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.firebase.crashlytics)

    // Accompanist (Permissions)
    implementation(libs.accompanist.permissions)

    // Image loading (profile avatars)
    implementation(libs.coil.compose)
    // Coil 3 does not fetch HTTP(S) without a network component; without this,
    // every remote avatar fails and falls back to the initial placeholder.
    implementation(libs.coil.network.okhttp)

    // OSM Maps
    implementation(libs.osmdroid)

    // Wearable Data Layer (sync auth tokens to watch)
    implementation(libs.play.services.wearable)

    // Room
    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    ksp(libs.androidx.room.compiler)

    // Testing
    testImplementation(libs.junit)
    testImplementation(libs.mockk)
    testImplementation(libs.turbine)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.ktor.client.mock)
    // Screenshot testing (JVM, no device) via Roborazzi + Robolectric
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.roborazzi.junit.rule)
    testImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.coil.test)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
