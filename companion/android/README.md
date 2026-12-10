# Chimera for Android

The Android APK opens the mobile Chimera interface, including console status and power controls, the games library, and the Action Center. Sign in with the same account you use on your Chimera server. The server handles authorization and communicates with the console.

Android 8.0 or later is required. Start with a server that has a certificate trusted by Android. Use **Server address** in the Android menu to select another Chimera server. Switching servers clears the app's previous WebView session. Upload fields open Android's file picker, and downloads from Chimera go to Downloads through Android's download manager. A file the page builds itself (such as an exported avatar) still needs the normal browser. When Chimera could not be reached, the app tries again by itself when you return to it.

Use **Wake PS5** in the Android menu to open Remote Play for the selected PS5. Chimera uses the saved registration and asks for confirmation before sending the wake request. Streaming from the Android app is currently unavailable.

To offer the app through Chimera Server, place the signed APK in `android/` under Chimera's cache directory and name it `Chimera-Android-X.Y.Z.apk`. Signed-in users can download the highest version under **Settings → General**.

## Build

Use [OpenJDK 17](https://learn.microsoft.com/en-us/java/openjdk/download), [Android SDK Platform 35 and Build Tools 35.0.0](https://developer.android.com/tools), and an existing private Android signing key. Keep the signing key and password outside this repository so later APKs can update the installed app. Set `CHIMERA_ANDROID_SIGNING_PASSWORD` in the build process environment.

```powershell
./build.ps1 -Jdk '<JDK directory>' -BuildTools '<SDK build tools directory>' `
  -AndroidJar '<SDK platform directory>/android.jar' -KeyStore '<private key store>' `
  -ServerUrl 'https://chimera.example.org' -OutputApk './out/Chimera-Android.apk'
```

Omit `-ServerUrl` to request the HTTPS server address on first launch. The build runs the origin tests, then signs the APK and verifies the Android package metadata and signature.
