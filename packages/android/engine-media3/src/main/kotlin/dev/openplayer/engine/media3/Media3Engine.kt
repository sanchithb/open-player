package dev.openplayer.engine.media3

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.SurfaceView
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Metadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.common.Tracks
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.dash.manifest.DashManifest
import androidx.media3.exoplayer.hls.HlsManifest
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import androidx.media3.exoplayer.upstream.BandwidthMeter
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.exoplayer.util.EventLogger
import androidx.media3.extractor.metadata.emsg.EventMessage
import dev.openplayer.core.engine.AbrConstraints
import dev.openplayer.core.engine.DrmBridge
import dev.openplayer.core.engine.EngineAdapter
import dev.openplayer.core.engine.EngineCapabilities
import dev.openplayer.core.engine.EngineError
import dev.openplayer.core.engine.EngineEvent
import dev.openplayer.core.engine.EngineEventEmitter
import dev.openplayer.core.engine.EngineLoadRequest
import dev.openplayer.core.engine.EngineLoadResult
import dev.openplayer.core.engine.EnginePreferences
import dev.openplayer.core.engine.EngineServices
import dev.openplayer.core.engine.EngineSnapshot
import dev.openplayer.core.engine.EngineStats
import dev.openplayer.core.engine.EngineTrackLists
import dev.openplayer.core.engine.EngineVideoTrack
import dev.openplayer.core.engine.FilterableEngine
import dev.openplayer.core.engine.MediaFormats
import dev.openplayer.core.engine.RecoverableEngine
import dev.openplayer.core.engine.RequestFilter
import dev.openplayer.core.engine.TimeRange
import dev.openplayer.core.state.RecoveryStep
import dev.openplayer.core.util.Time
import dev.openplayer.core.util.asBoolean
import dev.openplayer.core.util.section
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import java.io.IOException

/** Options of the Media3 engine (shared by every adapter a factory creates). */
public class Media3Options(
    /** OkHttp client for manifests and segments (connection pool, interceptors); null: a client of the engine's own. */
    public val okHttpClient: OkHttpClient? = null,
    /** User-Agent of manifest and segment requests; null: OkHttp's. */
    public val userAgent: String? = null,
    /** Interval of `timeupdate` (and live `latency`) events while a source is loaded: 4 Hz (§S2.2). */
    public val timeUpdateIntervalMs: Double = 250.0,
    /** Media3's bandwidth meter behind the engine's [OpBandwidthMeter]; null: the process-wide DefaultBandwidthMeter. */
    public val bandwidthMeter: BandwidthMeter? = null,
    /** Diagnostics: attach Media3's EventLogger (logcat tag EventLogger) to every player. */
    public val eventLogger: Boolean = false,
)

/**
 * The Media3 engine adapter (§S5; ANDROID-1 "Media3Engine"): ExoPlayer with DefaultMediaSourceFactory over
 * [OpDataSourceFactory] (OkHttp; ResolvingDataSource request filter; per-type timeouts; [OpLoadErrorPolicy] retries),
 * Player.Listener and AnalyticsListener feeding the normalised §S5 events, MetadataOutput and HLS EXT-X-DATERANGE
 * feeding `metadata`, [TrackMapper] for tracks, selection and ABR caps, [Media3Errors] for §S13.2. SurfaceView only.
 *
 * Threading: the adapter is called on the player's thread, which must be a Looper thread (the main thread in apps;
 * [LooperPlayerLoop]); ExoPlayer is built on that looper (its application looper), so every ExoPlayer call and every
 * listener callback happens on the player's thread and events are emitted there.
 *
 * Event rules (proposed for the Android track, see the ANDROID-1 report):
 *  - load() sets the media source and prepares; it returns once `manifestloaded` (the first non-placeholder timeline
 *    window: isLive, durationSec) and `tracks` (the first non-empty Tracks) were emitted, and fails with the mapped
 *    error when ExoPlayer fails first. A negative start position is an offset from the end (VOD, applied when the
 *    timeline is known) or the live edge (MediaItem.LiveConfiguration target offset).
 *  - `waiting` on STATE_BUFFERING, preceded by a `timeupdate` when the position moved since the last one (the §S3
 *    rule-2 debounce then counts from the last advance, not from the last 4 Hz update); `playing` when isPlaying becomes
 *    true; `paused` when playWhenReady becomes false for any reason but the player's own pause() (audio focus loss,
 *    becoming noisy); `seeking {to}` at seek() and `seeked {position}` at the next STATE_READY (or STATE_ENDED);
 *    `timeupdate` every [Media3Options.timeUpdateIntervalMs] while the position changes, and once more (at the duration)
 *    before `ended` on STATE_ENDED; `firstframe` once per load, when a frame has been rendered and the player is
 *    playing, whichever comes second ([FirstFrameGate]; after `playing` when both happen together); `variantchange` on
 *    video downstream-format changes (reason startup | abr | manual, or constraint for the first switch after new caps
 *    excluded the playing variant); `ratechange` on playback-parameter changes; `request` for every completed or failed
 *    load (status 200 for completed loads, the HTTP status or 0 for failures); `bandwidth` from the bandwidth meter;
 *    `latency` (live) with the time updates; `cues` for subtitle cues.
 *  - volume and mute are applied, not echoed (the player emits its own `volumechange`).
 *  - ABR (§S5.1): the caps of the request and setAbrConstraints() through TrackSelectionParameters ([TrackMapper]);
 *    streaming.abr.startBitrateKbps as the start estimate of [OpBandwidthMeter]; streaming.abr.capToViewport as the
 *    viewport (view size × device pixel ratio), applied at load(), at setAbrConstraints() (hot configuration changes of
 *    streaming.abr) and when the view is resized.
 */
@OptIn(UnstableApi::class)
public class Media3Engine(private val context: Context, private val options: Media3Options = Media3Options()) :
    EngineAdapter, FilterableEngine, RecoverableEngine {
    override val id: String = ID
    override val capabilities: EngineCapabilities = CAPABILITIES

    private val emitter = EngineEventEmitter()
    private var services: EngineServices? = null
    private var player: ExoPlayer? = null
    private var bridge: DrmBridge? = null
    private var filter: RequestFilter? = null
    private var caps = AbrConstraints.NONE
    private var volume = 1.0
    private var muted = false
    private var load: LoadState? = null
    private val window = Timeline.Window()
    private val client: OkHttpClient by lazy { options.okHttpClient ?: OkHttpClient() }
    private val meter = OpBandwidthMeter(options.bandwidthMeter ?: DefaultBandwidthMeter.getSingletonInstance(context))
    private var unsubscribeView: (() -> Unit)? = null

    /** Per-load state. */
    private class LoadState(val generation: Int, val url: String, val format: String) {
        var pending: CompletableDeferred<EngineLoadResult>? = CompletableDeferred()
        var manifestEmitted = false
        var tracksEmitted = false
        var isLive = false
        var durationSec: Double? = null
        var lastTracks: EngineTrackLists? = null
        var lastVariant: EngineVideoTrack? = null
        var constraintPending = false
        val firstFrame = FirstFrameGate()
        var awaitingSeeked = false
        var lastPosition = Double.NaN
        var lastLatency = Double.NaN
        var timer: Int? = null
        var negativeStart: Double? = null
        var bandwidthKbps: Double? = null
        var bytes = 0.0
        var decoderName: String? = null
        var manifestTimeMs: Double? = null
        val dateRanges = HashSet<String>()
        /** URI → request type of failed loads (for the error context). */
        val failedLoads = LinkedHashMap<String, String>()
    }

    private val p: ExoPlayer get() = player ?: throw EngineError(3003, "the media3 engine is not attached")

    private fun emit(ev: EngineEvent) {
        if (load == null) return
        emitter.emit(ev)
    }

    private fun now(): Double = services?.clock?.now() ?: 0.0

    // ------------------------------------------------------------------ attach and load

    override suspend fun attach(view: Any?, services: EngineServices) {
        this.services = services
        val looper = Looper.myLooper() ?: Looper.getMainLooper()
        val exo = ExoPlayer.Builder(context)
            .setLooper(looper)
            .setRenderersFactory(DefaultRenderersFactory(context).setEnableDecoderFallback(true))
            .setBandwidthMeter(meter)
            .build()
        meter.attach(Handler(looper))
        exo.addListener(listener)
        exo.addAnalyticsListener(analytics)
        if (options.eventLogger) exo.addAnalyticsListener(EventLogger())
        (view as? SurfaceView)?.let { exo.setVideoSurfaceView(it) }
        player = exo
        unsubscribeView = services.platform.display?.onViewResize { applyViewport() }
    }

    override suspend fun load(req: EngineLoadRequest): EngineLoadResult {
        val exo = p
        val svc = services ?: throw EngineError(3003, "the media3 engine is not attached")
        stopTicker()
        emitter.begin(req.generation)
        val st = LoadState(req.generation, req.url, req.format)
        load = st
        val dsf = OpDataSourceFactory(context, client, req.retry, RequestClassifier(req.url), req.headers, filter, svc.platform.loop, options.userAgent)
        val start = req.startPosition
        val item = MediaItem.Builder().setUri(req.url).apply {
            mimeTypeOf(req.format)?.let { setMimeType(it) }
            if (start != null && start < 0) setLiveConfiguration(MediaItem.LiveConfiguration.Builder().setTargetOffsetMs((-start * 1000).toLong()).build())
        }.build()
        val source = DefaultMediaSourceFactory(context).setDataSourceFactory(dsf).setLoadErrorHandlingPolicy(OpLoadErrorPolicy(req.retry)).createMediaSource(item)
        meter.beginLoad(req.startBitrateKbps)
        exo.trackSelectionParameters = viewport(TrackMapper.withCaps(preferences(req.preferences), req.abr))
        caps = req.abr
        volume = req.volume
        muted = req.muted
        exo.volume = if (muted) 0f else volume.toFloat()
        exo.playbackParameters = PlaybackParameters(req.playbackRate.toFloat())
        exo.playWhenReady = false
        if (start != null && start >= 0) exo.setMediaSource(source, (start * 1000).toLong()) else exo.setMediaSource(source)
        st.negativeStart = start?.takeIf { it < 0 }
        exo.prepare()
        startTicker(st)
        val pending = st.pending ?: throw EngineError(3003, "load superseded")
        return pending.await()
    }

    private fun mimeTypeOf(format: String): String? = when (format) {
        MediaFormats.DASH -> MimeTypes.APPLICATION_MPD
        MediaFormats.HLS -> MimeTypes.APPLICATION_M3U8
        MediaFormats.MSS -> MimeTypes.APPLICATION_SS
        else -> null
    }

    private fun preferences(prefs: EnginePreferences): TrackSelectionParameters {
        val b = p.trackSelectionParameters.buildUpon()
            .clearOverrides()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, prefs.textTrackDefault == "off")
            .setPreferredAudioLanguages(*prefs.audioLanguages.toTypedArray())
            .setPreferredTextLanguages(*(if (prefs.textTrackDefault == "on") prefs.textLanguages else emptyList()).toTypedArray())
        return b.build()
    }

    /** streaming.abr.capToViewport on the parameters (see [TrackMapper.withViewport]). */
    private fun viewport(p: TrackSelectionParameters): TrackSelectionParameters {
        val svc = services ?: return p
        val cap = svc.config().section("streaming").section("abr")["capToViewport"].asBoolean() != false
        val display = svc.platform.display
        val size = display?.viewSize()
        val dpr = svc.platform.device.info().devicePixelRatio.takeIf { it.isFinite() && it > 0 } ?: 1.0
        fun px(v: Double?): Int? = v?.takeIf { it.isFinite() && it > 0 }?.let { Math.round(it * dpr).toInt() }
        return TrackMapper.withViewport(p, cap, px(size?.width), px(size?.height))
    }

    private fun applyViewport() {
        val exo = player ?: return
        exo.trackSelectionParameters = viewport(exo.trackSelectionParameters)
    }

    private fun maybeLoaded(st: LoadState) {
        val pending = st.pending ?: return
        if (!st.manifestEmitted || !st.tracksEmitted) return
        st.pending = null
        pending.complete(EngineLoadResult(format = st.format, isLive = st.isLive, durationSec = st.durationSec, tracks = st.lastTracks))
    }

    // ------------------------------------------------------------------ player events

    private fun onTimeline(timeline: Timeline) {
        val st = load ?: return
        val exo = player ?: return
        if (timeline.isEmpty) return
        timeline.getWindow(exo.currentMediaItemIndex.coerceAtMost(timeline.windowCount - 1), window)
        if (window.isPlaceholder) return
        if (!st.manifestEmitted) {
            st.isLive = window.isLive()
            st.durationSec = if (st.isLive || window.durationMs == C.TIME_UNSET) null else window.durationMs / 1000.0
            st.manifestEmitted = true
            emit(EngineEvent.manifestLoaded(isLive = st.isLive, durationSec = st.durationSec, url = st.url, format = st.format, requestMs = st.manifestTimeMs))
            val neg = st.negativeStart
            if (neg != null && !st.isLive && st.durationSec != null) exo.seekTo((maxOf(0.0, st.durationSec!! + neg) * 1000).toLong())
            maybeLoaded(st)
        }
        emitDateRanges(st, exo)
    }

    /** HLS EXT-X-DATERANGE tags of the current media playlist, once each per load. */
    private fun emitDateRanges(st: LoadState, exo: ExoPlayer) {
        val manifest = exo.currentManifest as? HlsManifest ?: return
        val playlist = manifest.mediaPlaylist
        val zero = when {
            window.windowStartTimeMs != C.TIME_UNSET -> window.windowStartTimeMs.toDouble()
            playlist.hasProgramDateTime -> playlist.startTimeUs / 1000.0
            else -> return
        }
        for (d in DateRangeParser.parseAll(playlist.tags)) {
            if (!st.dateRanges.add("${d.id}@${d.startDateMs}")) continue
            emit(DateRangeParser.toEvent(d, zero))
        }
    }

    private fun onTracks(tracks: Tracks) {
        val st = load ?: return
        if (tracks.groups.isEmpty()) return
        val lists = TrackMapper.lists(tracks, st.lastVariant?.id)
        if (lists == st.lastTracks) return
        st.lastTracks = lists
        emit(EngineEvent.tracks(lists.video, lists.audio, lists.text))
        if (!st.tracksEmitted) {
            st.tracksEmitted = true
            maybeLoaded(st)
        }
    }

    private fun onPlaybackState(state: Int) {
        val st = load ?: return
        val exo = player ?: return
        when (state) {
            Player.STATE_BUFFERING -> {
                // The position reached when waiting begins, so the §S3 rule-2 debounce (200 ms without an advance)
                // counts from the last advance and not from the last 4 Hz timeupdate.
                if (st.manifestEmitted && !st.awaitingSeeked) {
                    val pos = exo.currentPosition / 1000.0
                    if (pos != st.lastPosition) {
                        st.lastPosition = pos
                        emit(EngineEvent.timeUpdate(pos))
                    }
                }
                emit(EngineEvent.waiting())
            }
            Player.STATE_READY -> {
                if (st.awaitingSeeked) {
                    st.awaitingSeeked = false
                    val pos = exo.currentPosition / 1000.0
                    st.lastPosition = pos
                    emit(EngineEvent.seeked(pos))
                }
            }
            Player.STATE_ENDED -> {
                val pos = exo.currentPosition / 1000.0
                if (st.awaitingSeeked) {
                    st.awaitingSeeked = false
                    emit(EngineEvent.seeked(pos))
                }
                val end = st.durationSec ?: pos
                if (end != st.lastPosition) {
                    st.lastPosition = end
                    emit(EngineEvent.timeUpdate(end))
                }
                emit(EngineEvent.ended())
            }
        }
    }

    private fun onError(e: PlaybackException) {
        val st = load ?: return
        val svc = services ?: return
        val failure = Media3Errors.httpFailure(e)
        val uri = failure?.dataSpec?.uri?.toString()
        val requestType = uri?.let { st.failedLoads[it] } ?: st.failedLoads.values.lastOrNull()?.takeIf { failure != null } ?: if (!st.manifestEmitted) "manifest" else null
        val input = Media3Errors.inputOf(e, requestType, svc.platform.device.online())
        val mapping = svc.mapError(input)
        if (mapping != null && mapping.code == null) return
        val code = Media3Errors.codeOf(mapping)
        val message = Media3Errors.messageOf(e)
        if (e.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
            // Recoverable (§S13.3 2007): back to the live edge, reported as a warning.
            emit(EngineEvent.error(code, fatal = false, message = message, platformCode = input.platformCode))
            player?.let {
                it.seekToDefaultPosition()
                it.prepare()
            }
            return
        }
        val err = EngineError(code, message, platformCode = input.platformCode, httpStatus = input.httpStatus, url = uri, requestType = requestType, fatal = true, cause = e)
        val pending = st.pending
        if (pending != null) {
            st.pending = null
            stopTicker()
            pending.completeExceptionally(err)
        } else {
            emit(EngineEvent.error(err))
        }
    }

    private fun onMetadata(metadata: Metadata) {
        val st = load ?: return
        val exo = player ?: return
        val t = if (metadata.presentationTimeUs != C.TIME_UNSET) metadata.presentationTimeUs / 1_000_000.0 else exo.currentPosition / 1000.0
        val zero = currentWindowStartMs(exo)
        val events = MetadataBridge.events(metadata, t, { s -> zero?.let { Time.isoMs(it + s * 1000) } }) { e -> fromManifest(exo, e) }
        if (st.manifestEmitted) for (ev in events) emit(ev)
    }

    private fun currentWindowStartMs(exo: ExoPlayer): Double? {
        val tl = exo.currentTimeline
        if (tl.isEmpty) return null
        tl.getWindow(exo.currentMediaItemIndex.coerceAtMost(tl.windowCount - 1), window)
        return if (window.windowStartTimeMs != C.TIME_UNSET) window.windowStartTimeMs.toDouble() else null
    }

    /** True when the current DASH manifest declares an EventStream holding this event (Media3 delivers both as EventMessage). */
    private fun fromManifest(exo: ExoPlayer, e: EventMessage): Boolean {
        val m = exo.currentManifest as? DashManifest ?: return false
        for (i in 0 until m.periodCount) {
            for (s in m.getPeriod(i).eventStreams) {
                if (s.schemeIdUri == e.schemeIdUri && s.value == e.value && s.events.any { it.id == e.id }) return true
            }
        }
        return false
    }

    private fun onCues(cues: CueGroup) {
        val exo = player ?: return
        if (cues.cues.isEmpty()) return
        val group = exo.currentTracks.groups.withIndex().firstOrNull { it.value.type == C.TRACK_TYPE_TEXT && it.value.isSelected }
        val trackId = group?.value?.mediaTrackGroup?.id?.ifEmpty { "group-${group.index}" } ?: "text"
        val t = if (cues.presentationTimeUs != C.TIME_UNSET) cues.presentationTimeUs / 1_000_000.0 else exo.currentPosition / 1000.0
        emit(EngineEvent.cues(trackId, cues.cues.map { c -> JsonObject(linkedMapOf("text" to JsonPrimitive(c.text?.toString() ?: ""), "startTime" to JsonPrimitive(t))) }))
    }

    private val listener = object : Player.Listener {
        override fun onTimelineChanged(timeline: Timeline, reason: Int) = onTimeline(timeline)
        override fun onTracksChanged(tracks: Tracks) = onTracks(tracks)
        override fun onPlaybackStateChanged(playbackState: Int) = onPlaybackState(playbackState)
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (!isPlaying) return
            emit(EngineEvent.playing())
            if (load?.firstFrame?.onPlaying() == true) emit(EngineEvent.firstFrame(now()))
        }
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            if (!playWhenReady && reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) emit(EngineEvent.paused())
        }
        override fun onRenderedFirstFrame() {
            if (load?.firstFrame?.onRendered(player?.isPlaying == true) == true) emit(EngineEvent.firstFrame(now()))
        }
        override fun onPlayerError(error: PlaybackException) = onError(error)
        override fun onMetadata(metadata: Metadata) = this@Media3Engine.onMetadata(metadata)
        override fun onCues(cueGroup: CueGroup) = this@Media3Engine.onCues(cueGroup)
        override fun onPlaybackParametersChanged(playbackParameters: PlaybackParameters) = emit(EngineEvent.rateChange(playbackParameters.speed.toDouble()))
    }

    private val analytics = object : AnalyticsListener {
        override fun onLoadCompleted(eventTime: AnalyticsListener.EventTime, loadEventInfo: LoadEventInfo, mediaLoadData: MediaLoadData) {
            val st = load ?: return
            st.bytes += loadEventInfo.bytesLoaded.toDouble()
            if (mediaLoadData.dataType == C.DATA_TYPE_MANIFEST && st.manifestTimeMs == null) st.manifestTimeMs = loadEventInfo.loadDurationMs.toDouble()
            emit(
                EngineEvent.request(
                    requestType = Media3Errors.requestTypeOf(mediaLoadData.dataType), url = loadEventInfo.uri.toString(), status = 200,
                    startTs = now() - loadEventInfo.loadDurationMs, durationMs = loadEventInfo.loadDurationMs.toDouble(),
                    bytes = loadEventInfo.bytesLoaded.toDouble(), cdnHost = loadEventInfo.uri.host,
                ),
            )
        }

        override fun onLoadError(eventTime: AnalyticsListener.EventTime, loadEventInfo: LoadEventInfo, mediaLoadData: MediaLoadData, error: IOException, wasCanceled: Boolean) {
            val st = load ?: return
            val type = Media3Errors.requestTypeOf(mediaLoadData.dataType)
            st.failedLoads[loadEventInfo.uri.toString()] = type
            st.failedLoads[loadEventInfo.dataSpec.uri.toString()] = type
            emit(
                EngineEvent.request(
                    requestType = type, url = loadEventInfo.uri.toString(), status = Media3Errors.httpError(error)?.responseCode ?: 0,
                    startTs = now() - loadEventInfo.loadDurationMs, durationMs = loadEventInfo.loadDurationMs.toDouble(),
                    bytes = loadEventInfo.bytesLoaded.toDouble(), cdnHost = loadEventInfo.uri.host,
                ),
            )
        }

        override fun onBandwidthEstimate(eventTime: AnalyticsListener.EventTime, totalLoadTimeMs: Int, totalBytesLoaded: Long, bitrateEstimate: Long) {
            val st = load ?: return
            val kbps = bitrateEstimate / 1000.0
            st.bandwidthKbps = kbps
            emit(EngineEvent.bandwidth(kbps))
        }

        override fun onDownstreamFormatChanged(eventTime: AnalyticsListener.EventTime, mediaLoadData: MediaLoadData) {
            val st = load ?: return
            val exo = player ?: return
            val f = mediaLoadData.trackFormat ?: return
            val video = mediaLoadData.trackType == C.TRACK_TYPE_VIDEO || (mediaLoadData.trackType == C.TRACK_TYPE_DEFAULT && MimeTypes.isVideo(f.sampleMimeType))
            if (!video) return
            val id = TrackMapper.videoIdOf(exo.currentTracks, f) ?: f.id ?: "video"
            if (st.lastVariant?.id == id) return
            val to = TrackMapper.videoTrack(f, id, true)
            val reason = if (st.constraintPending) "constraint" else when (mediaLoadData.trackSelectionReason) {
                C.SELECTION_REASON_INITIAL -> "startup"
                C.SELECTION_REASON_MANUAL -> "manual"
                else -> "abr"
            }
            st.constraintPending = false
            emit(EngineEvent.variantChange(st.lastVariant, to, reason))
            st.lastVariant = to
        }

        override fun onVideoDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
            load?.decoderName = decoderName
        }
    }

    // ------------------------------------------------------------------ time updates

    private fun startTicker(st: LoadState) {
        val svc = services ?: return
        st.timer = svc.clock.setTimer(options.timeUpdateIntervalMs) { tick(st) }
    }

    private fun stopTicker() {
        val st = load ?: return
        st.timer?.let { services?.clock?.clearTimer(it) }
        st.timer = null
    }

    private fun tick(st: LoadState) {
        st.timer = null
        if (load !== st) return
        val exo = player ?: return
        if (st.manifestEmitted && !st.awaitingSeeked && (exo.playbackState == Player.STATE_READY || exo.playbackState == Player.STATE_BUFFERING)) {
            val pos = exo.currentPosition / 1000.0
            if (pos != st.lastPosition) {
                st.lastPosition = pos
                emit(EngineEvent.timeUpdate(pos))
            }
            if (exo.isCurrentMediaItemLive) {
                val offset = exo.currentLiveOffset
                if (offset != C.TIME_UNSET) {
                    val sec = offset / 1000.0
                    if (Math.abs(sec - st.lastLatency) >= 0.1 || st.lastLatency.isNaN()) {
                        st.lastLatency = sec
                        emit(EngineEvent.latency(sec))
                    }
                }
            }
        }
        if (load === st) st.timer = services?.clock?.setTimer(options.timeUpdateIntervalMs) { tick(st) }
    }

    // ------------------------------------------------------------------ commands

    override suspend fun play() {
        p.play()
    }

    override fun pause() {
        player?.pause()
    }

    override suspend fun seek(t: Double, mode: String) {
        val exo = p
        val st = load
        exo.setSeekParameters(if (mode == "fast") SeekParameters.CLOSEST_SYNC else SeekParameters.EXACT)
        st?.awaitingSeeked = true
        emit(EngineEvent.seeking(t))
        exo.seekTo((maxOf(0.0, t) * 1000).toLong())
    }

    override suspend fun recover(step: RecoveryStep, attempt: Int) {
        val exo = p
        val pos = exo.currentPosition
        when (step) {
            RecoveryStep.GAP_JUMP, RecoveryStep.NUDGE -> exo.seekTo(pos + 100)
            RecoveryStep.RELOAD_SEGMENT -> exo.seekTo(pos)
            RecoveryStep.RESET_PIPELINE -> {
                val playing = exo.playWhenReady
                exo.stop()
                exo.prepare()
                exo.seekTo(pos)
                exo.playWhenReady = playing
            }
        }
    }

    override fun setPlaybackRate(r: Double) {
        player?.playbackParameters = PlaybackParameters(r.toFloat())
    }

    override fun setVolume(v: Double) {
        volume = v
        if (!muted) player?.volume = v.toFloat()
    }

    override fun setMuted(m: Boolean) {
        muted = m
        player?.volume = if (m) 0f else volume.toFloat()
    }

    override fun selectVideo(id: String) {
        val exo = player ?: return
        if (id == "auto") {
            exo.trackSelectionParameters = TrackMapper.autoVideo(exo.trackSelectionParameters)
            return
        }
        val (group, index) = TrackMapper.findVideo(exo.currentTracks, id) ?: return
        exo.trackSelectionParameters = TrackMapper.selectVideo(exo.trackSelectionParameters, group, index)
    }

    override fun selectAudio(id: String) {
        val exo = player ?: return
        val group = TrackMapper.findGroup(exo.currentTracks, C.TRACK_TYPE_AUDIO, id) ?: return
        exo.trackSelectionParameters = TrackMapper.selectGroup(exo.trackSelectionParameters, C.TRACK_TYPE_AUDIO, group)
    }

    override fun selectText(id: String?) {
        val exo = player ?: return
        if (id == null) {
            exo.trackSelectionParameters = TrackMapper.disableText(exo.trackSelectionParameters)
            return
        }
        val group = TrackMapper.findGroup(exo.currentTracks, C.TRACK_TYPE_TEXT, id) ?: return
        exo.trackSelectionParameters = TrackMapper.selectGroup(exo.trackSelectionParameters, C.TRACK_TYPE_TEXT, group)
    }

    override fun setAbrConstraints(c: AbrConstraints) {
        caps = c
        val exo = player ?: return
        load?.let { st -> st.lastVariant?.let { if (TrackMapper.violates(it, c)) st.constraintPending = true } }
        exo.trackSelectionParameters = viewport(TrackMapper.withCaps(exo.trackSelectionParameters, c))
    }

    override fun setDrmBridge(b: DrmBridge) {
        bridge = b
    }

    override fun setRequestFilter(f: RequestFilter?) {
        filter = f
    }

    override fun snapshot(): EngineSnapshot {
        val exo = player ?: return EngineSnapshot.EMPTY
        val pos = exo.currentPosition / 1000.0
        val live = exo.isCurrentMediaItemLive
        val durationMs = exo.duration
        val buffered = exo.bufferedPosition / 1000.0
        val start = currentWindowStartMs(exo)
        val size = exo.videoSize
        return EngineSnapshot(
            position = pos,
            durationSec = if (live) Double.POSITIVE_INFINITY else if (durationMs == C.TIME_UNSET) null else durationMs / 1000.0,
            buffered = if (buffered > pos) listOf(TimeRange(pos, buffered)) else emptyList(),
            seekable = if (durationMs == C.TIME_UNSET) null else TimeRange(0.0, durationMs / 1000.0),
            rate = exo.playbackParameters.speed.toDouble(),
            volume = volume,
            muted = muted,
            latencySec = if (live && exo.currentLiveOffset != C.TIME_UNSET) exo.currentLiveOffset / 1000.0 else null,
            programDateTime = start?.let { Time.isoMs(it + exo.currentPosition) },
            paused = !exo.playWhenReady,
            ended = exo.playbackState == Player.STATE_ENDED,
            videoWidth = size.width.takeIf { it > 0 }?.toDouble(),
            videoHeight = size.height.takeIf { it > 0 }?.toDouble(),
        )
    }

    override fun stats(): EngineStats {
        val exo = player ?: return EngineStats.EMPTY
        val st = load ?: return EngineStats.EMPTY
        val counters = exo.videoDecoderCounters
        val pos = exo.currentPosition
        return EngineStats(
            bandwidthKbps = st.bandwidthKbps,
            decodedFrames = counters?.renderedOutputBufferCount?.toDouble(),
            droppedFrames = counters?.droppedBufferCount?.toDouble(),
            variant = st.lastVariant,
            bytesDownloaded = st.bytes.takeIf { it > 0 },
            decoderName = st.decoderName,
            bufferSec = maxOf(0.0, (exo.bufferedPosition - pos) / 1000.0),
            latencySec = if (exo.isCurrentMediaItemLive && exo.currentLiveOffset != C.TIME_UNSET) exo.currentLiveOffset / 1000.0 else null,
            manifestTimeMs = st.manifestTimeMs,
        )
    }

    override suspend fun unload() {
        stopTicker()
        load?.pending?.completeExceptionally(EngineError(9009, "load superseded by unload()", fatal = false))
        load = null
        player?.let {
            it.stop()
            it.clearMediaItems()
        }
    }

    override suspend fun destroy() {
        unload()
        unsubscribeView?.invoke()
        unsubscribeView = null
        meter.detach()
        player?.release()
        player = null
        emitter.clear()
    }

    override fun on(fn: (EngineEvent) -> Unit): () -> Unit = emitter.on(fn)

    public companion object {
        public const val ID: String = "media3"

        /** §S5 capability flags of the Media3 engine at ANDROID-1 (DRM, PiP, low latency and the ABR port come later). */
        public val CAPABILITIES: EngineCapabilities = EngineCapabilities(
            networkHooks = true,
            requestTimings = true,
            inbandEvents = true,
            scte35 = true,
            cea608 = true,
        )
    }
}
