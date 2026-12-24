package dev.openplayer.core.random

/**
 * Reference test generator (§S1 "Reference test generator", Appendix C2; port of
 * packages/js/core/src/random/reference-generator.ts).
 *
 * Seeding: x ← seed; for i in 0..3: x ← (x + 0x9E3779B9) mod 2³²; z ← x;
 *   z ← ((z ⊕ (z ≫ 16)) × 0x85EBCA6B) mod 2³²; z ← ((z ⊕ (z ≫ 13)) × 0xC2B2AE35) mod 2³²;
 *   s[i] ← z ⊕ (z ≫ 16); if all four words are 0, s[0] ← 1.
 * next() is xoshiro128**; rand() = (next() ≫ 8) / 2²⁴, a float in [0, 1) exact in float32 and float64.
 *
 * Kotlin Int arithmetic is 32-bit two's complement, so `*`, `+`, `shl` wrap mod 2³² exactly like Math.imul and
 * `>>> 0` in the TypeScript reference; `ushr` is the logical shift ≫.
 */
public fun interface RandomSource {
    /** A uniformly distributed float in [0, 1). */
    public fun rand(): Double
}

public class ReferenceGenerator(seed: Long) : RandomSource {
    private var s0: Int
    private var s1: Int
    private var s2: Int
    private var s3: Int

    /** Number of next() calls made so far (diagnostics only). */
    public var draws: Long = 0
        private set

    init {
        require(seed in 0L..0xFFFFFFFFL) { "seed must be an unsigned 32-bit integer, got $seed" }
        val s = IntArray(4)
        var x = seed.toInt()
        for (i in 0 until 4) {
            x += 0x9E3779B9.toInt()
            var z = x
            z = (z xor (z ushr 16)) * 0x85EBCA6B.toInt()
            z = (z xor (z ushr 13)) * 0xC2B2AE35.toInt()
            s[i] = z xor (z ushr 16)
        }
        s0 = s[0]; s1 = s[1]; s2 = s[2]; s3 = s[3]
        if ((s0 or s1 or s2 or s3) == 0) s0 = 1
    }

    /** xoshiro128** step: an unsigned 32-bit integer (as a Long in 0..2³²−1). */
    public fun next(): Long {
        val r = Integer.rotateLeft(s1 * 5, 7) * 9
        val t = s1 shl 9
        s2 = s2 xor s0
        s3 = s3 xor s1
        s1 = s1 xor s2
        s0 = s0 xor s3
        s2 = s2 xor t
        s3 = Integer.rotateLeft(s3, 11)
        draws++
        return r.toLong() and 0xFFFFFFFFL
    }

    /** (next() ≫ 8) / 2²⁴: a float in [0, 1). */
    override fun rand(): Double = (next() ushr 8).toDouble() / 16777216.0

    /** The internal state words as unsigned values (tests and diagnostics). */
    public fun state(): List<Long> = listOf(s0, s1, s2, s3).map { it.toLong() and 0xFFFFFFFFL }
}

/** Production source: 24 CSPRNG bits per draw, same range as rand(). */
public class CsprngRandom(private val randomBytes: (Int) -> ByteArray) : RandomSource {
    override fun rand(): Double {
        val b = randomBytes(3)
        return (((b[0].toInt() and 0xFF) shl 16) or ((b[1].toInt() and 0xFF) shl 8) or (b[2].toInt() and 0xFF)).toDouble() / 16777216.0
    }
}

/** Records every draw so tests and proofs can show which values were consumed. */
public class RecordingRandom(private val inner: RandomSource) : RandomSource {
    public val drawn: MutableList<Double> = mutableListOf()

    override fun rand(): Double = inner.rand().also { drawn.add(it) }
}
