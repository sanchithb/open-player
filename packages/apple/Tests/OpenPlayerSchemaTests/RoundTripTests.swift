// Schema round-trip tests (G0.7): every valid example (<dir>/examples/<name>/*.json) and every data
// file that names an OpenPlayer schema in "$schema" is decoded into the generated root type,
// encoded again and compared with the original (rule: tools/schema-tools/README.md, "Round-trip tests").
import Foundation
import OpenPlayerSchema
import XCTest

final class RoundTripTests: XCTestCase {
    /// Repository root, from this file's location: packages/apple/Tests/OpenPlayerSchemaTests/<file>.
    static let repoRoot: URL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // OpenPlayerSchemaTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // apple
        .deletingLastPathComponent()  // packages
        .deletingLastPathComponent()  // repository root

    static let idPrefix = "https://openplayer.dev/schemas/"

    func testRealSchemasRoundTrip() throws {
        try roundTripAll(root: Self.repoRoot.appendingPathComponent("schemas"), rootTypes: SchemaRegistry.rootTypes)
    }

    func testFixturesRoundTrip() throws {
        let root = Self.repoRoot.appendingPathComponent("tools/schema-tools/test/fixtures/schemas")
        let count = try roundTripAll(root: root, rootTypes: Fixtures.SchemaRegistry.rootTypes)
        XCTAssertGreaterThan(count, 0, "no fixture documents found under \(root.path)")
    }

    func testEveryFixtureRootTypeHasAnExample() throws {
        let root = Self.repoRoot.appendingPathComponent("tools/schema-tools/test/fixtures/schemas")
        let covered = Set(try documents(root: root).map(\.schemaId))
        XCTAssertEqual(Set(Fixtures.SchemaRegistry.rootTypes.keys), covered)
    }

    func testRequiredNullableMemberIsWrittenAsNull() throws {
        let style = Fixtures.MarkerStyle(icon: nil, color: "#FFFFFF")
        let value = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(style))
        guard case .object(let members) = value else { return XCTFail("not an object: \(value)") }
        XCTAssertEqual(members["icon"], .null)
        XCTAssertNil(members["label"])
    }

    func testUnknownEnumValueIsRejected() {
        let data = Data(#"{"version":1,"id":"x","kind":"Forced-Message"}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(Fixtures.KitchenSink.self, from: data))
    }

    func testTaggedUnionSelectsVariantByTag() throws {
        let data = Data(#"{"type":"poll","url":"https://cmd.example.com/v1/poll","intervalSec":30}"#.utf8)
        let transport = try JSONDecoder().decode(Fixtures.Transport.self, from: data)
        guard case .poll(let poll) = transport else { return XCTFail("wrong variant: \(transport)") }
        XCTAssertEqual(poll.intervalSec, 30)
    }

    func testComparisonRuleCatchesLossAndIgnoresNulls() throws {
        let a = try json(#"{"a":1,"b":null,"c":[1,null],"d":{"e":1.0}}"#)
        XCTAssertNil(firstDifference(a, try json(#"{"c":[1.0,null],"a":1,"d":{"e":1}}"#)))
        XCTAssertEqual(firstDifference(a, try json(#"{"a":1,"c":[1,null],"d":{}}"#)), "/d/e: member lost by the round trip")
        XCTAssertNotNil(firstDifference(a, try json(#"{"a":1,"c":[1],"d":{"e":1}}"#)))
        XCTAssertNotNil(firstDifference(a, try json(#"{"a":"1","c":[1,null],"d":{"e":1}}"#)))
    }

    // MARK: - Helpers

    private func json(_ text: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    /// Round-trip inputs below root: examples/<name>/*.json and data files carrying "$schema".
    private func documents(root: URL) throws -> [(url: URL, schemaId: String)] {
        let fm = FileManager.default
        var out: [(url: URL, schemaId: String)] = []
        let examples = root.appendingPathComponent("examples")
        if let names = try? fm.contentsOfDirectory(atPath: examples.path) {
            for name in names.sorted() {
                let dir = examples.appendingPathComponent(name)
                var isDir: ObjCBool = false
                guard fm.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue else { continue }
                for file in try fm.contentsOfDirectory(atPath: dir.path).sorted() where file.hasSuffix(".json") {
                    out.append((dir.appendingPathComponent(file), "\(Self.idPrefix)\(name)/v1.json"))
                }
            }
        }
        guard let walker = fm.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey]) else { return out }
        var data: [(url: URL, schemaId: String)] = []
        for case let url as URL in walker {
            let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            let name = url.lastPathComponent
            if isDir {
                if name == "examples" || name == "node_modules" || (name == "tokens" && url.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path) {
                    walker.skipDescendants()
                }
                continue
            }
            guard name.hasSuffix(".json"), !name.hasSuffix(".schema.json") else { continue }
            guard case .object(let members) = try json(String(decoding: Data(contentsOf: url), as: UTF8.self)),
                  case .string(let id) = members["$schema"], id.hasPrefix(Self.idPrefix) else { continue }
            data.append((url, id))
        }
        return out + data.sorted { $0.url.path < $1.url.path }
    }

    @discardableResult
    private func roundTripAll(root: URL, rootTypes: [String: any Codable.Type]) throws -> Int {
        var count = 0
        for document in try documents(root: root) {
            guard let type = rootTypes[document.schemaId] else { continue }
            count += 1
            let data = try Data(contentsOf: document.url)
            do {
                let encoded = try roundTrip(type, data)
                let original = try JSONDecoder().decode(JSONValue.self, from: data)
                let reencoded = try JSONDecoder().decode(JSONValue.self, from: encoded)
                if let difference = firstDifference(original, reencoded) {
                    XCTFail("\(document.url.path): \(difference)")
                }
            } catch {
                XCTFail("\(document.url.path): \(error)")
            }
        }
        return count
    }

    private func roundTrip<T: Codable>(_ type: T.Type, _ data: Data) throws -> Data {
        try JSONEncoder().encode(JSONDecoder().decode(type, from: data))
    }
}

/// Same rule as the TypeScript, Kotlin and C++ tests: member order ignored, null members count as
/// absent, arrays in order, integers exact, other numbers as IEEE doubles, strings exact.
func firstDifference(_ expected: JSONValue, _ actual: JSONValue, _ path: String = "") -> String? {
    switch (expected, actual) {
    case (.object(let e), .object(let a)):
        for key in Set(e.keys).union(a.keys).sorted() {
            let ev = e[key].flatMap { $0 == .null ? nil : $0 }
            let av = a[key].flatMap { $0 == .null ? nil : $0 }
            let at = path + "/" + key.replacingOccurrences(of: "~", with: "~0").replacingOccurrences(of: "/", with: "~1")
            switch (ev, av) {
            case (nil, nil): continue
            case (nil, .some): return "\(at): member added by the round trip"
            case (.some, nil): return "\(at): member lost by the round trip"
            case (.some(let x), .some(let y)):
                if let d = firstDifference(x, y, at) { return d }
            }
        }
        return nil
    case (.array(let e), .array(let a)):
        guard e.count == a.count else { return "\(path): array length \(e.count) became \(a.count)" }
        for (i, (x, y)) in zip(e, a).enumerated() {
            if let d = firstDifference(x, y, "\(path)/\(i)") { return d }
        }
        return nil
    case (.integer(let x), .integer(let y)):
        return x == y ? nil : "\(path): number \(x) became \(y)"
    case (.integer(let x), .number(let y)):
        return Double(x) == y ? nil : "\(path): number \(x) became \(y)"
    case (.number(let x), .integer(let y)):
        return x == Double(y) ? nil : "\(path): number \(x) became \(y)"
    case (.number(let x), .number(let y)):
        return x == y ? nil : "\(path): number \(x) became \(y)"
    default:
        return expected == actual ? nil : "\(path): \(expected) became \(actual)"
    }
}
