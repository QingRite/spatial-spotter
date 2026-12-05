package com.spatialspotter.wear.network

import android.util.Log
import com.spatialspotter.wear.data.ConnectionState
import com.spatialspotter.wear.data.IncomingWatchEvent
import com.spatialspotter.wear.data.WatchProtocol
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.min
import kotlin.random.Random

/**
 * OkHttp WebSocket client for Spatial Spotter `/ws/<ROOM_CODE>/watch`.
 *
 * Protocol guarantees:
 * - Immediately answers backend JSON `PING` with `{"type":"PONG","ts":...}` on the socket callback
 *   so the backend's 15s heartbeat / 40s stale-watch timeout never drops active watches.
 * - Streams `{"type":"WATCH_HR","bpm":...}` to the backend when connected.
 * - Automatically reconnects with exponential backoff unless manually disconnected or shut down.
 */
class WatchWebSocketClient(
    private val client: OkHttpClient = defaultOkHttpClient(),
) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val connectionGeneration = AtomicLong(0L)

    @Volatile
    private var webSocket: WebSocket? = null

    @Volatile
    private var shouldStayConnected: Boolean = false

    @Volatile
    private var currentServerUrl: String = ""

    @Volatile
    private var currentRoomCode: String = "RACK01"

    private var reconnectJob: Job? = null
    private var reconnectAttempt: Int = 0

    private val _connectionState = MutableStateFlow(ConnectionState.DISCONNECTED)
    val connectionState: StateFlow<ConnectionState> = _connectionState.asStateFlow()

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError.asStateFlow()

    private val _activeEndpoint = MutableStateFlow<String?>(null)
    val activeEndpoint: StateFlow<String?> = _activeEndpoint.asStateFlow()

    private val _events = MutableSharedFlow<IncomingWatchEvent>(
        replay = 0,
        extraBufferCapacity = 64,
    )
    val events: SharedFlow<IncomingWatchEvent> = _events.asSharedFlow()

    fun connect(serverUrl: String, roomCode: String) {
        val endpoint = try {
            WatchProtocol.buildWatchWebSocketUrl(serverUrl, roomCode)
        } catch (ex: IllegalArgumentException) {
            _lastError.value = ex.message ?: "Invalid server URL"
            _connectionState.value = ConnectionState.DISCONNECTED
            return
        }

        currentServerUrl = serverUrl.trim()
        currentRoomCode = WatchProtocol.normalizeRoomCode(roomCode)
        shouldStayConnected = true
        reconnectAttempt = 0
        reconnectJob?.cancel()
        reconnectJob = null

        openSocket(endpoint, isReconnect = false)
    }

    fun disconnect(reason: String = "User disconnected") {
        shouldStayConnected = false
        reconnectAttempt = 0
        reconnectJob?.cancel()
        reconnectJob = null
        connectionGeneration.incrementAndGet()

        val ws = webSocket
        webSocket = null
        ws?.close(NORMAL_CLOSURE_CODE, reason)

        _connectionState.value = ConnectionState.DISCONNECTED
        _lastError.value = null
    }

    fun sendHeartRate(bpm: Int): Boolean {
        val ws = webSocket ?: return false
        if (_connectionState.value != ConnectionState.CONNECTED) return false
        return ws.send(WatchProtocol.encodeWatchHr(bpm))
    }

    fun shutdown() {
        disconnect("Client shutdown")
        scope.cancel()
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
    }

    private fun openSocket(endpoint: String, isReconnect: Boolean) {
        val gen = connectionGeneration.incrementAndGet()
        webSocket?.cancel()
        webSocket = null

        _activeEndpoint.value = endpoint
        _connectionState.value = if (isReconnect) {
            ConnectionState.RECONNECTING
        } else {
            ConnectionState.CONNECTING
        }
        _lastError.value = null

        val request = try {
            Request.Builder().url(endpoint).build()
        } catch (ex: IllegalArgumentException) {
            _lastError.value = "Bad URL: ${ex.message ?: endpoint}"
            _connectionState.value = ConnectionState.DISCONNECTED
            shouldStayConnected = false
            return
        }

        Log.d(TAG, "Opening watch WebSocket ($gen): $endpoint")
        webSocket = client.newWebSocket(request, SocketListener(gen))
    }

    private fun scheduleReconnect(gen: Long, errorMessage: String?) {
        if (gen != connectionGeneration.get() || !shouldStayConnected) return
        _lastError.value = errorMessage
        _connectionState.value = ConnectionState.RECONNECTING

        reconnectJob?.cancel()
        val attempt = reconnectAttempt++
        val baseMs = min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * (1L shl min(attempt, 4)))
        val jitterMs = Random.nextLong(0L, 650L)
        val delayMs = baseMs + jitterMs

        reconnectJob = scope.launch {
            delay(delayMs)
            if (gen != connectionGeneration.get() || !shouldStayConnected) return@launch
            val endpoint = runCatching {
                WatchProtocol.buildWatchWebSocketUrl(currentServerUrl, currentRoomCode)
            }.getOrNull() ?: return@launch
            openSocket(endpoint, isReconnect = true)
        }
    }

    private inner class SocketListener(private val gen: Long) : WebSocketListener() {

        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (gen != connectionGeneration.get()) {
                webSocket.close(NORMAL_CLOSURE_CODE, "Superseded")
                return
            }
            reconnectAttempt = 0
            _lastError.value = null
            _connectionState.value = ConnectionState.CONNECTED
            Log.i(TAG, "Watch WebSocket connected ($gen)")
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (gen != connectionGeneration.get()) return
            val event = WatchProtocol.parseIncoming(text) ?: return

            if (event is IncomingWatchEvent.Ping) {
                // Immediately send PONG directly on callback thread to keep backend last_seen fresh
                webSocket.send(WatchProtocol.encodePong())
            }
            _events.tryEmit(event)
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(NORMAL_CLOSURE_CODE, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (gen != connectionGeneration.get()) return
            this@WatchWebSocketClient.webSocket = null
            if (shouldStayConnected) {
                scheduleReconnect(gen, reason.ifBlank { "Closed ($code)" })
            } else {
                _connectionState.value = ConnectionState.DISCONNECTED
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (gen != connectionGeneration.get()) return
            this@WatchWebSocketClient.webSocket = null
            val detail = response?.let { "HTTP ${it.code}" } ?: t.message ?: "Connection failed"
            Log.w(TAG, "Watch WebSocket failure ($gen): $detail")
            if (shouldStayConnected) {
                scheduleReconnect(gen, detail)
            } else {
                _lastError.value = detail
                _connectionState.value = ConnectionState.DISCONNECTED
            }
        }
    }

    companion object {
        private const val TAG = "WatchWebSocketClient"
        private const val NORMAL_CLOSURE_CODE = 1000
        private const val INITIAL_BACKOFF_MS = 1_500L
        private const val MAX_BACKOFF_MS = 15_000L

        fun defaultOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS) // Required for persistent WebSockets
            .writeTimeout(10, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }
}
