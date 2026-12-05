package com.maimemo.cet4reader;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

public class DailySyncHelper {

    public static final String ACTION_DAILY_SYNC = "com.maimemo.cet4reader.DAILY_SYNC";
    private static final String PREFS_NAME = "maimemo_prefs";
    private static final String KEY_TOKEN = "maimemo_token";
    private static final String KEY_ENABLED = "auto_sync_enabled";
    private static final String KEY_HOUR = "auto_sync_hour";
    private static final String KEY_MINUTE = "auto_sync_minute";
    private static final String SNAPSHOTS_FILE = "bg_daily_snapshots.json";
    private static final String CHANNEL_ID = "maimemo_daily_sync";

    public static void saveConfig(Context ctx, String token, boolean enabled, int hour, int minute) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        sp.edit()
            .putString(KEY_TOKEN, token != null ? token.trim() : "")
            .putBoolean(KEY_ENABLED, enabled)
            .putInt(KEY_HOUR, Math.max(0, Math.min(23, hour)))
            .putInt(KEY_MINUTE, Math.max(0, Math.min(59, minute)))
            .apply();
        scheduleAlarm(ctx);
    }

    public static void scheduleAlarm(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean enabled = sp.getBoolean(KEY_ENABLED, false);
        int hour = sp.getInt(KEY_HOUR, 22);
        int minute = sp.getInt(KEY_MINUTE, 0);

        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Intent intent = new Intent(ctx, DailySyncReceiver.class);
        intent.setAction(ACTION_DAILY_SYNC);
        PendingIntent pi = PendingIntent.getBroadcast(
            ctx,
            2001,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        if (!enabled) {
            am.cancel(pi);
            return;
        }

        Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
        cal.set(Calendar.HOUR_OF_DAY, hour);
        cal.set(Calendar.MINUTE, minute);
        cal.set(Calendar.SECOND, 0);
        if (cal.getTimeInMillis() <= System.currentTimeMillis()) {
            cal.add(Calendar.DAY_OF_MONTH, 1);
        }

        am.setInexactRepeating(
            AlarmManager.RTC_WAKEUP,
            cal.getTimeInMillis(),
            AlarmManager.INTERVAL_DAY,
            pi
        );
    }

    public static String runBackgroundSync(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String token = sp.getString(KEY_TOKEN, "");
        if (token.isEmpty()) return "ERROR: 未配置墨墨 API Token";

        try {
            String progressJson = postJson(
                "https://open.maimemo.com/open/api/v1/memo/study/get_study_progress",
                token,
                "{}"
            );
            String itemsJson = postJson(
                "https://open.maimemo.com/open/api/v1/memo/study/get_today_items",
                token,
                "{\"limit\":1000}"
            );

            JSONObject progRoot = new JSONObject(progressJson);
            if (!progRoot.optBoolean("success", true)) {
                return "ERROR: 墨墨接口返回失败 " + progRoot.optString("errors", "");
            }
            JSONObject progObj = progRoot.optJSONObject("data");
            JSONObject prog = progObj != null ? progObj.optJSONObject("progress") : null;
            int finished = prog != null ? prog.optInt("finished", 0) : 0;
            int total = prog != null ? prog.optInt("total", 0) : 0;

            JSONObject itemsData = new JSONObject(itemsJson).optJSONObject("data");
            JSONArray todayItems = itemsData != null ? itemsData.optJSONArray("today_items") : null;
            if (todayItems == null) return "ERROR: 未能读取 today_items";

            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            sdf.setTimeZone(TimeZone.getTimeZone("Asia/Shanghai"));
            String todayBj = sdf.format(new Date());

            File file = new File(ctx.getFilesDir(), SNAPSHOTS_FILE);
            JSONObject root = new JSONObject();
            if (file.exists()) {
                String existing = readFileUtf8(file);
                if (!existing.isEmpty()) {
                    root = new JSONObject(existing);
                }
            }
            JSONObject entry = new JSONObject();
            entry.put("date", todayBj);
            entry.put("finished", finished);
            entry.put("total", total);
            entry.put("today_items", todayItems);
            entry.put("synced_at", System.currentTimeMillis());
            root.put(todayBj, entry);

            writeFileUtf8(file, root.toString());
            showNotification(ctx, finished, total, todayItems.length());
            return "OK: 已同步今日 " + finished + "/" + total + " 词并发送通知";
        } catch (Exception e) {
            return "ERROR: " + (e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    public static String consumeSnapshots(Context ctx) {
        File file = new File(ctx.getFilesDir(), SNAPSHOTS_FILE);
        if (!file.exists()) return "{}";
        try {
            String content = readFileUtf8(file);
            file.delete();
            return content.isEmpty() ? "{}" : content;
        } catch (Exception e) {
            return "{}";
        }
    }

    private static void showNotification(Context ctx, int finished, int total, int count) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "每日单词同步提醒",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            nm.createNotificationChannel(ch);
        }

        Intent launch = new Intent(ctx, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(
            ctx,
            2002,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(ctx, CHANNEL_ID)
            : new Notification.Builder(ctx);

        builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("今日墨墨单词已自动存档")
            .setContentText("已完成 " + finished + "/" + total + " 词（共拉取 " + count + " 项），点击生成今日四级文章")
            .setContentIntent(pi)
            .setAutoCancel(true);

        nm.notify(3001, builder.build());
    }

    private static String postJson(String urlStr, String token, String body) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(20000);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setDoOutput(true);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (is != null) {
                byte[] buf = new byte[4096];
                int n;
                while ((n = is.read(buf)) != -1) out.write(buf, 0, n);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        } finally {
            conn.disconnect();
        }
    }

    public static String readFileUtf8(File file) throws Exception {
        try (FileInputStream fis = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = fis.read(buf)) != -1) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    public static void writeFileUtf8(File file, String content) throws Exception {
        try (FileOutputStream fos = new FileOutputStream(file, false)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
        }
    }
}
