import XCTest
@testable import OpenPlayerCore

/// JSON, ECMAScript numbers, JCS and the encodings (§S1, §S4.5): the values the TypeScript reference produces.
final class JSONTests: XCTestCase {
    func testJsNumberSpellings() {
        let cases: [(Double, String)] = [
            (0, "0"), (-0.0, "0"), (1920, "1920"), (596.48, "596.48"), (0.1, "0.1"), (-2.5, "-2.5"), (1e21, "1e+21"), (1e20, "100000000000000000000"),
            (1.5e-7, "1.5e-7"), (0.000001, "0.000001"), (1e-7, "1e-7"), (123e-20, "1.23e-18"), (5e-324, "5e-324"), (1e16, "10000000000000000"),
            (1.7976931348623157e308, "1.7976931348623157e+308"), (0.556, "0.556"), (9007199254740992, "9007199254740992"), (1.2345678901234568e20, "123456789012345680000"),
            (1797588000000, "1797588000000"), (0.6606156826019287, "0.6606156826019287"), (.infinity, "Infinity"), (.nan, "NaN"),
        ]
        for (v, s) in cases { XCTAssertEqual(JsNumber.toString(v), s, "\(v)") }
    }

    func testParseAndWriteKeepMemberOrderAndJsNumbers() throws {
        let text = #"{"b":1,"a":[true,false,null,1.50,-0.0,1e3,"x\u00e9\n"],"c":{"z":{},"y":[]},"b":2}"#
        let v = try JSONParser.parse(text)
        XCTAssertEqual(v.objectValue?.keys, ["b", "a", "c"])
        XCTAssertEqual(v.stringify(), #"{"b":2,"a":[true,false,null,1.5,0,1000,"xé\n"],"c":{"z":{},"y":[]}}"#)
        XCTAssertThrowsError(try JSONParser.parse("{\"a\":1,}"))
        XCTAssertThrowsError(try JSONParser.parse("01"))
        XCTAssertThrowsError(try JSONParser.parse("[1] x"))
        XCTAssertEqual(try JSONParser.parse("\"\\ud83d\\ude00\"").stringValue, "😀")
        XCTAssertEqual(JSON.string("\u{01}\"\\").stringify(), #""\u0001\"\\""#)
    }

    func testEqualityIgnoresMemberOrder() throws {
        XCTAssertEqual(try JSONParser.parse(#"{"a":1,"b":[1,2]}"#), try JSONParser.parse(#"{"b":[1,2],"a":1.0}"#))
        XCTAssertNotEqual(try JSONParser.parse("[1,2]"), try JSONParser.parse("[2,1]"))
        XCTAssertTrue(jsonEquals(nil, nil))
        XCTAssertFalse(jsonEquals(nil, .null))
    }

    func testJcsSortsByUtf16CodeUnits() throws {
        // RFC 8785 §3.2.3: UTF-16 code units, so U+1F600 (D83D DE00) sorts before U+FB33, unlike code-point order.
        let v = try JSONParser.parse(#"{"\ufb33":1,"😀":2,"a":3,"\r":4,"1":5,"€":6}"#)
        XCTAssertEqual(Jcs.canonicalize(v), #"{"\r":4,"1":5,"a":3,"€":6,"😀":2,"\#u{FB33}":1}"#)
        XCTAssertTrue(jcsLess("😀", "\u{FB33}"))
        XCTAssertTrue(jcsLess("€", "😀"))
    }

    func testPointers() throws {
        let doc = try JSONParser.parse(#"{"a/b":{"~":[10,20]}}"#)
        XCTAssertEqual(Pointer.get(doc, "/a~1b/~0/1"), .number(20))
        XCTAssertNil(Pointer.get(doc, "/a~1b/~0/01"))
        XCTAssertNil(Pointer.get(doc, "/missing"))
        XCTAssertEqual(Pointer.format(["a/b", "~"]), "/a~1b/~0")
        let set = Pointer.set(JSONObject(), "/x/y", 1)
        XCTAssertEqual(JSON.object(set).stringify(), #"{"x":{"y":1}}"#)
        XCTAssertTrue(Pointer.covers("/a", "/a/b"))
        XCTAssertFalse(Pointer.covers("/a", "/ab"))
    }

    func testEncodings() throws {
        XCTAssertEqual(Digest.sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        XCTAssertEqual(Digest.sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        XCTAssertEqual(Encoding.base32(Array("foobar".utf8)), "MZXW6YTBOI")
        XCTAssertEqual(Encoding.base64(Array("foob".utf8)), "Zm9vYg==")
        XCTAssertEqual(Encoding.base64url([0xFB, 0xFF]), "-_8")
        XCTAssertEqual(try Encoding.base64Decode("-_8"), [0xFB, 0xFF])
        XCTAssertEqual(Encoding.encodeUriComponentStrict("a b/é!*'()~"), "a%20b%2F%C3%A9%21%2A%27%28%29~")
        XCTAssertEqual(Encoding.decodeUriComponent("a%20b%2F%C3%A9"), "a b/é")
        XCTAssertFalse(Encoding.isValidUtf8([0xC3]))
        XCTAssertTrue(Encoding.isValidUtf8(Array("é".utf8)))
        XCTAssertEqual(Digest.bucketWord([0x01, 0x02, 0x03, 0x04, 0x05]), 0x0102_0304)
    }

    func testTime() {
        XCTAssertEqual(Time.isoMs(1_797_588_000_000), "2026-12-18T10:00:00.000Z")
        XCTAssertEqual(Time.isoMs(1_797_588_000_123.9), "2026-12-18T10:00:00.123Z")
        XCTAssertEqual(Time.isoMs(0), "1970-01-01T00:00:00.000Z")
        XCTAssertEqual(Time.parseIso("2026-12-18T10:00:00.000Z"), 1_797_588_000_000)
        XCTAssertEqual(Time.parseIso("2026-12-18T15:30:00+05:30"), 1_797_588_000_000)
        XCTAssertNil(Time.parseIso("yesterday"))
        XCTAssertEqual(Time.parseHttpDate("Sun, 06 Nov 1994 08:49:37 GMT"), 784_111_777_000)
    }

    func testUuids() {
        let v7 = Ids.uuidv7(1_797_588_000_000) { n in [UInt8](repeating: 0xFF, count: n) }
        XCTAssertEqual(v7, "01a28898-1d00-7fff-bfff-ffffffffffff")
        XCTAssertEqual(Ids.uuidv4([UInt8](repeating: 0, count: 16)), "00000000-0000-4000-8000-000000000000")
    }

    func testCodableBridgeKeepsSchemaOrder() throws {
        struct Point: Codable {
            var y: Double
            var x: Double
            var label: String?
        }
        XCTAssertEqual(try JSON(encoding: Point(y: 1.5, x: 2, label: nil)).stringify(), #"{"y":1.5,"x":2}"#)
        let back = try JSON(encoding: Point(y: 1, x: 2, label: "p")).decode(Point.self)
        XCTAssertEqual(back.label, "p")
    }
}
