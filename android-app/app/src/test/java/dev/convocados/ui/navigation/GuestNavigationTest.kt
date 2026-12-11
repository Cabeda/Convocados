package dev.convocados.ui.navigation

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The navigation half of the guest entry (#2182): the start destination a signed-out launch resolves to is a string,
 * and a start destination is matched when the graph is built — not through the `navigate("event/<id>")` path the rest
 * of the suite covers. So this builds a graph with the app's own registered event route
 * (`Route.EventDetail().route + "?action={action}"`) and starts it exactly where `AppNavigation` does.
 *
 * The screens are stubs: `AppNavigation` itself composes screens that need Hilt, a Room database and the network, none
 * of which a JVM test provides — the one line under test is the start destination, not what each screen renders.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class GuestNavigationTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun startGraph(deepLink: String?, isAuthenticated: Boolean, processingAuth: Boolean = false) {
        composeRule.setContent {
            NavHost(
                navController = rememberNavController(),
                startDestination = DeepLink.startRoute(isAuthenticated, processingAuth, deepLink),
            ) {
                composable(Route.Login.route) { Text("login", Modifier.testTag("login-screen")) }
                composable(Route.Games.route) { Text("games", Modifier.testTag("games-screen")) }
                composable(
                    Route.EventDetail().route + "?action={action}",
                    arguments = listOf(
                        navArgument("eventId") { type = NavType.StringType },
                        navArgument("action") { type = NavType.StringType; defaultValue = "" },
                    ),
                ) { entry ->
                    Text(entry.arguments?.getString("eventId").orEmpty(), Modifier.testTag("event-screen"))
                }
            }
        }
    }

    @Test
    fun `a signed-out event link starts on the event page itself`() {
        startGraph("https://convocados.cabeda.dev/events/evt-1", isAuthenticated = false)

        composeRule.onNodeWithTag("event-screen").assertIsDisplayed().assertTextEquals("evt-1")
    }

    @Test
    fun `a signed-out event link with a share action still starts on the event page`() {
        startGraph("convocados://events/evt-2?action=share", isAuthenticated = false)

        composeRule.onNodeWithTag("event-screen").assertIsDisplayed().assertTextEquals("evt-2")
    }

    @Test
    fun `a signed-out link that is not an event still starts on Login`() {
        startGraph("convocados://invite/token-1", isAuthenticated = false)

        composeRule.onNodeWithTag("login-screen").assertIsDisplayed()
    }

    @Test
    fun `a signed-in event link still starts on Games, which selects the event`() {
        startGraph("https://convocados.cabeda.dev/events/evt-1", isAuthenticated = true)

        composeRule.onNodeWithTag("games-screen").assertIsDisplayed()
    }

    @Test
    fun `back from a signed-out event start destination lands on Login, not a dead arrow`() {
        composeRule.setContent {
            val navController = rememberNavController()
            NavHost(navController = navController, startDestination = "event/evt-1") {
                composable(Route.Login.route) { Text("login", Modifier.testTag("login-screen")) }
                composable(Route.Games.route) { Text("games", Modifier.testTag("games-screen")) }
                composable(
                    Route.EventDetail().route + "?action={action}",
                    arguments = listOf(
                        navArgument("eventId") { type = NavType.StringType },
                        navArgument("action") { type = NavType.StringType; defaultValue = "" },
                    ),
                ) {
                    // The same call AppNavigation wires to the header arrow: pop, or the signed-out fallback.
                    Button(
                        onClick = { backOrFallback(navController, Route.Login.route) },
                        modifier = Modifier.testTag("event-back"),
                    ) { Text("back") }
                }
            }
        }

        composeRule.onNodeWithTag("event-back").performClick()

        composeRule.onNodeWithTag("login-screen").assertIsDisplayed()
    }

    @Test
    fun `back from an event pushed over Games returns to Games`() {
        composeRule.setContent {
            val navController = rememberNavController()
            NavHost(navController = navController, startDestination = Route.Games.route) {
                composable(Route.Login.route) { Text("login", Modifier.testTag("login-screen")) }
                composable(Route.Games.route) {
                    Column {
                        Text("games", Modifier.testTag("games-screen"))
                        Button(
                            onClick = { navController.navigate(Route.EventDetail.create("evt-1")) },
                            modifier = Modifier.testTag("open-event"),
                        ) { Text("open") }
                    }
                }
                composable(
                    Route.EventDetail().route + "?action={action}",
                    arguments = listOf(
                        navArgument("eventId") { type = NavType.StringType },
                        navArgument("action") { type = NavType.StringType; defaultValue = "" },
                    ),
                ) {
                    Button(
                        onClick = { backOrFallback(navController, Route.Login.route) },
                        modifier = Modifier.testTag("event-back"),
                    ) { Text("back") }
                }
            }
        }

        composeRule.onNodeWithTag("open-event").performClick()
        composeRule.onNodeWithTag("event-back").assertIsDisplayed()
        composeRule.onNodeWithTag("event-back").performClick()

        composeRule.onNodeWithTag("games-screen").assertIsDisplayed()
    }

    @Test
    fun `while auth is processing the graph starts on Login`() {
        startGraph("https://convocados.cabeda.dev/events/evt-1", isAuthenticated = true, processingAuth = true)

        composeRule.onNodeWithTag("login-screen").assertIsDisplayed()
    }
}
