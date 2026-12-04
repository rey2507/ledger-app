package com.ledgerapp.sms.sync

import com.ledgerapp.sms.data.SecureStore
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * The only network surface of the companion.
 *
 * Requests carry a device token and the minimum fields needed to parse a
 * message. There is no endpoint here that can post to the ledger, mark a payment
 * verified, or read another business's data.
 */
class SmsApi(
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build(),
) {
    data class HttpResult(val status: Int, val body: String)

    data class RegisterResult(
        val ok: Boolean,
        val token: String? = null,
        val deviceId: String? = null,
        val businessName: String? = null,
        val error: String? = null,
    )

    fun register(serverUrl: String, code: String, label: String, appVersion: String): RegisterResult {
        val base = normaliseServer(serverUrl) ?: return RegisterResult(false, error = "invalid_url")
        val payload = JSONObject()
            .put("code", code)
            .put("label", label)
            .put("platform", "android")
            .put("appVersion", appVersion)
        val request = Request.Builder()
            .url("$base/api/sms/register")
            .post(payload.toString().toRequestBody(JSON))
            .build()
        return try {
            client.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    return RegisterResult(false, error = runCatching {
                        JSONObject(text).optString("error", "register_failed")
                    }.getOrDefault("register_failed"))
                }
                val json = JSONObject(text)
                RegisterResult(
                    ok = true,
                    token = json.optString("token").ifBlank { null },
                    deviceId = json.optString("deviceId").ifBlank { null },
                    businessName = json.optString("businessName").ifBlank { null },
                )
            }
        } catch (error: Exception) {
            RegisterResult(false, error = "network")
        }
    }

    fun upload(session: SecureStore.Session, batch: List<SecureStore.PendingSms>): HttpResult {
        val events = JSONArray()
        for (item in batch) {
            events.put(
                JSONObject()
                    .put("messageId", item.messageId)
                    .put("sender", item.sender)
                    .put("receivedAt", item.receivedAtIso)
                    .put("body", item.body),
            )
        }
        val payload = JSONObject()
            .put("batchKey", UUID.randomUUID().toString())
            .put("events", events)
        return post("/api/sms/events", session, payload)
    }

    fun heartbeat(session: SecureStore.Session, permissionState: String, pending: Int): HttpResult {
        val payload = JSONObject()
            .put("permissionState", permissionState)
            .put("pending", pending)
        return post("/api/sms/heartbeat", session, payload)
    }

    private fun post(path: String, session: SecureStore.Session, payload: JSONObject): HttpResult {
        val base = normaliseServer(session.serverUrl) ?: return HttpResult(0, "invalid_url")
        val request = Request.Builder()
            .url("$base$path")
            .header("Authorization", "Bearer ${session.token}")
            .post(payload.toString().toRequestBody(JSON))
            .build()
        return try {
            client.newCall(request).execute().use { response ->
                HttpResult(response.code, response.body?.string().orEmpty())
            }
        } catch (error: Exception) {
            HttpResult(0, error.message ?: "network")
        }
    }

    companion object {
        private val JSON = "application/json; charset=utf-8".toMediaType()

        /** HTTPS only. A local development build can point at a debug host. */
        fun normaliseServer(raw: String): String? {
            val value = raw.trim().trimEnd('/')
            if (!value.startsWith("https://")) return null
            return value
        }
    }
}
