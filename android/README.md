# Android app (TWA)

A Trusted Web Activity: a thin Android wrapper that opens https://www.sayyarti.online full screen. App updates come
from the website, so a new bundle is only needed to change the wrapper itself (name, icon, colours, version).

- Package name: `online.sayyarti.app` (permanent once on Google Play)
- Generated with `@bubblewrap/core` 1.24.1 from the site's web manifest (same package and key as the earlier
  PWABuilder package); `jcenter()` replaced with Google's Maven Central mirror; `targetSdkVersion` 36.
- Signing: the PWABuilder upload key `signing.keystore` (alias `my-key-alias`) is **not in the repo**. The owner keeps
  it and `signing-key-info.txt`. Its SHA-256 is in `public/.well-known/assetlinks.json`.

## Build on GitHub (Google Play)

`.github/workflows/android-play.yml` builds a signed `app-release.aab` on every push to `main` that touches
`android/`, and on demand (Actions → Android Play bundle → Run workflow), and pushes it to the `play-build` branch as
`sayyarti-play.aab`. versionCode is the run number + 1. Repository secrets:

- `SAYYARTI_UPLOAD_KEYSTORE_BASE64`: `signing.keystore`, base64-encoded on one line
- `SAYYARTI_UPLOAD_KEYSTORE_PASSWORD`: the key store password from `signing-key-info.txt` (the key password is the same)

After the first Play upload, add Play's **app signing key** SHA-256 (Play Console → Setup → App signing) as a second
fingerprint in `public/.well-known/assetlinks.json`, keeping this one, or the Play version shows a browser bar.
