# otome-phone

Otome Phone is a local-first web chat app, also packaged as an Android APK with Capacitor.

## Android APK

Open the repository's **Releases** page on your phone, choose the newest Android release, and download `app-debug.apk`. Push a change to `main` or manually run **Build Android APK** in **Actions** when a new APK is needed.

Local build commands:

```bash
npm install
npm run android:build
```

The generated debug APK is at `android/app/build/outputs/apk/debug/app-debug.apk`.
