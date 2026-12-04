package com.ledgerapp.sms.sync

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.ledgerapp.sms.data.SecureStore
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.TimeUnit

/**
 * Uploads the encrypted queue with exponential backoff.
 *
 * The server deduplicates by message fingerprint and by batch key, so a retry
 * after a timeout is safe. A 401 means the device was revoked: the worker stops
 * and clears local authority rather than retrying forever.
 */
class UploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val store = SecureStore(applicationContext)
        val session = store.session() ?: return Result.success()
        if (store.isPaused()) return Result.success()

        val api = SmsApi()
        val granted = ContextCompat.checkSelfPermission(applicationContext, Manifest.permission.RECEIVE_SMS) ==
            PackageManager.PERMISSION_GRANTED
        store.setPermissionState(if (granted) "granted" else "denied")

        if (!granted) {
            // Permission was revoked in Android settings. Stop immediately; the
            // web dashboard shows the device as permission-revoked.
            api.heartbeat(session, "denied", store.pending().size)
            store.setPaused(true)
            store.setLastError("permission_revoked")
            return Result.success()
        }

        api.heartbeat(session, "granted", store.pending().size)
        val queue = store.pending()
        if (queue.isEmpty()) return Result.success()

        val batch = queue.take(50)
        val response = api.upload(session, batch)
        when {
            response.status == 0 -> {
                store.setLastError(response.body)
                return Result.retry()
            }
            response.status == 401 -> {
                store.setLastError("revoked")
                store.setPaused(true)
                return Result.success()
            }
            response.status == 409 -> return Result.success()
            response.status !in 200..299 -> {
                store.setLastError("http_${response.status}")
                return Result.retry()
            }
        }

        val handled = mutableSetOf<String>()
        val recent = mutableListOf<SecureStore.RecentItem>()
        runCatching {
            val json = JSONObject(response.body)
            val results = json.optJSONArray("results") ?: return@runCatching
            for (index in 0 until results.length()) {
                val item = results.optJSONObject(index) ?: continue
                val messageId = item.optString("messageId")
                if (messageId.isBlank()) continue
                handled.add(messageId)
                recent.add(
                    SecureStore.RecentItem(
                        messageId = messageId,
                        status = item.optString("status", "detected"),
                        amountMinor = if (item.isNull("amountMinor")) null else item.optLong("amountMinor"),
                        direction = if (item.isNull("direction")) null else item.optString("direction"),
                        counterparty = if (item.isNull("counterparty")) null else item.optString("counterparty"),
                        band = if (item.isNull("band")) null else item.optString("band"),
                        at = Instant.now().toString(),
                    ),
                )
            }
        }

        store.removePending(handled)
        if (recent.isNotEmpty()) store.addRecent(recent)
        store.setLastSync(Instant.now().toString())
        store.setLastError(null)

        if (store.pending().isNotEmpty()) enqueueNow(applicationContext)
        return Result.success()
    }

    companion object {
        private const val ONE_TIME = "sms-upload-now"
        private const val PERIODIC = "sms-upload-periodic"

        fun enqueueNow(context: Context) {
            val request = OneTimeWorkRequestBuilder<UploadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(ONE_TIME, ExistingWorkPolicy.REPLACE, request)
        }

        fun schedulePeriodic(context: Context) {
            val request = PeriodicWorkRequestBuilder<UploadWorker>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                request,
            )
        }
    }
}
