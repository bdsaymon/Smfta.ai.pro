package com.smfta.aipro;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // No WebView permission code is added here on purpose.
    //
    // Microphone in the WebView is already handled by Capacitor 8.6.3 itself:
    // BridgeWebChromeClient.onPermissionRequest() (node_modules/@capacitor/android,
    // capacitor/src/main/java/com/getcapacitor/BridgeWebChromeClient.java) maps
    // the WebView AUDIO_CAPTURE resource to the RECORD_AUDIO (+ MODIFY_AUDIO_SETTINGS)
    // runtime permission, asks the user, and grants the WebView request when allowed.
    // The only thing the app must provide is the RECORD_AUDIO declaration in
    // AndroidManifest.xml — without it Android auto-denies the runtime request.
    //
    // Do NOT install a custom WebChromeClient here to "grant" the mic: Bridge
    // sets its own client (Bridge.java), and replacing it would break Capacitor's
    // file chooser, JS dialogs and geolocation prompts.
}
