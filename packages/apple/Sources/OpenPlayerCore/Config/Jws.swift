import Foundation

/// Detached JWS verification for remote configuration (§S4.3; port of packages/js/core/src/config/jws.ts): compact
/// serialisation with a detached, unencoded payload (RFC 7515 Appendix F, RFC 7797 `"b64": false, "crit": ["b64"]`)
/// over the exact response bytes; `alg` EdDSA (Ed25519) or ES256; `kid` in security.trustedKeys and not in
/// security.revokedKids. The signature check itself is ``CryptoService/verify(_:_:_:_:)``.
///
/// Rules made exact (as in the TS module): a header with b64 true (or absent) signs BASE64URL(payload) as RFC 7515
/// does; a header with b64 false must list "b64" in crit (RFC 7797 §6), otherwise the JWS is rejected. Keys are matched
/// by `kid` (the member `kid`, else `id`, of a trusted key).
public enum Jws {
    public struct Parsed: Sendable {
        public let header: JSONObject
        public let protectedB64: String
        public let signature: [UInt8]
    }

    /// missing, malformed, alg, crit, unknown-kid, revoked-kid, bad-signature, unsupported.
    public struct Verification: Sendable {
        public let ok: Bool
        public var kid: String?
        public var reason: String?
    }

    /// Parses `<protected>..<signature>` (detached); nil when malformed.
    public static func parseDetached(_ compact: String) -> Parsed? {
        let parts = compact.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, parts[1].isEmpty, !parts[0].isEmpty, !parts[2].isEmpty else { return nil }
        guard let headerBytes = try? Encoding.base64Decode(parts[0]), let header = (try? JSONParser.parse(headerBytes))?.objectValue,
              let sig = try? Encoding.base64Decode(parts[2]) else { return nil }
        return Parsed(header: header, protectedB64: parts[0], signature: sig)
    }

    /// JWS signing input for a detached payload.
    public static func signingInput(_ protectedB64: String, _ payload: [UInt8], _ b64: Bool) -> [UInt8] {
        Encoding.utf8(protectedB64 + ".") + (b64 ? Encoding.utf8(Encoding.base64url(payload)) : payload)
    }

    @MainActor
    public static func verifyDetached(_ compact: String?, _ payload: [UInt8], _ trustedKeys: [JSON], _ revokedKids: [JSON], _ crypto: CryptoService) async -> Verification {
        guard let compact, !compact.isEmpty else { return Verification(ok: false, reason: "missing") }
        guard let jws = parseDetached(compact) else { return Verification(ok: false, reason: "malformed") }
        let header = jws.header
        let alg = header["alg"]?.stringValue
        guard let alg, alg == "EdDSA" || alg == "ES256" else { return Verification(ok: false, reason: "alg") }
        let b64 = header["b64"]?.boolValue != false
        if !b64 && !(header["crit"]?.arrayValue?.contains { $0.stringValue == "b64" } ?? false) { return Verification(ok: false, reason: "crit") }
        guard let kid = header["kid"]?.stringValue, !kid.isEmpty else { return Verification(ok: false, reason: "unknown-kid") }
        if revokedKids.contains(where: { $0.stringValue == kid }) { return Verification(ok: false, kid: kid, reason: "revoked-kid") }
        guard let key = trustedKeys.first(where: { k in
            guard let o = k.objectValue else { return false }
            return o["kid"]?.stringValue == kid || (o["kid"] == nil && o["id"]?.stringValue == kid)
        })?.objectValue else { return Verification(ok: false, kid: kid, reason: "unknown-kid") }
        let crv = key["crv"]?.stringValue ?? ""
        let jwk = PublicJwk(kty: key["kty"]?.stringValue ?? (crv == "P-256" ? "EC" : "OKP"), crv: crv, x: key["x"]?.stringValue ?? "", y: key["y"]?.stringValue)
        do {
            let ok = try await crypto.verify(alg, jwk, signingInput(jws.protectedB64, payload, b64), jws.signature)
            return ok ? Verification(ok: true, kid: kid) : Verification(ok: false, kid: kid, reason: "bad-signature")
        } catch {
            return Verification(ok: false, kid: kid, reason: "unsupported")
        }
    }

    /// `security.trustedKeys` / `security.revokedKids` of a configuration document.
    public static func elements(_ doc: JSONObject, _ key: String) -> [JSON] { doc[key]?.arrayValue ?? [] }
}
