package dev.openplayer.core

import dev.openplayer.core.random.RecordingRandom
import dev.openplayer.core.random.ReferenceGenerator
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertDoesNotThrow
import org.junit.jupiter.api.assertThrows

/** Reference test generator (§S1): mirrors packages/js/core/test/random.test.ts. */
class RandomTest {
    @Test
    fun `produces the S1 check values for seed 42 - next`() {
        val g = ReferenceGenerator(42)
        assertEquals(0xA91E1CACL, g.next())
        assertEquals(0x207B36E9L, g.next())
        assertEquals(0x1C987FFAL, g.next())
    }

    @Test
    fun `produces the S1 check values for seed 42 - rand`() {
        val g = ReferenceGenerator(42)
        assertEquals(0.6606156826019287, g.rand())
        assertEquals(0.12688004970550537, g.rand())
        assertEquals(0.11170190572738647, g.rand())
    }

    @Test
    fun `rand equals next ushr 8 over 2^24 exactly and is exact in float32`() {
        val a = ReferenceGenerator(7)
        val b = ReferenceGenerator(7)
        repeat(1000) {
            val r = a.rand()
            assertEquals((b.next() ushr 8).toDouble() / 16777216.0, r)
            assertTrue(r >= 0 && r < 1)
            assertEquals(r, r.toFloat().toDouble())
        }
    }

    @Test
    fun `seeds the state with the splitmix-style finaliser for seed 0`() {
        fun mix(x: Long): Long {
            var z = x.toInt()
            z = (z xor (z ushr 16)) * 0x85EBCA6B.toInt()
            z = (z xor (z ushr 13)) * 0xC2B2AE35.toInt()
            return (z xor (z ushr 16)).toLong() and 0xFFFFFFFFL
        }
        val x1 = 0x9E3779B9L
        val x2 = (x1 + 0x9E3779B9L) and 0xFFFFFFFFL
        val x3 = (x2 + 0x9E3779B9L) and 0xFFFFFFFFL
        val x4 = (x3 + 0x9E3779B9L) and 0xFFFFFFFFL
        assertEquals(listOf(mix(x1), mix(x2), mix(x3), mix(x4)), ReferenceGenerator(0).state())
    }

    @Test
    fun `is deterministic per seed and differs between seeds`() {
        fun seq(s: Long) = ReferenceGenerator(s).let { g -> List(8) { g.next() } }
        assertEquals(seq(123), seq(123))
        assertNotEquals(seq(123), seq(124))
    }

    @Test
    fun `accepts the full uint32 range and rejects anything else`() {
        assertDoesNotThrow { ReferenceGenerator(0xFFFFFFFFL) }
        assertThrows<IllegalArgumentException> { ReferenceGenerator(-1) }
        assertThrows<IllegalArgumentException> { ReferenceGenerator(1L shl 32) }
    }

    @Test
    fun `RecordingRandom records draws in order`() {
        val r = RecordingRandom(ReferenceGenerator(42))
        r.rand()
        r.rand()
        assertEquals(listOf(0.6606156826019287, 0.12688004970550537), r.drawn)
    }
}
