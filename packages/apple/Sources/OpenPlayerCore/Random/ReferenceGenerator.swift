/// Reference test generator (§S1 "Reference test generator", Appendix C2; port of
/// packages/js/core/src/random/reference-generator.ts).
///
/// Seeding: x ← seed; for i in 0..3: x ← (x + 0x9E3779B9) mod 2³²; z ← x;
///   z ← ((z ⊕ (z ≫ 16)) × 0x85EBCA6B) mod 2³²; z ← ((z ⊕ (z ≫ 13)) × 0xC2B2AE35) mod 2³²;
///   s[i] ← z ⊕ (z ≫ 16); if all four words are 0, s[0] ← 1.
/// next() is xoshiro128**; rand() = (next() ≫ 8) / 2²⁴, a float in [0, 1) exact in float32 and float64.
/// UInt32 arithmetic with the wrapping operators equals Math.imul and `>>> 0` of the TypeScript reference.
@MainActor
public protocol RandomSource: AnyObject {
    /// A uniformly distributed float in [0, 1).
    func rand() -> Double
}

@MainActor
public final class ReferenceGenerator: RandomSource {
    private var s0: UInt32
    private var s1: UInt32
    private var s2: UInt32
    private var s3: UInt32

    /// Number of next() calls made so far (diagnostics only).
    public private(set) var draws = 0

    public nonisolated init(seed: UInt32) {
        var s = [UInt32](repeating: 0, count: 4)
        var x = seed
        for i in 0..<4 {
            x = x &+ 0x9E37_79B9
            var z = x
            z = (z ^ (z >> 16)) &* 0x85EB_CA6B
            z = (z ^ (z >> 13)) &* 0xC2B2_AE35
            s[i] = z ^ (z >> 16)
        }
        s0 = s[0]
        s1 = s[1]
        s2 = s[2]
        s3 = s[3]
        if (s0 | s1 | s2 | s3) == 0 { s0 = 1 }
    }

    private static func rotl(_ x: UInt32, _ k: UInt32) -> UInt32 { (x << k) | (x >> (32 - k)) }

    /// xoshiro128** step: an unsigned 32-bit integer.
    public func next() -> UInt32 {
        let r = Self.rotl(s1 &* 5, 7) &* 9
        let t = s1 << 9
        s2 ^= s0
        s3 ^= s1
        s1 ^= s2
        s0 ^= s3
        s2 ^= t
        s3 = Self.rotl(s3, 11)
        draws += 1
        return r
    }

    /// (next() ≫ 8) / 2²⁴: a float in [0, 1).
    public func rand() -> Double { Double(next() >> 8) / 16_777_216 }

    /// The internal state words (tests and diagnostics).
    public func state() -> [UInt32] { [s0, s1, s2, s3] }
}

/// Production source: 24 CSPRNG bits per draw, same range as rand().
@MainActor
public final class CsprngRandom: RandomSource {
    private let randomBytes: @MainActor (Int) -> [UInt8]
    public init(_ randomBytes: @escaping @MainActor (Int) -> [UInt8]) { self.randomBytes = randomBytes }

    public func rand() -> Double {
        let b = randomBytes(3)
        return Double(Int(b[0]) << 16 | Int(b[1]) << 8 | Int(b[2])) / 16_777_216
    }
}

/// Records every draw so tests and proofs can show which values were consumed.
@MainActor
public final class RecordingRandom: RandomSource {
    private let inner: RandomSource
    public private(set) var drawn: [Double] = []
    public init(_ inner: RandomSource) { self.inner = inner }

    public func rand() -> Double {
        let v = inner.rand()
        drawn.append(v)
        return v
    }
}
