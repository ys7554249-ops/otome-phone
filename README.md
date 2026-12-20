# otome-phone

Otome Phone is a local-first web chat app, also packaged as an Android APK with Capacitor.

## Android APK

Push a change to `main`, or open the repository's **Actions** tab and run **Build Android APK** with **Run workflow**. When the run finishes, download `otome-phone-debug-apk` from the run page and install `app-debug.apk` on an Android phone.

Local build commands:

```bash
npm install
npm run android:build
```

The generated debug APK is at `android/app/build/outputs/apk/debug/app-debug.apk`.
