package com.ys7554249.otomephone;

import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String HANDLE_BACK_SCRIPT =
        "(function(){try{return JSON.stringify(!!(window.otomeNativeBack&&window.otomeNativeBack()))}catch(e){return 'false'}})()";

    @Override
    protected void load() {
        super.load();
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView != null) {
            webView.getSettings().setTextZoom(100);
        }
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                handleBack();
            }
        });
    }

    private void handleBack() {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) {
            finish();
            return;
        }
        webView.evaluateJavascript(
            HANDLE_BACK_SCRIPT,
            result -> {
                if (!"\"true\"".equals(result)) {
                    finish();
                }
            }
        );
    }
}
