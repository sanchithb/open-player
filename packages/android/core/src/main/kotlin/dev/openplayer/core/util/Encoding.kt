package dev.openplayer.core.util

import java.security.MessageDigest

/** Byte and text encodings used by the spec (port of packages/js/core/src/util/encoding.ts). */
public object Encoding {
    /** UTF-8 of a string; lone surrogates become U+FFFD (as WHATWG TextEncoder and the TS core do). */
    public fun utf8(text: String): ByteArray {
        val out = java.io.ByteArrayOutputStream(text.length)
        var i = 0
        while (i < text.length) {
            var cp = text[i].code
            if (cp in 0xD800..0xDBFF) {
                val next = if (i + 1 < text.length) text[i + 1].code else 0
                if (next in 0xDC00..0xDFFF) {
                    cp = 0x10000 + ((cp - 0xD800) shl 10) + (next - 0xDC00)
                    i++
                } else cp = 0xFFFD
            } else if (cp in 0xDC00..0xDFFF) cp = 0xFFFD
            when {
                cp < 0x80 -> out.write(cp)
                cp < 0x800 -> { out.write(0xC0 or (cp shr 6)); out.write(0x80 or (cp and 0x3F)) }
                cp < 0x10000 -> { out.write(0xE0 or (cp shr 12)); out.write(0x80 or ((cp shr 6) and 0x3F)); out.write(0x80 or (cp and 0x3F)) }
                else -> {
                    out.write(0xF0 or (cp shr 18)); out.write(0x80 or ((cp shr 12) and 0x3F))
                    out.write(0x80 or ((cp shr 6) and 0x3F)); out.write(0x80 or (cp and 0x3F))
                }
            }
            i++
        }
        return out.toByteArray()
    }

    /** Number of Unicode code points (fixed text metrics count code points, §S19.2). */
    public fun codePointLength(text: String): Int = text.codePointCount(0, text.length)

    /** The code points of a string as strings (JavaScript `[...s]`). */
    public fun codePoints(text: String): List<String> {
        val out = ArrayList<String>(text.length)
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            val n = Character.charCount(cp)
            out.add(text.substring(i, i + n))
            i += n
        }
        return out
    }

    private const val HEX = "0123456789abcdef"

    /** Lower-case hexadecimal (§S4.5 |sha256). */
    public fun hex(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            sb.append(HEX[v shr 4]).append(HEX[v and 15])
        }
        return sb.toString()
    }

    public fun fromHex(hex: String): ByteArray {
        require(hex.length % 2 == 0 && hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) { "invalid hex" }
        return ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    }

    private const val B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

    /** RFC 4648 §6 base32, upper case, without padding (device.idShort, §S4.5; support codes, §S13.1). */
    public fun base32(bytes: ByteArray): String {
        val sb = StringBuilder()
        var buffer = 0
        var bits = 0
        for (b in bytes) {
            buffer = (buffer shl 8) or (b.toInt() and 0xFF)
            bits += 8
            while (bits >= 5) {
                sb.append(B32[(buffer ushr (bits - 5)) and 31])
                bits -= 5
            }
            buffer = buffer and ((1 shl bits) - 1)
        }
        if (bits > 0) sb.append(B32[(buffer shl (5 - bits)) and 31])
        return sb.toString()
    }

    private const val B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

    /** RFC 4648 §4 base64 with padding. */
    public fun base64(bytes: ByteArray): String {
        val sb = StringBuilder()
        var i = 0
        while (i < bytes.size) {
            val b0 = bytes[i].toInt() and 0xFF
            val b1 = if (i + 1 < bytes.size) bytes[i + 1].toInt() and 0xFF else 0
            val b2 = if (i + 2 < bytes.size) bytes[i + 2].toInt() and 0xFF else 0
            val n = (b0 shl 16) or (b1 shl 8) or b2
            sb.append(B64[(n shr 18) and 63]).append(B64[(n shr 12) and 63])
            sb.append(if (i + 1 < bytes.size) B64[(n shr 6) and 63] else '=')
            sb.append(if (i + 2 < bytes.size) B64[n and 63] else '=')
            i += 3
        }
        return sb.toString()
    }

    /** RFC 4648 §5 base64url without padding (§S4.5 |base64url). */
    public fun base64url(bytes: ByteArray): String =
        base64(bytes).replace('+', '-').replace('/', '_').trimEnd('=')

    /** Decodes base64 or base64url, with or without padding. */
    public fun base64Decode(text: String): ByteArray {
        val clean = text.replace('-', '+').replace('_', '/').trimEnd('=')
        require(clean.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '+' || it == '/' }) { "invalid base64" }
        val out = java.io.ByteArrayOutputStream()
        var buffer = 0
        var bits = 0
        for (c in clean) {
            buffer = (buffer shl 6) or B64.indexOf(c)
            bits += 6
            if (bits >= 8) {
                out.write((buffer ushr (bits - 8)) and 0xFF)
                bits -= 8
            }
            buffer = buffer and ((1 shl bits) - 1)
        }
        return out.toByteArray()
    }

    /**
     * Percent-encodes a string as a URI component (§S4.5): RFC 3986 unreserved characters (A–Z a–z 0–9 - . _ ~)
     * are kept, every other UTF-8 byte becomes %XX with upper-case hex (unlike encodeURIComponent, ! ' ( ) * too).
     */
    public fun encodeUriComponentStrict(text: String): String {
        val sb = StringBuilder()
        for (byte in utf8(text)) {
            val b = byte.toInt() and 0xFF
            val unreserved = b in 0x41..0x5A || b in 0x61..0x7A || b in 0x30..0x39 || b == 0x2D || b == 0x2E || b == 0x5F || b == 0x7E
            if (unreserved) sb.append(b.toChar())
            else sb.append('%').append(HEX[b shr 4].uppercaseChar()).append(HEX[b and 15].uppercaseChar())
        }
        return sb.toString()
    }

    /** decodeURIComponent: %XX sequences decoded as UTF-8, '+' kept. */
    public fun decodeUriComponent(text: String): String {
        if (!text.contains('%')) return text
        val out = java.io.ByteArrayOutputStream()
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (c == '%' && i + 2 < text.length) {
                out.write(text.substring(i + 1, i + 3).toInt(16))
                i += 3
            } else {
                out.write(utf8(c.toString()))
                i++
            }
        }
        return out.toByteArray().toString(Charsets.UTF_8)
    }

    /** True when the bytes are valid UTF-8 that round-trips through a string. */
    public fun isValidUtf8(bytes: ByteArray): Boolean {
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
        return try {
            decoder.decode(java.nio.ByteBuffer.wrap(bytes))
            true
        } catch (_: java.nio.charset.CharacterCodingException) {
            false
        }
    }
}

/** SHA-256 (java.security) and the stable buckets of §S1 (port of util/stable-bucket.ts). */
public object Digest {
    public fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    public fun sha256(text: String): ByteArray = sha256(Encoding.utf8(text))

    /** Lower-case hex SHA-256 of the UTF-8 bytes of `text` (§S4.5 |sha256). */
    public fun sha256Hex(text: String): String = Encoding.hex(sha256(text))

    /** The unsigned big-endian 32-bit integer formed by the first four digest bytes. */
    public fun bucketWord(digest: ByteArray): Long {
        require(digest.size >= 4) { "digest shorter than 4 bytes" }
        return ((digest[0].toLong() and 0xFF) shl 24) or ((digest[1].toLong() and 0xFF) shl 16) or
            ((digest[2].toLong() and 0xFF) shl 8) or (digest[3].toLong() and 0xFF)
    }

    /** b mod 100 for the key: a value in 0..99 (§S1 stable buckets). */
    public fun bucketOf(key: String): Int = (bucketWord(sha256(key)) % 100).toInt()

    /** True when the key falls inside a `percent` rollout (0 never, 100 always). */
    public fun inBucket(key: String, percent: Double): Boolean {
        if (percent >= 100) return true
        if (percent <= 0) return false
        return bucketOf(key) < percent
    }

    /** device.idShort: the first 12 characters of base32(sha256(id)) (§S4.5). */
    public fun deviceIdShort(deviceId: String): String = Encoding.base32(sha256(deviceId)).substring(0, 12)

    /** Support-code suffix (§S13.1): first 4 base32 characters of SHA-256 of the lower-case id. */
    public fun supportSuffix(id: String): String = Encoding.base32(sha256(id.lowercase())).substring(0, 4)
}
