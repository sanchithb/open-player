package dev.openplayer.engine.media3

import android.content.Context
import dev.openplayer.core.engine.EngineAdapter
import dev.openplayer.core.engine.EngineCapabilities
import dev.openplayer.core.engine.EngineFactory
import dev.openplayer.core.engine.MediaFormats
import dev.openplayer.core.engine.SourceInfo
import dev.openplayer.core.platform.PlatformServices

/**
 * Registration of the Media3 engine (§S5 EngineFactory, engine ID `media3`). Preference 50 (general-purpose engine) for
 * DASH, HLS, progressive files and local URIs (file:, content:); 0 for the formats Media3 is not built with here (MSS,
 * RTSP, MPEG-TS over UDP/RTP, WHEP), which makes the player try the next engine or fail with 2002. Protected sources are
 * accepted: key-system selection and licences are the DRM phase (ANDROID-2).
 */
public class Media3EngineFactory(context: Context, private val options: Media3Options = Media3Options()) : EngineFactory {
    private val appContext: Context = context.applicationContext ?: context

    override val id: String = Media3Engine.ID
    override val capabilities: EngineCapabilities = Media3Engine.CAPABILITIES

    override suspend fun canPlay(info: SourceInfo, platform: PlatformServices): Double = when (info.format) {
        MediaFormats.DASH, MediaFormats.HLS, MediaFormats.PROGRESSIVE, MediaFormats.LOCAL -> 50.0
        else -> 0.0
    }

    override fun create(): EngineAdapter = Media3Engine(appContext, options)
}
