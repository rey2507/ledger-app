package com.ledgerapp.sms

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.ledgerapp.sms.data.SecureStore
import com.ledgerapp.sms.sync.SmsApi
import com.ledgerapp.sms.sync.UploadWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Three screens, deliberately:
 *
 *   1. the prominent disclosure (plain language, what is read and why)
 *   2. pairing with the web workspace (one-time code)
 *   3. status, pause/disconnect and the detected list
 *
 * There is no inbox browser and no way to read arbitrary messages from this UI.
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    SmsApp()
                }
            }
        }
    }
}

@Composable
private fun SmsApp() {
    val context = LocalContext.current
    val store = remember { SecureStore(context) }
    val scope = rememberCoroutineScope()

    var session by remember { mutableStateOf(store.session()) }
    var paused by remember { mutableStateOf(store.isPaused()) }
    var permission by remember { mutableStateOf(store.permissionState()) }
    var queueCount by remember { mutableStateOf(store.pending().size) }
    var recent by remember { mutableStateOf(store.recent()) }
    var lastSync by remember { mutableStateOf(store.lastSync()) }

    var understood by remember { mutableStateOf(false) }
    var step by remember { mutableStateOf(if (store.session() == null) 0 else 2) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var serverUrl by remember { mutableStateOf("https://payment-ledger-app-ndyeiw-preview.freebuff.site") }
    var pairingCode by remember { mutableStateOf("") }
    var label by remember { mutableStateOf("Android phone") }

    fun refresh() {
        session = store.session()
        paused = store.isPaused()
        permission = store.permissionState()
        queueCount = store.pending().size
        recent = store.recent()
        lastSync = store.lastSync()
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val state = if (granted) "granted" else "denied"
        store.setPermissionState(state)
        permission = state
        if (granted) {
            store.setPaused(false)
            paused = false
            UploadWorker.schedulePeriodic(context)
            UploadWorker.enqueueNow(context)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = stringResource(R.string.app_name),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.SemiBold,
        )

        when (step) {
            0 -> Disclosure(
                understood = understood,
                onUnderstood = { understood = it },
                onContinue = { step = 1 },
            )

            1 -> Pairing(
                serverUrl = serverUrl,
                onServerUrl = { serverUrl = it },
                code = pairingCode,
                onCode = { pairingCode = it },
                label = label,
                onLabel = { label = it },
                busy = busy,
                error = error,
                onBack = { step = 0 },
                onConnect = {
                    busy = true
                    error = null
                    scope.launch {
                        val result = withContext(Dispatchers.IO) {
                            SmsApi().register(serverUrl, pairingCode, label, "0.1.0")
                        }
                        busy = false
                        if (result.ok && result.token != null && result.deviceId != null) {
                            val base = SmsApi.normaliseServer(serverUrl) ?: serverUrl.trim().trimEnd('/')
                            store.saveSession(
                                SecureStore.Session(
                                    serverUrl = base,
                                    token = result.token,
                                    deviceId = result.deviceId,
                                    businessName = result.businessName ?: "Business",
                                ),
                            )
                            store.setPermissionState("unknown")
                            refresh()
                            step = 2
                            permissionLauncher.launch(Manifest.permission.RECEIVE_SMS)
                        } else {
                            error = result.error ?: "register_failed"
                        }
                    }
                },
            )

            else -> Home(
                session = session,
                paused = paused,
                permission = permission,
                queueCount = queueCount,
                lastSync = lastSync,
                recent = recent,
                onPauseToggle = {
                    store.setPaused(!paused)
                    if (paused) UploadWorker.enqueueNow(context)
                    refresh()
                },
                onDisconnect = {
                    store.clearSession()
                    refresh()
                    step = 0
                },
                onGrantPermission = {
                    permissionLauncher.launch(Manifest.permission.RECEIVE_SMS)
                },
            )
        }

        Text(
            text = stringResource(R.string.privacy_footer),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun Disclosure(understood: Boolean, onUnderstood: (Boolean) -> Unit, onContinue: () -> Unit) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                text = stringResource(R.string.disclosure_title),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(text = stringResource(R.string.disclosure_body), style = MaterialTheme.typography.bodyMedium)
            Text(
                text = stringResource(R.string.disclosure_hindi),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = understood, onCheckedChange = onUnderstood)
                Text(text = stringResource(R.string.disclosure_check), style = MaterialTheme.typography.bodySmall)
            }
            Button(onClick = onContinue, enabled = understood) {
                Text(text = stringResource(R.string.continue_label))
            }
        }
    }
}

@Composable
private fun Pairing(
    serverUrl: String,
    onServerUrl: (String) -> Unit,
    code: String,
    onCode: (String) -> Unit,
    label: String,
    onLabel: (String) -> Unit,
    busy: Boolean,
    error: String?,
    onBack: () -> Unit,
    onConnect: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                text = stringResource(R.string.pair_title),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(text = stringResource(R.string.pair_hint), style = MaterialTheme.typography.bodySmall)
            OutlinedTextField(
                value = serverUrl,
                onValueChange = onServerUrl,
                label = { Text(stringResource(R.string.server_url)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = code,
                onValueChange = onCode,
                label = { Text(stringResource(R.string.pairing_code)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = label,
                onValueChange = onLabel,
                label = { Text(stringResource(R.string.phone_name)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            if (error != null) {
                Text(
                    text = stringResource(R.string.pair_failed),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = onConnect, enabled = !busy && code.isNotBlank()) {
                    if (busy) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(modifier = Modifier.size(6.dp))
                    }
                    Text(text = stringResource(if (busy) R.string.connecting else R.string.connect))
                }
                TextButton(onClick = onBack, enabled = !busy) {
                    Text(text = stringResource(R.string.back)) 
                }
            }
        }
    }
}

@Composable
private fun Home(
    session: SecureStore.Session?,
    paused: Boolean,
    permission: String,
    queueCount: Int,
    lastSync: String?,
    recent: List<SecureStore.RecentItem>,
    onPauseToggle: () -> Unit,
    onDisconnect: () -> Unit,
    onGrantPermission: () -> Unit,
) {
    if (session == null) return

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = stringResource(R.string.home_title),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = stringResource(R.string.connected_to, session.businessName),
                style = MaterialTheme.typography.bodyMedium,
            )
            Text(
                text = stringResource(R.string.status_permission, permission),
                style = MaterialTheme.typography.bodySmall,
            )
            Text(
                text = stringResource(R.string.status_last_sync, lastSync ?: stringResource(R.string.status_never)),
                style = MaterialTheme.typography.bodySmall,
            )
            Text(
                text = stringResource(R.string.status_queued, queueCount),
                style = MaterialTheme.typography.bodySmall,
            )
            if (paused) {
                Text(
                    text = stringResource(R.string.paused_notice),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.tertiary,
                )
            }
            Spacer(modifier = Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onPauseToggle) {
                    Text(text = stringResource(if (paused) R.string.resume else R.string.pause))
                }
                if (permission != "granted") {
                    Button(onClick = onGrantPermission) {
                        Text(text = stringResource(R.string.permission_title))
                    }
                }
            }
            TextButton(onClick = onDisconnect) {
                Text(text = stringResource(R.string.disconnect))
            }
            Text(
                text = stringResource(R.string.disconnect_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = stringResource(R.string.review_on_web),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }

    Text(
        text = stringResource(R.string.detected_title),
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold,
    )
    if (recent.isEmpty()) {
        Text(text = stringResource(R.string.detected_empty), style = MaterialTheme.typography.bodySmall)
    } else {
        recent.take(20).forEach { item ->
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = amountText(item.amountMinor, item.direction),
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(text = statusText(item.status), style = MaterialTheme.typography.bodySmall)
                    }
                    Text(
                        text = item.counterparty ?: item.band?.let { "$it confidence" } ?: "",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
    }
    HorizontalDivider()
}

private fun amountText(minor: Long?, direction: String?): String {
    if (minor == null) return "—"
    val sign = if (direction == "debit") "↑ " else "↓ "
    return sign + "₹" + String.format("%,.2f", minor / 100.0)
}

private fun statusText(status: String): String = when (status) {
    "proposed" -> "Proposed"
    "needs_review" -> "Needs review"
    "recorded" -> "Recorded — unverified"
    "reconciled" -> "Confirmed by statement"
    "duplicate" -> "Already in ledger"
    "dismissed" -> "Ignored"
    "personal" -> "Personal"
    "detected" -> "Detected"
    else -> status
}
