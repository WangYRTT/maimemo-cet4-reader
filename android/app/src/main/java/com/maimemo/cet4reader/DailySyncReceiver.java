package com.maimemo.cet4reader;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class DailySyncReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            DailySyncHelper.scheduleAlarm(context);
            return;
        }
        if (DailySyncHelper.ACTION_DAILY_SYNC.equals(action)) {
            final PendingResult pending = goAsync();
            new Thread(() -> {
                try {
                    DailySyncHelper.runBackgroundSync(context.getApplicationContext());
                } finally {
                    pending.finish();
                }
            }).start();
        }
    }
}
