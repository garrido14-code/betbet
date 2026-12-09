package com.pulso.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.Locale;

/**
 * Hosts the published BetBet site inside a WebView.
 *
 * The page is loaded from https://betbet-1hilb9.freebuff.site/, so a deploy updates the
 * app without shipping a new APK; the shell only adds what a browser lacks here:
 * notifications, vibration, clipboard and share. Being a remote page it needs a
 * network connection, so a failed load shows a retry screen instead of the
 * WebView's default error page.
 *
 * The 2.5 shell had its own origin, so a bank that only ever lived on the device is
 * not carried over. The first launch says so once: an account already keeps the bank
 * on the server, and logging in brings it back.
 */
public class MainActivity extends Activity {

    private static final String SITE_HOST = "betbet-1hilb9.freebuff.site";
    private static final String START_URL = "https://" + SITE_HOST + "/";
    private static final String BG = "#05070A";
    private static final String CHANNEL = "betbet_alerts";
    private static final int NOTIFY_PERMISSION = 42;

    private static final String PREFS = "shell";
    /** Whether the one-time 2.6 note has already been shown. */
    private static final String PREF_NOTICE = "notice26";

    private FrameLayout root;
    private WebView web;
    private View notice;
    private TextView noticeTitle;
    private TextView noticeHint;
    private Button noticeAction;
    /** True while the last main-frame load ended in an error, so the retry screen stays. */
    private boolean failed;
    /** Last back press, for the double-press-to-exit behaviour. */
    private long lastBackPress = 0;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);

        getWindow().setStatusBarColor(Color.parseColor(BG));
        getWindow().setNavigationBarColor(Color.parseColor(BG));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        ensureChannel();

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor(BG));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor(BG));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        web.addJavascriptInterface(new NativeBridge(), "BetBetNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (url != null && SITE_HOST.equals(url.getHost())) {
                    return false;
                }
                openExternally(url);
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) {
                    return;
                }
                view.stopLoading();
                showOffline("Sem ligação ao BetBet",
                        "A app abre o site publicado, por isso precisa de rede. Verifica a ligação e tenta outra vez.");
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (!request.isForMainFrame() || response == null || response.getStatusCode() < 500) {
                    return;
                }
                showOffline("O BetBet não respondeu",
                        "O servidor do jogo está indisponível neste momento. Tenta outra vez dentro de momentos.");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (failed) {
                    return;
                }
                hideNotice();
            }
        });

        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        notice = buildNotice();
        root.addView(notice, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        notice.setVisibility(View.GONE);

        setContentView(root);

        // Always load the site: restoring a WebView history could bring back a failed
        // page with no retry button, and the app keeps its state in localStorage.
        start();
    }

    /** First launch: say what changed once, then open the site. */
    private void start() {
        if (getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(PREF_NOTICE, false)) {
            loadSite();
            return;
        }
        showNotice("BetBet 2.6",
                "Passa a abrir o site publicado: precisa de internet e, sem rede, aparece «Sem ligação» com "
                        + "TENTAR OUTRA VEZ. Se tinhas conta, entra com nickname e PIN e a banca volta do servidor; "
                        + "se era só deste telemóvel, restaura o backup em Conta. Só aparece uma vez.",
                "ENTENDI");
    }

    /**
     * The single way in: clears the notice and loads the site. Every exit from the
     * notice lands here, so no screen can be left without a way forward.
     */
    private void loadSite() {
        if (web == null) {
            return;
        }
        failed = false;
        hideNotice();
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(PREF_NOTICE, true).apply();
        web.loadUrl(START_URL);
    }

    /** Full-screen notice: the retry screen and the one-time 2.6 note. */
    private View buildNotice() {
        float density = getResources().getDisplayMetrics().density;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor(BG));
        // Swallow touches while it covers the page: nothing under it should react.
        box.setClickable(true);
        int pad = Math.round(28 * density);
        box.setPadding(pad, pad, pad, pad);

        noticeTitle = new TextView(this);
        noticeTitle.setTextColor(Color.parseColor("#EEF3F6"));
        noticeTitle.setTextSize(18);
        box.addView(noticeTitle);

        noticeHint = new TextView(this);
        noticeHint.setTextColor(Color.parseColor("#7D8A97"));
        noticeHint.setTextSize(13);
        LinearLayout.LayoutParams hintParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        hintParams.topMargin = Math.round(10 * density);
        box.addView(noticeHint, hintParams);

        noticeAction = new Button(this);
        noticeAction.setOnClickListener(v -> loadSite());
        LinearLayout.LayoutParams actionParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        actionParams.topMargin = Math.round(18 * density);
        box.addView(noticeAction, actionParams);
        return box;
    }

    private void showNotice(String title, String hint, String action) {
        if (notice == null) {
            return;
        }
        noticeTitle.setText(title);
        noticeHint.setText(hint);
        noticeAction.setText(action);
        notice.setVisibility(View.VISIBLE);
        notice.bringToFront();
    }

    private void showOffline(String title, String hint) {
        failed = true;
        showNotice(title, hint, "TENTAR OUTRA VEZ");
    }

    private void hideNotice() {
        if (notice != null) {
            notice.setVisibility(View.GONE);
        }
    }

    private void openExternally(Uri url) {
        if (url == null) {
            return;
        }
        String scheme = url.getScheme() == null ? "" : url.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) {
            return;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url));
        } catch (ActivityNotFoundException ignored) {
            // No browser installed: nothing sensible to do.
        }
    }

    /** ------------------------------------------------------------------ alerts */

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                CHANNEL, "Alertas de jogos", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("Golos e resultados das tuas apostas");
        channel.enableVibration(true);
        nm.createNotificationChannel(channel);
    }

    private void postNotification(String title, String body) {
        ensureChannel();
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pending = PendingIntent.getActivity(this, 0, open, flags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        builder.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title == null ? "BetBet" : title)
                .setContentText(body == null ? "" : body)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .setColor(Color.parseColor("#C9FB4B"));

        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify((int) (System.currentTimeMillis() % 100000), builder.build());
        }
    }

    private void requestNotifyPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 33) {
            return;
        }
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFY_PERMISSION);
    }

    private void vibrateFor(int ms) {
        Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
        if (v == null || !v.hasVibrator()) {
            return;
        }
        int duration = Math.max(8, Math.min(ms <= 0 ? 12 : ms, 120));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            v.vibrate(VibrationEffect.createOneShot(duration, VibrationEffect.DEFAULT_AMPLITUDE));
        } else {
            v.vibrate(duration);
        }
    }

    /** Methods exposed to the page as window.BetBetNative. */
    private class NativeBridge {
        @JavascriptInterface
        public void notify(String title, String body) {
            postNotification(title, body);
        }

        @JavascriptInterface
        public void vibrate(int ms) {
            runOnUiThread(() -> vibrateFor(ms));
        }

        @JavascriptInterface
        public void requestNotifyPermission() {
            runOnUiThread(MainActivity.this::requestNotifyPermissionIfNeeded);
        }

        @JavascriptInterface
        public void copyText(String text) {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("BetBet", text == null ? "" : text));
            }
        }

        @JavascriptInterface
        public String pasteText() {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip() || cm.getPrimaryClip() == null) {
                return "";
            }
            ClipData.Item item = cm.getPrimaryClip().getItemAt(0);
            CharSequence text = item == null ? null : item.coerceToText(MainActivity.this);
            return text == null ? "" : text.toString();
        }

        @JavascriptInterface
        public void shareText(String title, String text) {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_SUBJECT, title == null ? "BetBet" : title);
            send.putExtra(Intent.EXTRA_TEXT, text == null ? "" : text);
            runOnUiThread(() -> startActivity(Intent.createChooser(send, "Guardar backup")));
        }
    }

    @Override
    public void onBackPressed() {
        if (web == null) {
            super.onBackPressed();
            return;
        }
        // Ask the page whether it has something open to close first (a match
        // sheet, a receipt, a notice, ...). The page decides; native only exits
        // when the page says nothing is open and the user presses twice.
        web.evaluateJavascript(
                "(function(){ try { if (typeof window.__betbetHandleBack === 'function') "
                        + "return !!window.__betbetHandleBack(); } catch (e) {} return false; })()",
                value -> {
                    boolean handled = "true".equals(value);
                    if (handled) {
                        return;
                    }
                    // Real browser history (external links) still goes back once.
                    if (web != null && web.canGoBack()) {
                        failed = false;
                        hideNotice();
                        web.goBack();
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastBackPress < 2000) {
                        finish();
                    } else {
                        lastBackPress = now;
                        Toast.makeText(MainActivity.this, "Pressiona de novo para sair", Toast.LENGTH_SHORT).show();
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.setWebViewClient(null);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
