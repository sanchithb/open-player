import Foundation
import OpenPlayerCore

/// A read-only tree of files (the repository's schemas/ on a workstation, bundle resources in an app). Paths use "/".
public protocol ResourceTree: Sendable {
    /// Names of the entries of a directory ("" = the root), or an empty list when it does not exist.
    func list(_ dir: String) -> [String]
    func isDirectory(_ path: String) -> Bool
    /// UTF-8 text of a file, or nil when it does not exist.
    func read(_ path: String) -> String?
}

/// A ``ResourceTree`` over a directory of the file system.
public struct FileTree: ResourceTree {
    public let root: URL

    public init(_ root: URL) { self.root = root }

    private func url(_ path: String) -> URL { path.isEmpty ? root : root.appendingPathComponent(path) }

    public func list(_ dir: String) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: url(dir).path)) ?? []).sorted(by: jcsLess)
    }

    public func isDirectory(_ path: String) -> Bool {
        var isDir: ObjCBool = false
        return FileManager.default.fileExists(atPath: url(path).path, isDirectory: &isDir) && isDir.boolValue
    }

    public func read(_ path: String) -> String? {
        guard !isDirectory(path), let data = FileManager.default.contents(atPath: url(path).path) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }
}

/// Loads the machine-readable contracts an agent works from (port of conformance/agents/stub-node/src/resources.ts and the
/// Kotlin `AgentResources.kt`): the JSON Schemas (layer 1, keyed arrays and x-apply of config.schema.json), the error
/// catalogue, the platform error mappings and the compliance profiles. Every file is optional: a missing file is
/// reported once and the agent degrades instead of failing. The Swift agents have no JSON Schema validator, so
/// configuration layers are not validated (§S4.2 step f is skipped, as in the Kotlin agents).
public final class AgentResources: @unchecked Sendable {
    public let player: PlayerResources
    public let problems: [String]

    public var mapper: PlatformErrorMapper { player.mappings }
    public var catalogue: ErrorCatalogue { player.catalogue }

    public init(player: PlayerResources, problems: [String]) {
        self.player = player
        self.problems = problems
    }

    private static func walk(_ tree: ResourceTree, _ dir: String, _ out: inout [String]) {
        for name in tree.list(dir) {
            let p = dir.isEmpty ? name : dir + "/" + name
            if tree.isDirectory(p) {
                if name == "examples" || name == "node_modules" { continue }
                walk(tree, p, &out)
            } else {
                out.append(p)
            }
        }
    }

    /// Loads schemas/ from `tree` (its root is the schemas directory).
    public static func load(_ tree: ResourceTree, loadBundle: (@MainActor (String) async throws -> String?)? = nil) -> AgentResources {
        var problems: [String] = []
        func readJson(_ p: String) throws -> JSON? {
            guard let t = tree.read(p) else { return nil }
            return try JSONParser.parse(t)
        }
        var all: [String] = []
        walk(tree, "", &all)
        var docs: [JSON] = []
        for f in all where f.hasSuffix(".schema.json") {
            do {
                if let d = try readJson(f), d.objectValue?["$id"]?.stringValue != nil { docs.append(d) }
            } catch {
                problems.append("\(f): \(errorMessage(error))")
            }
        }
        let registry = SchemaRegistry(docs)
        if !registry.has(ConfigSchema.configSchemaId) {
            problems.append("schemas/config.schema.json not found: layer 1 defaults are empty and x-apply uses the §S4.6 fallback table")
        }
        problems.append("no JSON Schema validator in the Swift agents: configuration layers are not validated (§S4.2 step f)")
        let catalogue: ErrorCatalogue
        if let d = try? readJson("errors/catalogue.json") {
            catalogue = ErrorCatalogue.fromDocument(d)
        } else {
            problems.append("schemas/errors/catalogue.json not found: using the built-in subset of §S13.3")
            catalogue = ErrorCatalogue()
        }
        let mapper: PlatformErrorMapper
        if let d = try? readJson("errors/platform-mappings.json") {
            mapper = PlatformErrorMapper.fromDocument(d)
        } else {
            problems.append("schemas/errors/platform-mappings.json not found: errors.map has no sources")
            mapper = PlatformErrorMapper([], [], [])
        }
        var profiles: [String: ComplianceProfile] = [:]
        var profileFiles: [String] = []
        walk(tree, "profiles", &profileFiles)
        for f in profileFiles where f.hasSuffix(".json") && !f.hasSuffix(".schema.json") {
            do {
                guard let d = try readJson(f)?.objectValue else { continue }
                if let p = ComplianceProfile.fromJSON(d) { profiles[p.id] = p }
            } catch {
                problems.append("\(f): \(errorMessage(error))")
            }
        }
        let player = PlayerResources(catalogue: catalogue, mappings: mapper, schemas: registry, validator: nil, profiles: profiles, loadBundle: loadBundle)
        // Layer 1 is derived once per process, not during the first create() of a vector.
        if player.configSchema.defaults.isEmpty && registry.has(ConfigSchema.configSchemaId) { problems.append("config.schema.json yields no defaults (layer 1 empty)") }
        _ = player.configSchema.keyed
        return AgentResources(player: player, problems: problems)
    }
}
