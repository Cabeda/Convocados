package dev.convocados.wear.ui.screen.score

import android.view.HapticFeedbackConstants
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.wear.compose.material3.AnimatedText
import androidx.wear.compose.material3.LocalContentColor
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text
import androidx.wear.compose.material3.rememberAnimatedTextFontRegistry
import dev.convocados.designsystem.ExpressiveMotion
import dev.convocados.designsystem.ExpressiveSemanticRole
import dev.convocados.wear.ui.theme.expressiveMotion
import dev.convocados.wear.ui.theme.expressiveTokens
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Interval between auto-repeats while a long-press is held (score decrement). */
private const val REPEAT_DECREMENT_DELAY_MS = 160L

/**
 * The edge-progress ring's stroke width. Also the starting point of every mark
 * that reaches inward from the ring, so the 12 o'clock safe band and the ring
 * itself stay in step.
 */
internal val EDGE_PROGRESS_STROKE = 5.dp

/**
 * Distance from the display edge to the ring's inner edge. The ring is drawn
 * centred on the bounds, then the buffer keeps the stroke's anti-aliased edge
 * off the bezel / display boundary.
 */
internal val EDGE_PROGRESS_RING_INNER = EDGE_PROGRESS_STROKE / 2 + 1.dp

/** Inward reach of the emphasised next-alarm tick beyond the ring's inner edge. */
internal val EDGE_PROGRESS_NEXT_TICK = 7.dp

/**
 * Quiet band between the ring's inward marks and the 12 o'clock hint pill.
 * 9.5dp keeps the computed inset at 20dp, the value both screens shipped with,
 * so deriving the inset does not move the pill as a side effect.
 */
internal val EDGE_PROGRESS_HINT_GAP = 9.5.dp

/**
 * Top inset for the hint pill the score screens draw at 12 o'clock.
 *
 * The pill used to be pushed down by a hard-coded 20dp on both screens. That
 * number happened to clear today's ring, but it was not tied to what the ring
 * draws: a thicker stroke or a longer next-alarm tick would move the marks
 * under the pill. The inset is now the whole band the marks occupy — the ring's
 * inner edge plus the next tick — with a small gap above it.
 */
internal val SCORE_HINT_TOP_INSET =
    EDGE_PROGRESS_RING_INNER + EDGE_PROGRESS_NEXT_TICK + EDGE_PROGRESS_HINT_GAP

/**
 * A full-height team tile: tap to add a point, long-press to subtract one.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
/**
 * The outline of one team's score tile.
 *
 * On a square display the tile is a square: the display's own shape, sharp
 * corners and all. On a round one the pair reads as the circle split down the
 * middle — the outer edge curves with the display, the edge on the midline
 * stays straight, so the two tiles together trace the ring they sit inside.
 *
 * [isLeft] picks which half: the left tile rounds its left edge, the right tile
 * its right. The radius is the tile's own height over two, clamped to its
 * width, so the curve is a true semicircle wherever the tile is tall enough and
 * a maximum-radius round otherwise.
 */
internal fun teamScoreTileShape(isRound: Boolean, isLeft: Boolean): Shape {
    if (!isRound) return RectangleShape
    return GenericShape { size, _ ->
        val radius = minOf(size.height / 2f, size.width)
        if (isLeft) {
            moveTo(size.width, 0f)
            lineTo(radius, 0f)
            arcTo(Rect(0f, 0f, radius * 2f, size.height), -90f, -180f, false)
            lineTo(size.width, size.height)
        } else {
            moveTo(0f, 0f)
            lineTo(size.width - radius, 0f)
            arcTo(Rect(size.width - radius * 2f, 0f, size.width, size.height), -90f, 180f, false)
            lineTo(0f, size.height)
        }
        close()
    }
}

/**
 * Play's large-font sweep renders at 2x. At 1.5x the full status sentence is
 * already as wide as the chord of a 227dp round display, so that scale and
 * above use the short form — and the tennis layouts drop their set history
 * where the score needs the room.
 */
internal const val LARGE_FONT_SCALE = 1.5f

/**
 * The shortest display that keeps the full tennis screen at a large font
 * scale.
 *
 * Below this the score needs the room: on a 227dp round display at 2x the
 * tiles are left about 77dp and a tile needs about 132dp, so the sets won, the
 * header and both action rows step aside (#1463). Both editors read this
 * constant, so the two screens cannot drift apart on it.
 */
internal const val MIN_DISPLAY_DP_FOR_SET_HISTORY = 320

/**
 * One labelled TalkBack anchor for actions that otherwise exist only as swipes.
 *
 * A bare Column carrying `customActions` is not a usable stop: it has no role
 * or click and merges its children, so TalkBack never lands on it and the
 * gestures stay unreachable outside compact layouts. This gives the actions a
 * focusable, labelled node whose custom actions are the real controls;
 * `mergeDescendants = false` keeps score tiles and any visible buttons as
 * their own stops.
 */
@Composable
internal fun Modifier.gameActionSemantics(
    label: String,
    actions: List<CustomAccessibilityAction>,
): Modifier {
    // Modifier.clickable sets mergeDescendants=true, and Compose OR-collates that
    // flag across peers — a later semantics(mergeDescendants=false) cannot undo
    // it. Declaring onClick/role here keeps the node a focusable TalkBack stop
    // without swallowing the score tiles and clock into one merged node.
    return this.semantics(mergeDescendants = false) {
        contentDescription = label
        role = Role.Button
        onClick { true }
        customActions = actions
    }
}

/**
 * An action label that stays on one line.
 *
 * A label that wraps is not scaled down, it is *cut*: the second line falls
 * outside the button's height and the user reads "Ne xt". One line with an
 * ellipsis is legible at any font scale.
 *
 * On a round display the button is a slice of a circle, so at a large font
 * scale the label also takes its short form and a smaller type: a square
 * display has the room for the full label.
 */
@Composable
internal fun TennisActionLabel(text: String, short: String = text) {
    val largeFont = LocalDensity.current.fontScale >= LARGE_FONT_SCALE
    // Tight on small round displays at any font scale: at 227dp the full
    // "Next set" label ellipsises to "Next…" even at the default font size.
    val tight = LocalConfiguration.current.isScreenRound &&
        (largeFont || LocalConfiguration.current.screenWidthDp < MIN_DISPLAY_DP_FOR_SET_HISTORY)
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        if (tight) {
            // The short form is visual only: assistive tech announces the
            // full action name, so "Next" never reaches a screen reader as
            // an ambiguous label out of context. On a small round display
            // the half-row button's content width is ~47dp and even "Next"
            // at labelSmall/2x ellipsises inside it, so only the large-font
            // case steps down a further fraction. At 1x the labels are
            // complete in the font sweep — the step-down was a needless
            // loss of legibility there, not a cut-off fix.
            val smallRoundLargeFont = largeFont &&
                LocalConfiguration.current.screenWidthDp < MIN_DISPLAY_DP_FOR_SET_HISTORY
            val baseStyle = MaterialTheme.typography.labelSmall
            val effectiveStyle = if (smallRoundLargeFont) {
                baseStyle.copy(
                    fontSize = baseStyle.fontSize * 0.8f,
                    lineHeight = baseStyle.lineHeight * 0.8f,
                )
            } else {
                baseStyle
            }
            Text(
                text = short,
                style = effectiveStyle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { contentDescription = text },
            )
        } else {
            Text(text = text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/**
 * The team name's type in the narrow tennis tiles.
 *
 * A tile is half a display wide, so at a large font scale the default
 * `titleSmall` is cut ("Northsi…"); it steps down instead. Both tennis
 * editors read this, so they cannot drift on it.
 */
@Composable
internal fun tennisNameStyle(): TextStyle? =
    if (LocalDensity.current.fontScale >= LARGE_FONT_SCALE) {
        MaterialTheme.typography.labelSmall
    } else {
        null
    }

@Composable
internal fun TeamScoreButton(
    teamName: String,
    score: Int,
    scoreLabel: String = score.toString(),
    container: Color,
    contentColor: Color,
    onIncrement: () -> Unit,
    onDecrement: () -> Unit,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    shape: Shape = MaterialTheme.shapes.large,
    verticalPadding: Dp = 10.dp,
    /**
     * Bottom content padding override. Compact tiles reserve space for the
     * clock/status band drawn over them; a layout that already reserves that
     * space below the tiles (the quick-tennis editor's button row plus its
     * own bottom padding) passes a smaller value so the reserve isn't paid
     * twice out of the same 227dp.
     */
    bottomPadding: Dp? = null,
    /**
     * The team name's type. A narrow tile (the tennis pair) needs a smaller
     * one at a large font scale, or the name is cut to "Northsi…".
     */
    nameStyle: TextStyle? = null,
) {
    val view = LocalView.current
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val motion = expressiveMotion()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.97f else 1f,
        animationSpec = if (motion == ExpressiveMotion.Reduced) snap() else spring(),
        label = "press",
    )

    // Holding state shared between the long-press (repeat loop) and a pointer
    // watcher that tracks when the finger actually lifts, so a held long-press
    // keeps decrementing at a steady pace until release.
    val scope = rememberCoroutineScope()
    val holding = remember { mutableStateOf(false) }

    // Flex-font registry drives the score's "roll" on each point: weight + width
    // swell briefly so the tile feels responsive, using M3 Expressive AnimatedText.
    // Sizes come from MaterialTheme typography (round-optimized flex fonts),
    // not hard-coded sp, so the score tracks the Expressive type system.
    //
    // On a small display at a large font scale the display sizes reach the
    // clock band at the bottom of the tile, so the numeral steps down a
    // grade: still the largest type that clears the band, which the
    // score-clear-of-chrome assertion in WearLargeFontTest measures.
    val compactScore = LocalDensity.current.fontScale >= LARGE_FONT_SCALE &&
        LocalConfiguration.current.screenHeightDp < MIN_DISPLAY_DP_FOR_SET_HISTORY
    val scoreStartSize = if (compactScore) {
        MaterialTheme.typography.titleSmall.fontSize
    } else {
        MaterialTheme.typography.displaySmall.fontSize
    }
    // titleSmall, not titleLarge/titleMedium: the compact layouts keep
    // visible action rows and the swipe-hint pill on a 227dp display, and
    // this grade is what pays for their height (measured by the sweep's
    // overlap checks). At a 2x font scale titleSmall still renders at an
    // effective 28sp.
    val scoreEndSize = if (compactScore) {
        MaterialTheme.typography.titleSmall.fontSize
    } else {
        MaterialTheme.typography.displayMedium.fontSize
    }
    val fontRegistry = rememberAnimatedTextFontRegistry(
        startFontVariationSettings = FontVariation.Settings(
            FontVariation.width(60f),
            FontVariation.weight(600),
        ),
        endFontVariationSettings = FontVariation.Settings(
            FontVariation.width(100f),
            FontVariation.weight(800),
        ),
        startFontSize = scoreStartSize,
        endFontSize = scoreEndSize,
    )
    val scoreAnim = remember { Animatable(0f) }
    LaunchedEffect(score, scoreLabel, motion) {
        scoreAnim.snapTo(0f)
        if (motion == ExpressiveMotion.Expressive) {
            scoreAnim.animateTo(1f)
            scoreAnim.animateTo(0f)
        }
    }
    Column(
        modifier = modifier
            .scale(scale)
            .fillMaxHeight()
            // M3 Expressive shape from the theme (round-optimized), not a
            // hard-coded corner radius.
            .clip(shape)
            .background(container)
            .combinedClickable(
                interactionSource = interactionSource,
                // Default ripple (Expressive touch response) alongside the
                // press-scale above.
                enabled = enabled,
                onClickLabel = "Add a point to $teamName",
                onLongClickLabel = "Remove a point from $teamName",
                onClick = {
                    view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                    onIncrement()
                },
                onLongClick = {
                    view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                    onDecrement()
                    // Keep decrementing while the finger stays down.
                    scope.launch {
                        while (holding.value) {
                            delay(REPEAT_DECREMENT_DELAY_MS)
                            onDecrement()
                            view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                        }
                    }
                },
            )
            .pointerInput(Unit) {
                // Observe down/up without consuming, so the repeat loop above
                // knows when the hold ends.
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    holding.value = true
                    try {
                        waitForUpOrCancellation()
                    } finally {
                        holding.value = false
                    }
                }
            }
            .semantics { contentDescription = "$teamName, $scoreLabel" }
            // Compact tiles carry a bottom band (offline status + clock)
            // drawn over them; the heavier bottom padding parks the
            // name+score stack clear of it instead of shrinking the type
            // a further grade.
            .padding(
                start = 6.dp,
                end = 6.dp,
                top = verticalPadding,
                bottom = bottomPadding ?: if (compactScore) 34.dp else verticalPadding,
            ),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        // One line, ellipsised — except in the compact layout, where the
        // stepped-down score leaves room for a second line: the tile is a
        // fixed full-screen control, so wrapping at full size breaks a long
        // name mid-word ("Northi/side") and pushed the score into the clock
        // band on the 227dp/2x goldens. The full name is also in this tile's
        // content description and on the roster screen, and at the default
        // font size ordinary team names fit the tile outright. In compact
        // the name steps down a further grade, so even "Team 1" fits
        // instead of ellipsising to "Tea…" (the ellipsis glyph alone eats a
        // third of the tile).
        val baseNameStyle = nameStyle ?: MaterialTheme.typography.titleSmall
        val effectiveNameStyle = if (compactScore) {
            baseNameStyle.copy(
                fontSize = baseNameStyle.fontSize * 0.65f,
                lineHeight = baseNameStyle.lineHeight * 0.65f,
            )
        } else {
            baseNameStyle
        }
        Text(
            text = teamName,
            style = effectiveNameStyle,
            color = contentColor,
            maxLines = if (compactScore) 2 else 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
        CompositionLocalProvider(LocalContentColor provides contentColor) {
            AnimatedText(
                text = scoreLabel,
                fontRegistry = fontRegistry,
                progressFraction = { scoreAnim.value },
                modifier = Modifier.semantics { contentDescription = scoreLabel },
            )
        }
    }
}

/**
 * The outline the game-progress ring traces: the device's own display shape.
 *
 * On a round watch that is a **perfect circle**, inscribed in [bounds] and
 * centred on it — a rounded rectangle whose corner radius happens to equal
 * half the short side only collapses into a circle when the canvas is square,
 * so a non-square canvas used to yield a stadium instead. On a square watch it
 * is the display's rectangle itself — intentionally sharp, since the square
 * score tiles are sharp too. The old hard-coded 28dp radius described no watch
 * that exists.
 *
 * [bounds] is the canvas the ring is drawn into, which is the full display.
 */
internal fun edgeProgressPath(
    bounds: Rect,
    isRound: Boolean,
): Path = Path().apply {
    if (isRound) {
        val radius = minOf(bounds.width, bounds.height) / 2f
        addOval(
            Rect(
                bounds.center.x - radius,
                bounds.center.y - radius,
                bounds.center.x + radius,
                bounds.center.y + radius,
            ),
        )
    } else {
        moveTo(bounds.left, bounds.top)
        lineTo(bounds.right, bounds.top)
        lineTo(bounds.right, bounds.bottom)
        lineTo(bounds.left, bounds.bottom)
        close()
    }
}

/** Game-progress indicator that hugs the screen edge, starting at 12 o'clock. */
@Composable
internal fun GameEdgeProgress(
    progress: Float,
    modifier: Modifier = Modifier,
    alarmFractions: List<Float> = emptyList(),
    nextAlarmFraction: Float? = null,
) {
    if (progress <= 0f) return

    val isRound = LocalConfiguration.current.isScreenRound
    val fillColor = MaterialTheme.colorScheme.primary
    val trackColor = MaterialTheme.colorScheme.surfaceContainer
    val tickColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f)
    // Ticks sit *inside* the ring, so the outer silhouette stays a clean
    // circle and the ring's own progress is never buried under them. The base
    // colour is deliberately quiet: with a one-minute alarm on a 60-minute
    // game there are 60 of them, and only the next one earns attention.
    val alarmTickColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
    val passedTickColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.22f)
    val nextAlarmTickColor = MaterialTheme.colorScheme.primary
    val tokens = expressiveTokens()
    val endColor = tokens.colorFor(ExpressiveSemanticRole.Warning)

    Canvas(modifier = modifier.fillMaxSize()) {
        val stroke = EDGE_PROGRESS_STROKE.toPx()
        val innerFrom = EDGE_PROGRESS_RING_INNER.toPx()
        val left = innerFrom
        val top = left
        val right = size.width - left
        val bottom = size.height - top
        val w = right - left
        val h = bottom - top
        val cx = left + w / 2f
        val cy = top + h / 2f
        val path = edgeProgressPath(
            Rect(left, top, right, bottom),
            isRound,
        )

        drawPath(path, trackColor, style = Stroke(width = stroke))

        val measure = PathMeasure().apply { setPath(path, false) }

        // Subtle reference dots (base ring). Alarm ticks render on top of these.
        val ticks = 12
        for (i in 0 until ticks) {
            drawCircle(tickColor, radius = 1.dp.toPx(), center = measure.getPosition(measure.length * i / ticks))
        }

        val center = Offset(cx, cy)
        // Room between the ring's inner edge and the canvas edge, so every mark
        // drawn inward stays clear of the bezel clip.
        val inwardFrom = innerFrom

        // End-of-game notch at full time.
        val endPos = measure.getPosition(measure.length)
        drawRadialTick(
            center = center, pos = endPos, color = endColor,
            from = inwardFrom, to = inwardFrom + 9.dp.toPx(), width = 3.dp.toPx(),
        )

        // Alarm ticks: hairlines reaching inward, next one emphasised, passed
        // ones dimmed. Deliberately thinner than the ring they mark, so 60 of
        // them read as a fine toothed ring rather than a caterpillar.
        val nextTickLength = EDGE_PROGRESS_NEXT_TICK.toPx()
        val tickLength = 4.dp.toPx()
        alarmFractions.forEach { f ->
            val pos = measure.getPosition(measure.length * f.coerceIn(0f, 1f))
            val isNext = f == nextAlarmFraction
            val color = when {
                isNext -> nextAlarmTickColor
                f < progress -> passedTickColor
                else -> alarmTickColor
            }
            drawRadialTick(
                center = center,
                pos = pos,
                color = color,
                from = inwardFrom,
                to = inwardFrom + if (isNext) nextTickLength else tickLength,
                width = if (isNext) 2.5.dp.toPx() else 1.5.dp.toPx(),
            )
        }

        val segment = Path()
        measure.getSegment(0f, measure.length * progress.coerceIn(0f, 1f), segment, true)
        drawPath(segment, fillColor, style = Stroke(width = stroke, cap = StrokeCap.Round))
    }
}

/**
 * A radial mark on the ring: a line from [from] to [to] pixels outwards from
 * [center] along the ray to [pos].
 *
 * [from] of `stroke / 2` is the ring's inner edge, so passing a larger [from]
 * starts the mark just inside the ring and [to] walks it inward — never back
 * out toward the bezel, where the round clip would cut it.
 */
private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawRadialTick(
    center: Offset,
    pos: Offset,
    color: Color,
    from: Float,
    to: Float,
    width: Float,
) {
    val dx = pos.x - center.x
    val dy = pos.y - center.y
    val norm = kotlin.math.sqrt(dx * dx + dy * dy)
    if (norm == 0f || to <= from) return
    val ux = dx / norm
    val uy = dy / norm
    // Positive offsets move *away* from the centre, so negating them walks in.
    val start = Offset(pos.x - ux * from, pos.y - uy * from)
    val end = Offset(pos.x - ux * to, pos.y - uy * to)
    drawLine(color, start, end, strokeWidth = width, cap = StrokeCap.Round)
}

/** Lightweight elapsed-time pill (m:ss). */
@Composable
internal fun GameClock(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .padding(horizontal = 10.dp, vertical = 2.dp),
    )
}
