#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import Foundation

/// ``CryptoService`` on CryptoKit (Apple platforms) or swift-crypto (Linux, Windows; the same API): SHA-256, the
/// system CSPRNG, Ed25519 and ES256 (P-256 with the raw 64-byte R‖S signature of RFC 7518 §3.4).
@MainActor
public final class SystemCrypto: CryptoService {
    public nonisolated init() {}

    public func sha256(_ data: [UInt8]) async -> [UInt8] { Digest.sha256(data) }

    public func randomBytes(_ n: Int) -> [UInt8] { Ids.randomBytes(n) }

    public struct UnsupportedAlgorithm: Error, CustomStringConvertible {
        public let description: String
    }

    public func verify(_ alg: String, _ key: PublicJwk, _ data: [UInt8], _ signature: [UInt8]) async throws -> Bool {
        switch alg {
        case "EdDSA":
            guard key.kty == "OKP", key.crv == "Ed25519", let raw = try? Encoding.base64Decode(key.x), raw.count == 32 else { return false }
            guard let pub = try? Curve25519.Signing.PublicKey(rawRepresentation: raw) else { return false }
            return pub.isValidSignature(Data(signature), for: Data(data))
        case "ES256":
            guard key.kty == "EC", key.crv == "P-256", let yText = key.y, signature.count == 64,
                  let x = try? Encoding.base64Decode(key.x), let y = try? Encoding.base64Decode(yText), x.count == 32, y.count == 32 else { return false }
            guard let pub = try? P256.Signing.PublicKey(x963Representation: Data([4] + x + y)),
                  let sig = try? P256.Signing.ECDSASignature(rawRepresentation: Data(signature)) else { return false }
            return pub.isValidSignature(sig, for: Data(data))
        default:
            throw UnsupportedAlgorithm(description: "unsupported JWS algorithm \(alg)")
        }
    }
}
