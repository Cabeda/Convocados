pluginManagement {
    repositories {
        google()
        // Google's Maven Central mirror first: repo.maven.apache.org rate-limits
        // shared CI IPs with HTTP 429 (#2440). mavenCentral() stays as fallback.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
        gradlePluginPortal()
    }
}
plugins {
    id("org.gradle.toolchains.foojay-resolver-convention") version "0.10.0"
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Google's Maven Central mirror first: repo.maven.apache.org rate-limits
        // shared CI IPs with HTTP 429 (#2440). mavenCentral() stays as fallback.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
}
rootProject.name = "Convocados"
include(":app")
include(":wear")
include(":design-system")
include(":baselineprofile")
