package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.height
import com.getinfinitary.kit.PhoneCardRequest
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneReach
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.StandInComputer.Companion.json
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Issue #3480: while the home holds a reply for a computer out of reach, the card names that computer wherever the phone
 * shows its thread - whole on its face, and on the sheet over a task's browser until the hold is gone.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class HeldReplyWaitTest : PhoneScreenFixture() {
    private val reply = "Keep the north entrance marked."
    private val cards = MergeCardFixture.cardsWith(MergeCardFixture.card + ("awaiting" to "answer"))
    private val reached = mapOf("state" to "active", "reason" to "turn")

    private fun held(name: String) =
        reached + ("replyHeldOnComputer" to mapOf("name" to name, "cardIds" to listOf(MergeCardFixture.CARD_ID)))

    private fun board(seq: Int, posture: Map<String, Any?>): JsonElement =
        json(mapOf("seq" to seq, "tasks" to listOf(MergeCardFixture.task + ("workPosture" to posture)), "projects" to emptyList<Any>()))

    private fun computer(posture: Map<String, Any?>) = StandInComputer(mapOf(
        PhoneRequest.`board`.raw to board(1, posture),
        PhoneRequest.`detail`.raw to json(MergeCardFixture.detail),
        PhoneCardRequest.`thread`.raw to json(mapOf("cardId" to MergeCardFixture.CARD_ID, "messages" to listOf(
            mapOf("who" to "captain", "text" to reply, "at" to 1_764_500_060_000L),
        ))),
    ))

    private fun shows(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    @Test fun theCardOverTheBrowserNamesTheComputerAHeldReplyWaitsFor() {
        val computer = computer(held("Mac mini"))
        val session = PhoneSession(mac, { computer }, scope, "1.0.0")
        compose.setContent {
            PhoneLook(dark = false) { PhoneBrowserScreen(PhoneBrowserOpening(MergeCardFixture.TASK_ID, MergeCardFixture.CARD_ID), session) {} }
        }
        session.start()
        until { computer.sent.isNotEmpty() }
        computer.welcome(seq = 0, catchUp = "reload")
        until { computer.answer(cards); session.reach.value == PhoneReach.InReach && shows("browser-card") }

        compose.onNodeWithTag("browser-card").performClick()
        until { computer.answer(cards); compose.onAllNodesWithText(reply).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("thread-computer-wait").assertTextEquals(PhoneMessages.`cardThreadWaitComputer`(computer = "Mac mini"))

        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:tasks", "payload" to board(2, reached))
        until { computer.answer(cards); !shows("thread-computer-wait") }
        compose.onNodeWithText(reply).assertExists()
    }

    @Test @Config(qualifiers = "+de") fun theCardsFaceGivesTheLineEveryRowItNeeds() {
        val names = listOf("Mac mini", "Studio MacBook Pro im Arbeitszimmer")
        val computer = computer(held(names[0]))
        inReach(computer, cards = cards)
        fun rows(name: String): Dp {
            val says = PhoneMessages.`cardThreadWaitComputer`(computer = name)
            until { computer.answer(cards); compose.onAllNodes(hasTestTag("thread-cue") and hasStateDescription(says)).fetchSemanticsNodes().isNotEmpty() }
            return compose.onNodeWithTag("thread-cue").getBoundsInRoot().height
        }
        val short = rows(names[0])
        computer.frame("t" to "push", "seq" to 1, "channel" to "inf:tasks", "payload" to board(2, held(names[1])))
        val long = rows(names[1])
        picture("held-reply-face-german")
        assertTrue("$long for the longer name, $short for the shorter", long > short)
    }
}
