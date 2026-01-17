# Sunday Android TWA

This folder contains the Android Trusted Web Activity wrapper for the Sunday
Recipe Library.

- Package ID: `com.antoinecanard.sundayrecipelibrary`
- Launch URL: `https://mac-mini-de-antoine.tail6086c9.ts.net/recipes/`
- Digital Asset Links are served at the tailnet root from
  `idea-radar/public/.well-known/assetlinks.json`.

The app runs the hosted PWA; recipes remain in local browser storage unless the
user signs in and enables Firebase sync. Android devices must be connected to
the same Tailscale network to open the app.

## Build and install

The private debug APK is copied to `../public/sunday-recipe-library.apk`,
included in the production build, and linked from the recipe app's top bar.

```sh
npm run android:debug
```

To install it on a connected Android device:

```sh
npm run android:install
```

This is a debug-signed private test build, not a Play Store release. The debug
certificate is associated with the package in `assetlinks.json`. For a release
build, use a separately managed signing key and add its fingerprint to that
file. Play Store distribution requires a public HTTPS domain.
