package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.TeamMember
import dev.convocados.ui.screen.event.Formation
import dev.convocados.ui.screen.event.FormationSlot
import dev.convocados.ui.screen.event.applyFormationLayout
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * The pitch laid out by LINES, so markers never overlap. A port of the layout half of `TeamField.tsx` (web commit
 * 90b7fdd1): each half is its formation's lines (goalkeeper, defence, midfield, attack), each line a row of
 * equal-width markers that wraps into balanced rows on a narrow screen. Nothing is positioned by a percentage of the
 * half, so a half with eight names cannot stack them on each other or on the halfway line; the pitch grows with its
 * content.
 *
 * Pure geometry in dp. The composable places every marker at exactly the rectangle computed here, so
 * `PitchLayoutTest` (no two marker rectangles intersect, at 320 and 390 dp) is a statement about what is drawn.
 */
object PitchMetrics {
    /** A marker is never narrower than this or wider than [MARKER_MAX]; the gap between neighbours is fixed. */
    const val MARKER_MIN = 76f
    const val MARKER_MAX = 128f
    const val GAP = 6f

    /** Space between two lines of a half, and between a half's header and its first line. */
    const val LINE_GAP = GAP + 2f

    /** Pitch border (2) + pitch padding (6). */
    const val PITCH_PADDING = 8f

    /** Padding inside a half. */
    const val HALF_PADDING = 8f

    /** Pitch border + padding + half padding, on each side: the width a line does not get. */
    const val SIDE_INSET = 2 * (PITCH_PADDING + HALF_PADDING)

    /** A half's header: the team's name and its count. Tall enough for a thumb, like every row. */
    const val HEADER_HEIGHT = 44f

    /** The halfway line and the centre circle between the two halves. */
    const val HALFWAY_HEIGHT = 52f
    const val PITCH_MAX_WIDTH = 600f

    /** What a marker's text needs, in sp at a font scale of 1: two lines of name, then one line for a rating or position. */
    private const val NAME_LINES = 2
    private const val NAME_LINE_SP = 22.4f
    private const val SUBLINE_SP = 24f
    private const val MARKER_PADDING = 8f
    const val MARKER_MIN_HEIGHT = 44f

    /**
     * A marker's height. Its text scales with the user's font size, so the box does too; the name is held to
     * [NAME_LINES] lines, so the height is a number and not a hope.
     */
    fun markerHeight(fontScale: Float, hasSubline: Boolean): Float =
        max(MARKER_MIN_HEIGHT, ((NAME_LINES * NAME_LINE_SP + (if (hasSubline) SUBLINE_SP else 0f)) + MARKER_PADDING) * fontScale)

    const val MAX_NAME_LINES = NAME_LINES
}

data class PitchRect(val left: Float, val top: Float, val width: Float, val height: Float) {
    val right: Float get() = left + width
    val bottom: Float get() = top + height
    val centerY: Float get() = top + height / 2f

    /** Rectangles that only touch along an edge do not intersect. */
    fun intersects(other: PitchRect): Boolean =
        left < other.right && other.left < right && top < other.bottom && other.top < bottom
}

/** One place on the pitch: a formation slot (empty or taken), or a member the formation has no room for. */
data class PitchSpot(val key: String, val slot: Int?, val member: TeamMember?)

data class PitchHalfInput(
    val teamIndex: Int,
    val label: String,
    val formation: Formation,
    val members: List<TeamMember>,
)

data class PitchMarkerBox(val teamIndex: Int, val spot: PitchSpot, val rect: PitchRect)

data class PitchHeaderBox(val teamIndex: Int, val rect: PitchRect)

data class PitchGeometry(
    val width: Float,
    val height: Float,
    val markers: List<PitchMarkerBox>,
    val headers: List<PitchHeaderBox>,
    val halfway: PitchRect?,
    val halves: List<PitchRect>,
    val markerHeight: Float,
) {
    /** Which team a marker dropped with its centre at [centerY] lands on: above the halfway line is the first team. */
    fun teamAt(centerY: Float): Int = if (halfway == null || centerY < halfway.centerY) 0 else 1
}

/** The slots of a formation grouped into lines (goalkeeper line first), by the depth they share. */
fun linesOfSlots(slots: List<FormationSlot>): List<List<Int>> {
    val lines = mutableListOf<MutableList<Int>>()
    var depth: Float? = null
    slots.forEachIndexed { index, slot ->
        val d = depth
        if (d == null || kotlin.math.abs(slot.x - d) > 1e-6f) {
            lines += mutableListOf<Int>()
            depth = slot.x
        }
        lines.last() += index
    }
    return lines
}

/**
 * How many markers share a line's row. They fill the width in equal columns and, when they do not fit, wrap into
 * balanced rows (five become 3 + 2, never 4 + 1), so no marker is squeezed over its neighbour.
 */
fun columnsFor(count: Int, widthDp: Float): Int {
    if (count <= 0) return 1
    val fits = max(1, floor((widthDp + PitchMetrics.GAP) / (PitchMetrics.MARKER_MIN + PitchMetrics.GAP)).toInt())
    val perRow = min(count, fits)
    val rows = ceil(count.toDouble() / perRow).toInt()
    return ceil(count.toDouble() / rows).toInt()
}

/**
 * The spots of one half, line by line, goalkeeper line first. An open slot is only worth drawing for someone who can
 * fill it; a member the formation has no room for joins the front line rather than a label of their own.
 */
fun spotLines(half: PitchHalfInput, canEdit: Boolean): List<List<PitchSpot>> {
    val slots = half.formation.slots
    val layout = applyFormationLayout(half.members, slots.size)
    val placed = layout.placed.associate { it.slot to it.member }
    val lines = linesOfSlots(slots).map { group ->
        group.map { slot -> PitchSpot("slot-$slot", slot, placed[slot]) }.filter { it.member != null || canEdit }
    }.toMutableList()
    val frontIndex = lines.indexOfLast { it.isNotEmpty() }.let { if (it >= 0) it else lines.lastIndex }
    if (frontIndex >= 0) {
        lines[frontIndex] = lines[frontIndex] + layout.unplaced.map { PitchSpot("extra-${it.name}", null, it) }
    }
    return lines.filter { it.isNotEmpty() }
}

/**
 * Lay the two halves out in a pitch [pitchWidth] dp wide. The first team defends the top goal and attacks down, the
 * second the bottom goal and attacks up, so the two meet at the halfway line: its lines run goalkeeper-last.
 */
fun layoutPitch(halves: List<PitchHalfInput>, pitchWidth: Float, fontScale: Float, canEdit: Boolean, hasSubline: Boolean): PitchGeometry {
    val m = PitchMetrics
    val width = min(pitchWidth, m.PITCH_MAX_WIDTH)
    val lineWidth = max(m.MARKER_MIN, width - m.SIDE_INSET)
    val markerHeight = m.markerHeight(fontScale, hasSubline)
    val markers = mutableListOf<PitchMarkerBox>()
    val headers = mutableListOf<PitchHeaderBox>()
    val halfRects = mutableListOf<PitchRect>()
    var halfway: PitchRect? = null
    var y = m.PITCH_PADDING

    halves.forEachIndexed { index, half ->
        val attacksUp = half.teamIndex == 1
        val top = y
        val contentLeft = m.PITCH_PADDING + m.HALF_PADDING
        var cursor = top + m.HALF_PADDING
        val lines = spotLines(half, canEdit).let { if (attacksUp) it.reversed() else it }

        // A half is the header and its lines, in this order from the top; the second team's header closes it at the bottom.
        val headerTop: Float
        if (!attacksUp) {
            headerTop = cursor
            cursor += m.HEADER_HEIGHT + m.LINE_GAP
        } else {
            headerTop = -1f
        }
        lines.forEachIndexed { lineIndex, line ->
            val columns = columnsFor(line.size, lineWidth)
            val markerWidth = min(m.MARKER_MAX, (lineWidth - (columns - 1) * m.GAP) / columns)
            val rows = line.chunked(columns)
            // Rows of one line are the goalkeeper-side first for the first team; reversed for the second so the
            // line keeps its order away from the halfway line.
            rows.forEachIndexed { rowIndex, row ->
                val rowWidth = row.size * markerWidth + (row.size - 1) * m.GAP
                var x = contentLeft + (lineWidth - rowWidth) / 2f
                row.forEach { spot ->
                    markers += PitchMarkerBox(half.teamIndex, spot, PitchRect(x, cursor, markerWidth, markerHeight))
                    x += markerWidth + m.GAP
                }
                cursor += markerHeight
                if (rowIndex < rows.lastIndex) cursor += m.GAP
            }
            if (lineIndex < lines.lastIndex) cursor += m.LINE_GAP
        }
        if (attacksUp) {
            if (lines.isNotEmpty()) cursor += m.LINE_GAP
            headers += PitchHeaderBox(half.teamIndex, PitchRect(contentLeft, cursor, lineWidth, m.HEADER_HEIGHT))
            cursor += m.HEADER_HEIGHT
        } else {
            headers += PitchHeaderBox(half.teamIndex, PitchRect(contentLeft, headerTop, lineWidth, m.HEADER_HEIGHT))
        }
        cursor += m.HALF_PADDING
        halfRects += PitchRect(m.PITCH_PADDING, top, width - 2 * m.PITCH_PADDING, cursor - top)
        y = cursor
        if (index < halves.lastIndex) {
            halfway = PitchRect(m.PITCH_PADDING, y, width - 2 * m.PITCH_PADDING, m.HALFWAY_HEIGHT)
            y += m.HALFWAY_HEIGHT
        }
    }
    return PitchGeometry(width, y + m.PITCH_PADDING, markers, headers, halfway, halfRects, markerHeight)
}
