#if canImport(AVFoundation) && !os(watchOS)
import AVFoundation
import Foundation
import OpenPlayerCore

/// AVFoundation timed metadata → §S5 `metadata` events (APPLE-1 "Metadata"): an `AVPlayerItemMetadataOutput` delivers
/// the timed metadata of the stream (ID3 in MPEG-TS, packed audio and fMP4 emsg ID3 boxes) and an
/// `AVPlayerItemMetadataCollector` delivers the HLS `EXT-X-DATERANGE` tags as `AVDateRangeMetadataGroup`s. Both call
/// their delegates on the main queue.
///
/// Exact rules (the forms of the Media3 bridge, see the APPLE-1 report):
///  - id3: scheme = the frame ID (TXXX, PRIV, TIT2 …: the item key, else the identifier without its key space), value = the
///    description or owner (`extraAttributes[.info]`), payload = the string value, else base64 of the data value, else
///    null; startTime = the group's presentation time (else the playback position when delivered); utc when the
///    wall-clock time of position 0 is known (EXT-X-PROGRAM-DATE-TIME). Items of other key spaces are not timed events
///    and are skipped.
///  - daterange: one event per tag and load (key: ID + START-DATE), when the collector reports it; scheme = CLASS, else
///    "urn:openplayer:hls:daterange"; id = ID; startTime = START-DATE minus the wall-clock time of position 0; endTime =
///    END-DATE, else START-DATE + DURATION, else START-DATE + PLANNED-DURATION (when after the start); utc = START-DATE;
///    payload = every attribute AVFoundation exposes as a string (numbers in decimal, data as a 0x… hexadecimal
///    sequence), with START-DATE and END-DATE added as ISO-8601 when the items do not carry them. A tag that arrives
///    before position 0 has a wall-clock time is kept until it does.
@MainActor
final class MetadataBridge: NSObject, AVPlayerItemMetadataOutputPushDelegate, AVPlayerItemMetadataCollectorPushDelegate {
    static let dateRangeScheme = "urn:openplayer:hls:daterange"

    let output = AVPlayerItemMetadataOutput(identifiers: nil)
    let collector = AVPlayerItemMetadataCollector(identifiers: nil, classifyingLabels: nil)
    private let emit: @MainActor (EngineEvent) -> Void
    /// Wall-clock ms of presentation position 0, when the stream carries a program date time.
    private let zeroWallMs: @MainActor () -> Double?
    private let position: @MainActor () -> Double
    private var seen = Set<String>()
    private var waiting: [AVDateRangeMetadataGroup] = []

    init(emit: @escaping @MainActor (EngineEvent) -> Void, zeroWallMs: @escaping @MainActor () -> Double?, position: @escaping @MainActor () -> Double) {
        self.emit = emit
        self.zeroWallMs = zeroWallMs
        self.position = position
        super.init()
        output.setDelegate(self, queue: DispatchQueue.main)
        collector.setDelegate(self, queue: DispatchQueue.main)
    }

    /// Detaches the delegates (the item may outlive the load).
    func close() {
        output.setDelegate(nil, queue: nil)
        collector.setDelegate(nil, queue: nil)
        waiting.removeAll()
    }

    // ------------------------------------------------------------------ delegates (main queue)

    nonisolated func metadataOutput(_ output: AVPlayerItemMetadataOutput, didOutputTimedMetadataGroups groups: [AVTimedMetadataGroup], from track: AVPlayerItemTrack?) {
        let box = UncheckedSendable(groups)
        MainActor.assumeIsolated { self.onTimedGroups(box.value) }
    }

    nonisolated func metadataCollector(_ metadataCollector: AVPlayerItemMetadataCollector, didCollect metadataGroups: [AVDateRangeMetadataGroup],
                                       indexesOfNewGroups: IndexSet, indexesOfModifiedGroups: IndexSet) {
        let box = UncheckedSendable(metadataGroups)
        MainActor.assumeIsolated { self.onDateRanges(box.value) }
    }

    // ------------------------------------------------------------------ id3

    private func onTimedGroups(_ groups: [AVTimedMetadataGroup]) {
        let zero = zeroWallMs()
        for group in groups {
            let start = group.timeRange.start.finiteSeconds ?? position()
            let utc = zero.map { Time.isoMs($0 + start * 1000) }
            for item in group.items where item.keySpace == AVMetadataKeySpace.id3 {
                emit(Self.id3Event(item, start, utc))
            }
        }
    }

    static func frameId(_ item: AVMetadataItem) -> String {
        if let key = item.key as? String, !key.isEmpty { return key }
        if let raw = item.identifier?.rawValue, let slash = raw.firstIndex(of: "/") {
            let key = raw[raw.index(after: slash)...]
            if !key.isEmpty { return String(key) }
        }
        return "ID3"
    }

    static func id3Event(_ item: AVMetadataItem, _ start: Double, _ utc: String?) -> EngineEvent {
        let info = item.extraAttributes?[AVMetadataExtraAttributeKey.info] as? String
        let payload: JSON
        if let text = item.stringValue {
            payload = .string(text)
        } else if let data = item.dataValue {
            payload = .string(Encoding.base64([UInt8](data)))
        } else {
            payload = .null
        }
        return EngineEvent.metadata(source: "id3", scheme: frameId(item), startTime: start, value: info, utc: utc, payload: payload)
    }

    // ------------------------------------------------------------------ daterange

    private func onDateRanges(_ groups: [AVDateRangeMetadataGroup]) {
        waiting.append(contentsOf: groups)
        guard let zero = zeroWallMs() else { return }
        let pending = waiting
        waiting.removeAll()
        for group in pending {
            if let event = dateRangeEvent(group, zero) { emit(event) }
        }
    }

    /// Retries tags that arrived before position 0 had a wall-clock time (called by the engine's time updates).
    func flushPending() {
        guard !waiting.isEmpty else { return }
        onDateRanges([])
    }

    private static func attributeValue(_ item: AVMetadataItem) -> String {
        if let text = item.stringValue { return text }
        if let number = item.numberValue { return number.stringValue }
        if let data = item.dataValue { return "0x" + Encoding.hex([UInt8](data)).uppercased() }
        if let date = item.dateValue { return Time.isoMs(date.timeIntervalSince1970 * 1000) }
        return ""
    }

    private func dateRangeEvent(_ group: AVDateRangeMetadataGroup, _ zero: Double) -> EngineEvent? {
        var attributes = JSONObject()
        for item in group.items {
            let key = (item.key as? String) ?? item.identifier?.rawValue.split(separator: "/").last.map { String($0) }
            guard let key, !key.isEmpty else { continue }
            attributes[key] = .string(Self.attributeValue(item))
        }
        let startMs = (group.startDate.timeIntervalSince1970 * 1000).rounded()
        let id = attributes["ID"]?.stringValue
        guard seen.insert("\(id ?? "")@\(JsNumber.toString(startMs))").inserted else { return nil }
        if attributes["START-DATE"] == nil { attributes["START-DATE"] = .string(Time.isoMs(startMs)) }
        if attributes["END-DATE"] == nil, let end = group.endDate { attributes["END-DATE"] = .string(Time.isoMs(end.timeIntervalSince1970 * 1000)) }
        let start = (startMs - zero) / 1000
        let durationSec = attributes["DURATION"]?.stringValue.flatMap { Double($0) }
        let plannedSec = attributes["PLANNED-DURATION"]?.stringValue.flatMap { Double($0) }
        let endMs = group.endDate.map { $0.timeIntervalSince1970 * 1000 } ?? durationSec.map { startMs + $0 * 1000 } ?? plannedSec.map { startMs + $0 * 1000 }
        let end = endMs.map { ($0 - zero) / 1000 }.flatMap { $0 > start ? $0 : nil }
        return EngineEvent.metadata(source: "daterange", scheme: attributes["CLASS"]?.stringValue ?? Self.dateRangeScheme, startTime: start, id: id, endTime: end,
                                    utc: Time.isoMs(startMs), payload: .object(attributes))
    }
}
#endif
