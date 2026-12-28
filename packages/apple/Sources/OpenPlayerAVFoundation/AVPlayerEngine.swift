#if canImport(AVFoundation) && !os(watchOS)
import AVFoundation
import Foundation
import OpenPlayerCore

/// Options of the AVPlayer engine.
public struct AVPlayerEngineOptions: Sendable {
    /// Interval of `timeupdate` (and live `latency`) events while playing (the periodic time observer): 4 Hz (§S2.2).
    public var timeUpdateIntervalMs: Double
    /// AVPlayer.automaticallyWaitsToMinimizeStalling.
    public var automaticallyWaitsToMinimizeStalling: Bool
    /// Diagnostics: receives a line for every AVFoundation callback the engine handles (item status, time-control status
    /// and its reason, layer readiness, access- and error-log entries, seeks, the end) whatever the logger's level. The
    /// conformance agent prints them with `--verbose`; nil (the default) costs nothing.
    public var trace: (@MainActor @Sendable (String) -> Void)?

    public init(timeUpdateIntervalMs: Double = 250, automaticallyWaitsToMinimizeStalling: Bool = true,
                trace: (@MainActor @Sendable (String) -> Void)? = nil) {
        self.timeUpdateIntervalMs = timeUpdateIntervalMs
        self.automaticallyWaitsToMinimizeStalling = automaticallyWaitsToMinimizeStalling
        self.trace = trace
    }
}

/// Once per load, `firstframe` when a frame is ready for display and the player is playing, whichever comes second (§S5;
/// the Media3 engine's rule). Without a player layer (audio only, headless) the first `playing` is the first frame.
struct FirstFrameGate {
    var rendered = false
    private var sent = false

    /// A frame became ready for display; true when `firstframe` is due now.
    mutating func onRendered(isPlaying: Bool) -> Bool {
        rendered = true
        return due(isPlaying)
    }

    /// The player started playing; true when `firstframe` is due now.
    mutating func onPlaying() -> Bool { due(true) }

    private mutating func due(_ isPlaying: Bool) -> Bool {
        if sent || !rendered || !isPlaying { return false }
        sent = true
        return true
    }
}

/// The AVPlayer engine adapter (§S5; APPLE-1 `AVPlayerEngine`): `AVPlayer` with one `AVPlayerItem` per load
/// (`preferredForwardBufferDuration`, `preferredPeakBitRate`, `preferredMaximumResolution`), observed through KVO
/// (`status`, `timeControlStatus`, `reasonForWaitingToPlay`, `rate`, the layer's `isReadyForDisplay`), the item
/// notifications (did play to end, failed to play to end, playback stalled, new access-log entry, new error-log entry,
/// media selection changed), the periodic time observer, the access and error logs (``AccessLogBridge``), the
/// media-selection groups for audio and text, and the metadata output and collector (``MetadataBridge``); errors are
/// mapped with §S13.2 (``AVFoundationErrors``).
///
/// Formats: HLS, progressive files and local files. DASH (and MSS, RTSP, multicast) fails with 2002 until the
/// sample-buffer engine (APPLE-8), so the source resolver tries the next engine. No network hooks: request headers
/// cannot be set on AVPlayer requests and are ignored (logged), CMCD and tokens travel only in URLs. Protected content
/// (FairPlay, AVContentKeySession) comes with APPLE-2.
///
/// Threading: the player calls the adapter on the main actor; AVFoundation callbacks hop to the main queue
/// (``onMainQueue(_:)``) and are dropped when they belong to an earlier load (generation check).
///
/// Event rules (proposed for the APPLE track, see the APPLE-1 report):
///  - load() replaces the current item and returns once `manifestloaded` (the item became readyToPlay: isLive for an
///    indefinite duration, durationSec otherwise) and `tracks` (the audible and legible media-selection groups) were
///    emitted; a start position applies before it returns (negative: offset from the end for VOD, the configured offset
///    from the live edge for live). It fails with the mapped error when the item fails first.
///  - `waiting` when the time-control status becomes waitingToPlayAtSpecifiedRate (not for noItemToPlay) or the item
///    reports a stall, once per waiting period, preceded by a `timeupdate` when the position moved since the last one;
///    `playing` when the status becomes playing; `paused` when it becomes paused without a pause() of the player (an
///    interruption, a route change) and not at the end; `seeking {to}` at seek() and `seeked {position}` when the
///    latest seek completes; `timeupdate` from the periodic time observer when the position changed, and at the end
///    before `ended`; `ratechange` when the rate of a playing player changes or setPlaybackRate() changes the default
///    rate of a paused one; `firstframe` once per load (``FirstFrameGate``).
///  - volume and mute are applied, not echoed (the player emits its own `volumechange`).
///  - Tracks: audio and text tracks are the options of the audible and legible media-selection groups (IDs "audio-<i>",
///    "text-<i>" by option index; language = extended language tag; label = display name; kind and roles from the media
///    characteristics; isDefault = the group's default option; active = the current selection); `tracks` is emitted again
///    when the media selection changes. The video list holds the variant being played (AVPlayer does not expose its
///    variant ladder for selection): selectVideo("auto") re-applies the caps, other IDs are ignored (logged).
///  - Preferences: audio languages as the player's media-selection criteria for audible; text "on" with languages as
///    criteria for legible, "off" selects no legible option, "forced-only" leaves AVPlayer's automatic selection (forced
///    subtitles only).
///  - ABR caps (§S5.1 rule 4, native-managed ABR): maxBitrateKbps → preferredPeakBitRate, maxWidth/maxHeight →
///    preferredMaximumResolution (the other side unbounded when only one is set); minimum caps and maxFrameRate cannot be
///    applied (logged once). capToViewport is AVPlayer's own: it does not fetch variants larger than its layer.
@MainActor
public final class AVPlayerEngine: EngineAdapter, RecoverableEngine {
    public nonisolated static let engineId = "avplayer"

    /// §S5 capability flags at APPLE-1 (FairPlay, PiP, interstitials and low latency come with later phases).
    public nonisolated static let engineCapabilities: EngineCapabilities = {
        var c = EngineCapabilities()
        c.inbandEvents = true
        c.textRenderingNative = true
        c.cea608 = true
        return c
    }()

    public let id = AVPlayerEngine.engineId
    public var capabilities: EngineCapabilities { Self.engineCapabilities }

    private let options: AVPlayerEngineOptions
    private let emitter = EngineEventEmitter()
    private var services: EngineServices?
    private var player: AVPlayer?
    private var layer: AVPlayerLayer?
    private var loadState: LoadState?
    private var playerObservations: [NSKeyValueObservation] = []
    private var timeObserver: Any?
    private var unsubscribeView: (@MainActor () -> Void)?
    private var drmBridge: DrmBridge?
    private var caps = AbrConstraints.none
    private var volume = 1.0
    private var muted = false
    private var rate = 1.0
    private var lastReportedRate = 1.0
    /// The last pause came from pause() (no `paused` event for it).
    private var pauseRequested = true
    private var warnedCaps = false

    /// Per-load state.
    @MainActor
    private final class LoadState {
        let generation: Int
        let url: String
        let format: String
        let asset: AVURLAsset
        let item: AVPlayerItem
        let startPosition: Double?
        let textDefault: String
        var pending: Deferred<EngineLoadResult>? = Deferred()
        var manifestEmitted = false
        var ready = false
        var isLive = false
        var durationSec: Double?
        var groupsPending = 0
        var audioGroup: AVMediaSelectionGroup?
        var textGroup: AVMediaSelectionGroup?
        var lastTracks: EngineTrackLists?
        var awaitingSeeked = false
        var seekSerial = 0
        var waiting = false
        var ended = false
        var lastPosition = Double.nan
        var lastLatency = Double.nan
        var firstFrame = FirstFrameGate()
        var observations: [NSKeyValueObservation] = []
        var notifications: [NSObjectProtocol] = []
        var metadata: MetadataBridge?
        let logs = AccessLogBridge()

        init(generation: Int, url: String, format: String, asset: AVURLAsset, item: AVPlayerItem, startPosition: Double?, textDefault: String) {
            self.generation = generation
            self.url = url
            self.format = format
            self.asset = asset
            self.item = item
            self.startPosition = startPosition
            self.textDefault = textDefault
        }
    }

    public init(options: AVPlayerEngineOptions = AVPlayerEngineOptions()) {
        self.options = options
    }

    private func now() -> Double { services?.clock.now() ?? 0 }

    private func emit(_ event: EngineEvent) {
        if loadState == nil { return }
        emitter.emit(event)
    }

    private func log(_ level: String, _ message: String) { services?.log(level, "avplayer: \(message)", nil) }

    /// A diagnostics line (``AVPlayerEngineOptions/trace``); the message is built only when a trace is installed.
    private func trace(_ message: @autoclosure () -> String) {
        guard let t = options.trace else { return }
        t(message())
    }

    /// Seconds for traces: three decimals, "nil" for an unknown time.
    private static func secs(_ t: CMTime?) -> String {
        guard let s = t?.finiteSeconds else { return "nil" }
        return String(format: "%.3f", s)
    }

    private static func statusName(_ s: AVPlayerItem.Status) -> String {
        switch s {
        case .readyToPlay: return "readyToPlay"
        case .failed: return "failed"
        case .unknown: return "unknown"
        @unknown default: return "status-\(s.rawValue)"
        }
    }

    private static func controlName(_ s: AVPlayer.TimeControlStatus) -> String {
        switch s {
        case .playing: return "playing"
        case .paused: return "paused"
        case .waitingToPlayAtSpecifiedRate: return "waiting"
        @unknown default: return "status-\(s.rawValue)"
        }
    }

    private func current(_ generation: Int) -> LoadState? {
        guard let st = loadState, st.generation == generation else { return nil }
        return st
    }

    // ------------------------------------------------------------------ attach and load

    public func attach(_ view: AnyObject?, _ services: EngineServices) async throws {
        self.services = services
        let p = AVPlayer()
        p.automaticallyWaitsToMinimizeStalling = options.automaticallyWaitsToMinimizeStalling
        p.appliesMediaSelectionCriteriaAutomatically = true
        player = p
        if let host = view as? PlayerLayerHost {
            layer = host.playerLayer
        } else if let l = view as? AVPlayerLayer {
            layer = l
        }
        layer?.player = p
        if options.trace != nil {
            let size = layer?.bounds.size
            trace("attach: player layer \(size.map { "\($0.width)x\($0.height)" } ?? "none")")
        }
        observePlayer(p)
        unsubscribeView = services.platform.display?.onViewResize { [weak self] _ in self?.applyCaps() }
    }

    private func observePlayer(_ p: AVPlayer) {
        let ref = WeakRef(self)
        playerObservations = [
            p.observe(\.timeControlStatus, options: [.new]) { @Sendable _, _ in onMainQueue { ref.value?.onTimeControlStatus() } },
            p.observe(\.reasonForWaitingToPlay, options: [.new]) { @Sendable _, _ in onMainQueue { ref.value?.onWaitingReason() } },
            p.observe(\.rate, options: [.new]) { @Sendable _, _ in onMainQueue { ref.value?.onRate() } },
        ]
        let interval = CMTime.at(max(10, options.timeUpdateIntervalMs) / 1000)
        timeObserver = p.addPeriodicTimeObserver(forInterval: interval, queue: DispatchQueue.main) { @Sendable _ in
            MainActor.assumeIsolated {
                guard let engine = ref.value else { return }
                engine.onPeriodicTime()
            }
        }
    }

    public func load(_ req: EngineLoadRequest) async throws -> EngineLoadResult {
        guard let p = player, let svc = services else { throw EngineError(3003, "the avplayer engine is not attached") }
        guard [MediaFormats.hls, MediaFormats.progressive, MediaFormats.local].contains(req.format) else {
            throw EngineError(2002, "AVPlayer plays HLS and progressive media; \(req.format) needs the sample-buffer engine (APPLE-8)")
        }
        guard let url = URL(string: req.url) else { throw EngineError(2002, "AVPlayer cannot open \(req.url): not a URL") }
        teardownLoad()
        emitter.begin(req.generation)
        if options.trace != nil {
            let start: String = req.startPosition.map { String($0) } ?? "nil"
            let forward: String = req.buffer.forwardGoalSec.map { String($0) } ?? "nil"
            let capsText = JSON.object(req.abr.toJSON(explicitNulls: false)).stringify()
            trace("load gen=\(req.generation) format=\(req.format) url=\(req.url) start=\(start) muted=\(req.muted) forwardBuffer=\(forward) caps=\(capsText)")
        }
        if !req.headers.isEmpty {
            svc.log("info", "avplayer: \(req.headers.count) request header(s) not applied (AVPlayer has no network hooks)", nil)
        }
        let asset = AVURLAsset(url: url)
        let item = AVPlayerItem(asset: asset)
        let st = LoadState(generation: req.generation, url: req.url, format: req.format, asset: asset, item: item, startPosition: req.startPosition,
                           textDefault: req.preferences.textTrackDefault)
        if layer == nil { st.firstFrame.rendered = true }
        loadState = st
        item.preferredForwardBufferDuration = max(0, req.buffer.forwardGoalSec ?? 0)
        caps = req.abr
        applyCaps()
        if let start = req.startPosition, start < 0 { item.configuredTimeOffsetFromLive = CMTime.at(-start) }
        p.setMediaSelectionCriteria(req.preferences.audioLanguages.isEmpty ? nil : AVPlayerMediaSelectionCriteria(
            preferredLanguages: req.preferences.audioLanguages, preferredMediaCharacteristics: nil), forMediaCharacteristic: .audible)
        let textCriteria = req.preferences.textTrackDefault == "on" && !req.preferences.textLanguages.isEmpty
            ? AVPlayerMediaSelectionCriteria(preferredLanguages: req.preferences.textLanguages, preferredMediaCharacteristics: nil) : nil
        p.setMediaSelectionCriteria(textCriteria, forMediaCharacteristic: .legible)
        volume = req.volume
        muted = req.muted
        rate = req.playbackRate
        lastReportedRate = rate
        p.volume = Float(volume)
        p.isMuted = muted
        p.defaultRate = Float(rate)
        pauseRequested = true
        let gen = req.generation
        let metadata = MetadataBridge(
            emit: { [weak self] event in
                guard let self, self.current(gen) != nil else { return }
                self.emit(event)
            },
            zeroWallMs: { [weak self] in self?.zeroWallMs(gen) },
            position: { [weak self] in self?.player?.currentTime().finiteSeconds ?? 0 }
        )
        item.add(metadata.output)
        item.add(metadata.collector)
        st.metadata = metadata
        observeItem(st)
        p.replaceCurrentItem(with: item)
        guard let pending = st.pending else { throw EngineError(9009, "load superseded", fatal: false) }
        return try await pending.value()
    }

    private func observeItem(_ st: LoadState) {
        let ref = WeakRef(self)
        let gen = st.generation
        let item = st.item
        st.observations = [
            item.observe(\.status, options: [.new]) { @Sendable _, _ in onMainQueue { ref.value?.onItemStatus(gen) } },
        ]
        if let layer {
            st.observations.append(layer.observe(\.isReadyForDisplay, options: [.new]) { @Sendable _, _ in onMainQueue { ref.value?.onReadyForDisplay(gen) } })
        }
        let center = NotificationCenter.default
        st.notifications = [
            center.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: nil) { @Sendable _ in
                onMainQueue { ref.value?.onPlayedToEnd(gen) }
            },
            center.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: nil) { @Sendable note in
                let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError
                onMainQueue { ref.value?.onFailedToPlayToEnd(gen, error) }
            },
            center.addObserver(forName: AVPlayerItem.playbackStalledNotification, object: item, queue: nil) { @Sendable _ in
                onMainQueue { ref.value?.onStalled(gen) }
            },
            center.addObserver(forName: AVPlayerItem.newAccessLogEntryNotification, object: item, queue: nil) { @Sendable _ in
                onMainQueue { ref.value?.onAccessLogEntry(gen) }
            },
            center.addObserver(forName: AVPlayerItem.newErrorLogEntryNotification, object: item, queue: nil) { @Sendable _ in
                onMainQueue { ref.value?.onErrorLogEntry(gen) }
            },
            center.addObserver(forName: AVPlayerItem.mediaSelectionDidChangeNotification, object: item, queue: nil) { @Sendable _ in
                onMainQueue { ref.value?.onMediaSelectionChanged(gen) }
            },
        ]
    }

    /// Wall-clock ms of presentation position 0 (EXT-X-PROGRAM-DATE-TIME), when the stream carries it.
    private func zeroWallMs(_ gen: Int) -> Double? {
        guard let st = current(gen), let p = player, let date = st.item.currentDate(), let pos = p.currentTime().finiteSeconds else { return nil }
        return date.timeIntervalSince1970 * 1000 - pos * 1000
    }

    // ------------------------------------------------------------------ item lifecycle

    private func onItemStatus(_ gen: Int) {
        guard let st = current(gen) else { return }
        if options.trace != nil {
            let errorText: String = st.item.error.map { AVFoundationErrors.messageOf($0, nil) } ?? "none"
            trace("item status \(Self.statusName(st.item.status)) gen=\(gen) duration=\(Self.secs(st.item.duration)) error=\(errorText)")
        }
        switch st.item.status {
        case .readyToPlay: onReady(st)
        case .failed: fail(st, st.item.error)
        default: break
        }
    }

    private func onReady(_ st: LoadState) {
        if st.manifestEmitted { return }
        let duration = st.item.duration
        st.isLive = duration.isIndefinite
        st.durationSec = st.isLive ? nil : duration.finiteSeconds
        st.manifestEmitted = true
        emit(.manifestLoaded(isLive: st.isLive, durationSec: st.durationSec, url: st.url, format: st.format))
        let ref = WeakRef(self)
        let gen = st.generation
        st.groupsPending = 2
        for audible in [true, false] {
            st.asset.loadMediaSelectionGroup(for: audible ? .audible : .legible) { @Sendable group, _ in
                let box = UncheckedSendable(group)
                onMainQueue { ref.value?.onSelectionGroup(gen, audible, box.value) }
            }
        }
    }

    private func onSelectionGroup(_ gen: Int, _ audible: Bool, _ group: AVMediaSelectionGroup?) {
        guard let st = current(gen) else { return }
        if options.trace != nil {
            let kind = audible ? "audible" : "legible"
            let names: [String] = group?.options.map { $0.displayName } ?? []
            let detail: String = group == nil ? "none" : "\(names.count) option(s): " + names.joined(separator: ", ")
            trace("\(kind) group: \(detail)")
        }
        if audible { st.audioGroup = group } else { st.textGroup = group }
        st.groupsPending -= 1
        if st.groupsPending > 0 { return }
        if st.textDefault == "off", let g = st.textGroup, g.allowsEmptySelection { st.item.select(nil, in: g) }
        emitTracks(st, force: true)
        st.ready = true
        if let start = st.startPosition, !st.isLive {
            let target = start < 0 ? max(0, (st.durationSec ?? 0) + start) : start
            if target > 0, let p = player {
                let ref = WeakRef(self)
                p.seek(to: CMTime.at(target), toleranceBefore: .zero, toleranceAfter: .zero) { @Sendable _ in
                    onMainQueue { ref.value?.finishLoad(gen) }
                }
                return
            }
        }
        finishLoad(gen)
    }

    private func finishLoad(_ gen: Int) {
        guard let st = current(gen), let pending = st.pending else { return }
        if options.trace != nil {
            let duration: String = st.durationSec.map { String($0) } ?? "nil"
            trace("load complete gen=\(gen) isLive=\(st.isLive) duration=\(duration) position=\(Self.secs(player?.currentTime()))")
        }
        st.pending = nil
        pending.complete(EngineLoadResult(format: st.format, isLive: st.isLive, durationSec: st.durationSec, tracks: st.lastTracks))
    }

    private func fail(_ st: LoadState, _ error: Error?) {
        guard let svc = services else { return }
        let failure = st.logs.lastFailure
        let requestType = failure?.requestType ?? (st.manifestEmitted ? nil : "manifest")
        let input = AVFoundationErrors.inputOf(error, failure: failure, requestType: requestType, online: svc.platform.device.online())
        let mapping = svc.mapError(input, nil)
        if let mapping, mapping.code == nil { return }
        let code = mapping?.code ?? AVFoundationErrors.fallbackCode
        let err = EngineError(code, AVFoundationErrors.messageOf(error, failure), platformCode: input.platformCode, httpStatus: input.httpStatus,
                              url: failure?.url ?? (requestType == "manifest" ? st.url : nil), requestType: requestType, fatal: true)
        if options.trace != nil {
            let status: String = input.httpStatus.map { String($0) } ?? "nil"
            let reqType: String = requestType ?? "nil"
            trace("fail code=\(code) platformCode=\(input.platformCode) httpStatus=\(status) requestType=\(reqType) pendingLoad=\(st.pending != nil): \(err.message)")
        }
        if let pending = st.pending {
            st.pending = nil
            pending.fail(err)
        } else {
            emit(.error(err))
        }
    }

    private func onFailedToPlayToEnd(_ gen: Int, _ error: NSError?) {
        guard let st = current(gen) else { return }
        if options.trace != nil {
            var reason: Error? = st.item.error
            if let error { reason = error }
            trace("failed to play to end: \(AVFoundationErrors.messageOf(reason, nil))")
        }
        if let error {
            fail(st, error)
        } else {
            fail(st, st.item.error)
        }
    }

    private func onPlayedToEnd(_ gen: Int) {
        guard let st = current(gen), let p = player else { return }
        trace("played to end at \(Self.secs(p.currentTime()))")
        let pos = p.currentTime().finiteSeconds ?? st.durationSec ?? 0
        if st.awaitingSeeked {
            st.awaitingSeeked = false
            emit(.seeked(position: pos))
        }
        let end = st.durationSec ?? pos
        if end != st.lastPosition {
            st.lastPosition = end
            emit(.timeUpdate(position: end))
        }
        st.ended = true
        st.waiting = false
        emit(.ended())
    }

    // ------------------------------------------------------------------ playback state

    private func emitWaiting(_ st: LoadState, _ p: AVPlayer) {
        if st.waiting || st.ended { return }
        st.waiting = true
        if !st.awaitingSeeked, let pos = p.currentTime().finiteSeconds, pos != st.lastPosition {
            st.lastPosition = pos
            emit(.timeUpdate(position: pos))
        }
        emit(.waiting())
    }

    private func onTimeControlStatus() {
        guard let p = player, let st = loadState else { return }
        if options.trace != nil {
            let reason: String = p.reasonForWaitingToPlay?.rawValue ?? "nil"
            trace("timeControlStatus \(Self.controlName(p.timeControlStatus)) reason=\(reason) rate=\(p.rate) position=\(Self.secs(p.currentTime())) ready=\(st.ready)")
        }
        guard st.ready else { return }
        switch p.timeControlStatus {
        case .playing:
            st.waiting = false
            st.ended = false
            emit(.playing())
            if st.firstFrame.onPlaying() { emitFirstFrame(p, "playing") }
        case .waitingToPlayAtSpecifiedRate:
            if p.reasonForWaitingToPlay == .noItemToPlay { return }
            emitWaiting(st, p)
        case .paused:
            st.waiting = false
            // AVPlayer pauses itself at the end, possibly before the did-play-to-end notification arrives: no `paused` there.
            let atEnd = st.durationSec.map { (p.currentTime().finiteSeconds ?? 0) >= $0 - 0.1 } ?? false
            if !pauseRequested && !st.ended && !atEnd { emit(.paused()) }
        @unknown default:
            break
        }
    }

    private func onWaitingReason() {
        guard let p = player, loadState != nil, let reason = p.reasonForWaitingToPlay else { return }
        log("debug", "waiting to play: \(reason.rawValue)")
    }

    private func onRate() {
        guard loadState != nil, let p = player else { return }
        trace("rate \(p.rate) at \(Self.secs(p.currentTime()))")
        guard p.rate > 0 else { return }
        let r = Double(p.rate)
        if r == lastReportedRate { return }
        lastReportedRate = r
        emit(.rateChange(r))
    }

    private func onStalled(_ gen: Int) {
        guard let st = current(gen), let p = player else { return }
        trace("playback stalled at \(Self.secs(p.currentTime())) ready=\(st.ready)")
        guard st.ready else { return }
        emitWaiting(st, p)
    }

    private func onReadyForDisplay(_ gen: Int) {
        guard let st = current(gen), let l = layer, let p = player else { return }
        trace("layer readyForDisplay=\(l.isReadyForDisplay) timeControlStatus=\(Self.controlName(p.timeControlStatus)) position=\(Self.secs(p.currentTime()))")
        guard l.isReadyForDisplay else { return }
        if st.firstFrame.onRendered(isPlaying: p.timeControlStatus == .playing) { emitFirstFrame(p, "readyForDisplay") }
    }

    private func emitFirstFrame(_ p: AVPlayer, _ via: String) {
        trace("firstframe (\(via)) at \(Self.secs(p.currentTime()))")
        emit(.firstFrame(monoTs: now()))
    }

    private func onPeriodicTime() {
        guard let st = loadState, st.ready, let p = player else { return }
        if !st.awaitingSeeked, let pos = p.currentTime().finiteSeconds, pos != st.lastPosition, p.timeControlStatus == .playing {
            st.lastPosition = pos
            emit(.timeUpdate(position: pos))
        }
        if st.isLive, let latency = liveLatency(st, p), st.lastLatency.isNaN || abs(latency - st.lastLatency) >= 0.1 {
            st.lastLatency = latency
            emit(.latency(latencySec: latency))
        }
        if let event = st.logs.bandwidth(st.item.accessLog()) { emit(event) }
        st.metadata?.flushPending()
    }

    private func liveLatency(_ st: LoadState, _ p: AVPlayer) -> Double? {
        guard let range = st.item.seekableTimeRanges.last?.timeRangeValue, let end = range.end.finiteSeconds, let pos = p.currentTime().finiteSeconds else { return nil }
        return max(0, end - pos)
    }

    // ------------------------------------------------------------------ logs and tracks

    private func onAccessLogEntry(_ gen: Int) {
        guard let st = current(gen) else { return }
        if options.trace != nil, let e = st.item.accessLog()?.events.last {
            let uri: String = e.uri ?? "nil"
            let size = st.item.presentationSize
            trace("access log: indicated=\(e.indicatedBitrate) observed=\(e.observedBitrate) uri=\(uri) stalls=\(e.numberOfStalls) dropped=\(e.numberOfDroppedVideoFrames) size=\(size.width)x\(size.height)")
        }
        for event in st.logs.onNewEntry(st.item.accessLog(), presentationSize: st.item.presentationSize) { emit(event) }
        if st.ready { emitTracks(st, force: false) }
    }

    private func onErrorLogEntry(_ gen: Int) {
        guard let st = current(gen) else { return }
        if options.trace != nil, let e = st.item.errorLog()?.events.last {
            let comment: String = e.errorComment ?? "nil"
            let uri: String = e.uri ?? "nil"
            trace("error log: status=\(e.errorStatusCode) domain=\(e.errorDomain) comment=\(comment) uri=\(uri)")
        }
        if let event = st.logs.onNewError(st.item.errorLog(), sourceUrl: st.url, now: now()) { emit(event) }
    }

    private func onMediaSelectionChanged(_ gen: Int) {
        guard let st = current(gen), st.ready else { return }
        emitTracks(st, force: false)
    }

    private static func language(_ o: AVMediaSelectionOption) -> String? {
        let tag = o.extendedLanguageTag ?? o.locale?.identifier
        guard let tag, !tag.isEmpty, tag != "und" else { return nil }
        return tag
    }

    private static func roles(_ o: AVMediaSelectionOption, text: Bool) -> [String] {
        var out: [String] = []
        if o.hasMediaCharacteristic(.isMainProgramContent) { out.append("main") }
        if o.hasMediaCharacteristic(.isAuxiliaryContent) { out.append("alternate") }
        if o.hasMediaCharacteristic(.transcribesSpokenDialogForAccessibility) { out.append("caption") }
        if o.hasMediaCharacteristic(.describesVideoForAccessibility) { out.append("description") }
        if o.hasMediaCharacteristic(.describesMusicAndSoundForAccessibility) { out.append(text ? "caption" : "enhanced-audio-intelligibility") }
        if text && o.hasMediaCharacteristic(.containsOnlyForcedSubtitles) { out.append("forced-subtitle") }
        var seen = Set<String>()
        return out.filter { seen.insert($0).inserted }
    }

    private func trackLists(_ st: LoadState) -> EngineTrackLists {
        let selection = st.item.currentMediaSelection
        var audio: [EngineAudioTrack] = []
        if let g = st.audioGroup {
            let selected = selection.selectedMediaOption(in: g)
            for (i, o) in g.options.enumerated() {
                let kind = o.hasMediaCharacteristic(.describesVideoForAccessibility) ? "description"
                    : o.hasMediaCharacteristic(.isAuxiliaryContent) ? "alternate" : "main"
                audio.append(EngineAudioTrack(id: "audio-\(i)", language: Self.language(o), label: o.displayName, kind: kind, roles: Self.roles(o, text: false),
                                              isDefault: g.defaultOption == o, active: selected == o))
            }
        }
        var text: [EngineTextTrack] = []
        if let g = st.textGroup {
            let selected = selection.selectedMediaOption(in: g)
            for (i, o) in g.options.enumerated() {
                let captions = o.hasMediaCharacteristic(.transcribesSpokenDialogForAccessibility) || o.hasMediaCharacteristic(.describesMusicAndSoundForAccessibility)
                text.append(EngineTextTrack(id: "text-\(i)", language: Self.language(o), label: o.displayName, kind: captions ? "captions" : "subtitles",
                                            roles: Self.roles(o, text: true), forced: o.hasMediaCharacteristic(.containsOnlyForcedSubtitles),
                                            isDefault: g.defaultOption == o, active: selected == o))
            }
        }
        let video = st.logs.currentVariant(presentationSize: st.item.presentationSize).map { [$0] } ?? []
        return EngineTrackLists(video: video, audio: audio, text: text)
    }

    private static func same(_ a: EngineTrackLists?, _ b: EngineTrackLists) -> Bool {
        guard let a else { return false }
        return a.video == b.video && a.audio == b.audio && a.text == b.text
    }

    private func emitTracks(_ st: LoadState, force: Bool) {
        let lists = trackLists(st)
        if !force && Self.same(st.lastTracks, lists) { return }
        st.lastTracks = lists
        emit(.tracks(video: lists.video, audio: lists.audio, text: lists.text))
    }

    private static func index(_ id: String, _ prefix: String) -> Int? {
        guard id.hasPrefix(prefix) else { return nil }
        return Int(id.dropFirst(prefix.count))
    }

    // ------------------------------------------------------------------ commands

    public func play() async throws {
        guard player != nil else { throw EngineError(3003, "the avplayer engine is not attached") }
        startPlayback()
    }

    /// play() after the end restarts from the beginning (as the reference's native engine does).
    private func startPlayback() {
        guard let p = player else { return }
        trace("play at \(Self.secs(p.currentTime())) ended=\(loadState?.ended ?? false)")
        pauseRequested = false
        if let st = loadState, st.ended {
            st.ended = false
            seekExactly(.zero)
        }
        p.play()
    }

    /// A seek without completion handler, from synchronous code: in an async function Swift would pick AVPlayer's async
    /// overload of seek(to:toleranceBefore:toleranceAfter:).
    private func seekExactly(_ time: CMTime) {
        player?.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero)
    }

    public func pause() {
        trace("pause at \(Self.secs(player?.currentTime()))")
        pauseRequested = true
        player?.pause()
    }

    public func seek(_ t: Double, _ mode: String) async throws {
        guard let p = player, let st = loadState else { throw EngineError(3003, "the avplayer engine has no source") }
        st.awaitingSeeked = true
        st.ended = false
        st.waiting = false
        st.seekSerial += 1
        let serial = st.seekSerial
        let gen = st.generation
        trace("seek \(serial) to \(t) (\(mode)) from \(Self.secs(p.currentTime()))")
        emit(.seeking(to: t))
        beginSeek(p, t, mode == "fast" ? .positiveInfinity : .zero, gen, serial)
    }

    /// Starts a seek whose completion emits `seeked` (synchronous code: the completion-handler form of AVPlayer.seek).
    private func beginSeek(_ p: AVPlayer, _ t: Double, _ tolerance: CMTime, _ gen: Int, _ serial: Int) {
        let ref = WeakRef(self)
        p.seek(to: CMTime.at(max(0, t)), toleranceBefore: tolerance, toleranceAfter: tolerance) { @Sendable finished in
            onMainQueue { ref.value?.onSeekCompleted(gen, serial, finished) }
        }
    }

    private func onSeekCompleted(_ gen: Int, _ serial: Int, _ finished: Bool) {
        trace("seek \(serial) completed finished=\(finished) at \(Self.secs(player?.currentTime()))")
        guard let st = current(gen), st.seekSerial == serial, st.awaitingSeeked, finished, let p = player else { return }
        st.awaitingSeeked = false
        let pos = p.currentTime().finiteSeconds ?? 0
        st.lastPosition = pos
        emit(.seeked(position: pos))
    }

    public func recover(_ step: RecoveryStep, _ attempt: Int) async throws {
        recoverNow(step)
    }

    /// The §S3 rule-3 ladder on AVPlayer: gap jump and nudge seek 100 ms ahead; reload-segment and reset-pipeline seek
    /// to the current position, which makes AVPlayer drop and refetch its buffer.
    private func recoverNow(_ step: RecoveryStep) {
        guard let p = player, loadState != nil else { return }
        let pos = p.currentTime()
        switch step {
        case .gapJump, .nudge:
            seekExactly(CMTimeAdd(pos, CMTime(value: 100, timescale: 1000)))
        case .reloadSegment, .resetPipeline:
            let playing = p.timeControlStatus != .paused
            p.pause()
            seekExactly(pos)
            if playing { p.play() }
        }
    }

    public func setPlaybackRate(_ r: Double) {
        rate = r
        guard let p = player else { return }
        p.defaultRate = Float(r)
        if p.rate != 0 {
            p.rate = Float(r)
        } else if loadState != nil && r != lastReportedRate {
            lastReportedRate = r
            emit(.rateChange(r))
        }
    }

    public func setVolume(_ v: Double) {
        volume = v
        player?.volume = Float(v)
    }

    public func setMuted(_ m: Bool) {
        muted = m
        player?.isMuted = m
    }

    public func selectVideo(_ id: String) {
        if id == "auto" {
            applyCaps()
            return
        }
        log("info", "selectVideo(\(id)) ignored: AVPlayer picks the variant itself (use setAbrConstraints)")
    }

    public func selectAudio(_ id: String) {
        guard let st = loadState, let g = st.audioGroup, let i = Self.index(id, "audio-"), g.options.indices.contains(i) else { return }
        st.item.select(g.options[i], in: g)
        if st.ready { emitTracks(st, force: false) }
    }

    public func selectText(_ id: String?) {
        guard let st = loadState, let g = st.textGroup else { return }
        if let id {
            guard let i = Self.index(id, "text-"), g.options.indices.contains(i) else { return }
            st.item.select(g.options[i], in: g)
        } else if g.allowsEmptySelection {
            st.item.select(nil, in: g)
        }
        if st.ready { emitTracks(st, force: false) }
    }

    private static func violates(_ v: EngineVideoTrack, _ c: AbrConstraints) -> Bool {
        if let max = c.maxBitrateKbps, let b = v.bitrateKbps, b > max { return true }
        if let max = c.maxHeight, let h = v.height, h > max { return true }
        if let max = c.maxWidth, let w = v.width, w > max { return true }
        return false
    }

    public func setAbrConstraints(_ c: AbrConstraints) {
        caps = c
        if let st = loadState, let v = st.logs.variant, Self.violates(v, c) { st.logs.constraintPending = true }
        applyCaps()
    }

    /// The caps on the current item (§S5.1 rule 4 for native-managed ABR).
    private func applyCaps() {
        guard let item = loadState?.item else { return }
        item.preferredPeakBitRate = max(0, (caps.maxBitrateKbps ?? 0) * 1000)
        if caps.maxWidth != nil || caps.maxHeight != nil {
            item.preferredMaximumResolution = CGSize(width: caps.maxWidth ?? 100_000, height: caps.maxHeight ?? 100_000)
        } else {
            item.preferredMaximumResolution = .zero
        }
        if !warnedCaps && (caps.minBitrateKbps != nil || caps.minHeight != nil || caps.maxFrameRate != nil) {
            warnedCaps = true
            log("info", "minBitrateKbps, minHeight and maxFrameRate cannot be applied to AVPlayer")
        }
    }

    public func setDrmBridge(_ b: DrmBridge) {
        drmBridge = b
    }

    // ------------------------------------------------------------------ snapshot and stats

    private static func range(_ r: CMTimeRange) -> TimeRange? {
        guard let s = r.start.finiteSeconds, let e = r.end.finiteSeconds, e > s else { return nil }
        return TimeRange(s, e)
    }

    public func snapshot() -> EngineSnapshot {
        guard let p = player, let st = loadState else { return .empty }
        let item = st.item
        let size = item.presentationSize
        let pos = p.currentTime().finiteSeconds ?? 0
        return EngineSnapshot(
            position: pos,
            durationSec: st.isLive ? Double.infinity : st.durationSec,
            buffered: item.loadedTimeRanges.compactMap { Self.range($0.timeRangeValue) },
            seekable: item.seekableTimeRanges.last.flatMap { Self.range($0.timeRangeValue) },
            rate: Double(p.rate > 0 ? p.rate : p.defaultRate),
            volume: volume,
            muted: muted,
            latencySec: st.isLive ? liveLatency(st, p) : nil,
            programDateTime: item.currentDate().map { Time.isoMs($0.timeIntervalSince1970 * 1000) },
            paused: p.timeControlStatus == .paused,
            ended: st.ended,
            videoWidth: size.width > 0 ? Double(size.width) : nil,
            videoHeight: size.height > 0 ? Double(size.height) : nil
        )
    }

    public func stats() -> EngineStats {
        guard let p = player, let st = loadState else { return .empty }
        let counters = st.logs.counters(st.item.accessLog())
        let pos = p.currentTime().finiteSeconds ?? 0
        let ahead = st.item.loadedTimeRanges.compactMap { Self.range($0.timeRangeValue) }.first { $0.start <= pos && pos <= $0.end }.map { $0.end - pos }
        return EngineStats(
            bandwidthKbps: st.logs.observedKbps,
            droppedFrames: counters.dropped,
            variant: st.logs.currentVariant(presentationSize: st.item.presentationSize),
            bytesDownloaded: counters.bytes,
            bufferSec: ahead ?? 0,
            latencySec: st.isLive ? liveLatency(st, p) : nil
        )
    }

    // ------------------------------------------------------------------ teardown

    private func teardownLoad() {
        guard let st = loadState else { return }
        for o in st.observations { o.invalidate() }
        st.observations.removeAll()
        for token in st.notifications { NotificationCenter.default.removeObserver(token) }
        st.notifications.removeAll()
        if let metadata = st.metadata {
            metadata.close()
            st.item.remove(metadata.output)
            st.item.remove(metadata.collector)
        }
        st.metadata = nil
        if let pending = st.pending {
            st.pending = nil
            pending.fail(EngineError(9009, "load superseded", fatal: false))
        }
        loadState = nil
    }

    public func unload() async throws {
        let had = loadState != nil
        if had { trace("unload gen=\(loadState?.generation ?? -1) at \(Self.secs(player?.currentTime()))") }
        teardownLoad()
        if had { player?.replaceCurrentItem(with: nil) }
    }

    public func destroy() async throws {
        try await unload()
        for o in playerObservations { o.invalidate() }
        playerObservations.removeAll()
        if let observer = timeObserver { player?.removeTimeObserver(observer) }
        timeObserver = nil
        unsubscribeView?()
        unsubscribeView = nil
        layer?.player = nil
        layer = nil
        player = nil
        drmBridge = nil
        emitter.clear()
    }

    public func on(_ fn: @escaping @MainActor (EngineEvent) -> Void) -> @MainActor () -> Void { emitter.on(fn) }
}

/// Registration of the AVPlayer engine (§S5 EngineFactory, engine ID `avplayer`): preference 100 (the platform-native path)
/// for HLS, progressive and local files; 0 for every other format (DASH until APPLE-8), so the player tries the next
/// engine or fails with 2002.
@MainActor
public final class AVPlayerEngineFactory: EngineFactory {
    public let id = AVPlayerEngine.engineId
    public var capabilities: EngineCapabilities { AVPlayerEngine.engineCapabilities }
    private let options: AVPlayerEngineOptions

    public init(options: AVPlayerEngineOptions = AVPlayerEngineOptions()) {
        self.options = options
    }

    public func canPlay(_ info: SourceInfo, _ platform: PlatformServices) async throws -> Double {
        switch info.format {
        case MediaFormats.hls, MediaFormats.progressive, MediaFormats.local: return 100
        default: return 0
        }
    }

    public func create() -> EngineAdapter { AVPlayerEngine(options: options) }
}
#endif
