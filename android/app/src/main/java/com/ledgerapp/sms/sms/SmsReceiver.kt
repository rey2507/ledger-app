package com.ledgerapp.sms.sms

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Telephony
import androidx.core.content.ContextCompat
import com.ledgerapp.sms.data.SecureStore
import com.ledgerapp.sms.sync.UploadWorker
import java.time.Instant

/**
 * Receives new bank messages only.
 *
 * The receiver never reads the inbox, never becomes the default SMS app, and
 * does nothing when the permission has been revoked. Candidate messages go into
 * an encrypted retry queue; a WorkManager job uploads them with backoff, so a
 * dead network never loses a message and an app upgrade never re-sends one.
 */
class SmsReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECEIVE_SMS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            SecureStore(context).setPermissionState("revoked")
            return
        }

        val store = SecureStore(context)
        if (store.isPaused() || store.session() == null) return

        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        // Multipart SMS arrive as several PDUs with the same timestamp.
        val groups = parts.groupBy { it.timestampMillis }
        for ((timestamp, messages) in groups) {
            val sender = messages.firstOrNull()?.originatingAddress ?: continue
            val body = messages.joinToString(separator = "") { it.messageBody ?: "" }
            if (!SmsFilter.isCandidate(sender, body)) continue

            val receivedAt = Instant.ofEpochMilli(timestamp).toString()
            val messageId = "${sender.trim().uppercase()}|$timestamp|${body.hashCode()}"
            store.addPending(
                SecureStore.PendingSms(
                    messageId = messageId,
                    sender = sender.trim(),
                    receivedAtIso = receivedAt,
                    body = body,
                ),
            )
        }

        UploadWorker.enqueueNow(context)
        UploadWorker.schedulePeriodic(context)
    }
}
