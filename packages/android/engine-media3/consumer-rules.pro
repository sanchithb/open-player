# Consumer R8 rules of dev.openplayer:engine-media3 (ANDROID-1 pitfall "R8 consumer rules shipped").
# The engine reaches Media3 only through its public API; Media3 ships its own consumer rules. Keep the factory that
# applications and the conformance agent register by class.
-keep class dev.openplayer.engine.media3.Media3EngineFactory { public <init>(...); }
