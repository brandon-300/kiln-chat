package app.kiln.chat

import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Environment
import android.os.Looper
import android.os.StatFs
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class KilnBridge(private val webView: WebView) {
    var onFile: ((mode: String, file: File, mime: String, name: String) -> Unit)? = null
    var onPermit: ((Array<String>, (Boolean) -> Unit) -> Unit)? = null
    var onCapture: ((id: String, camera: Boolean) -> Unit)? = null
    var onLocation: ((id: String, precise: Boolean) -> Unit)? = null
    private val calls = ConcurrentHashMap<String, okhttp3.Call>()
    private val shares = ConcurrentHashMap<String, ShareWrite>()
    private val pool: ExecutorService = Executors.newFixedThreadPool(2)
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(120, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(true)
        .build()
        .also {
            it.dispatcher.maxRequests = 4
            it.dispatcher.maxRequestsPerHost = 2
        }

    fun shutdown() {
        calls.values.forEach { runCatching { it.cancel() } }
        calls.clear()
        shares.values.forEach { write ->
            runCatching { write.stream.close() }
            runCatching { write.file.delete() }
        }
        shares.clear()
        pool.shutdownNow()
        client.dispatcher.cancelAll()
    }

    @JavascriptInterface
    fun shareStart(id: String, name: String, mime: String, mode: String) {
        if (!FILE_ID.matches(id)) return
        val previous = shares.remove(id)
        if (previous != null) {
            runCatching { previous.stream.close() }
            runCatching { previous.file.delete() }
        }
        val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(60).ifBlank { "file" }
        val dir = File(webView.context.cacheDir, "share").apply { mkdirs() }
        val file = File(dir, "$id-$safe")
        shares[id] = ShareWrite(file, FileOutputStream(file), mime.ifBlank { "application/octet-stream" }.take(80), safe, if (mode == "save") "save" else "share")
    }

    @JavascriptInterface
    fun shareChunk(id: String, b64: String) {
        val write = shares[id] ?: return
        if (!FILE_ID.matches(id) || b64.length > 400_000 || write.size > 80_000_000) return
        val bytes = runCatching { Base64.decode(b64, Base64.DEFAULT) }.getOrNull() ?: return
        synchronized(write) {
            if (write.size + bytes.size > 80_000_000) return
            write.stream.write(bytes)
            write.size += bytes.size
        }
    }

    @JavascriptInterface
    fun shareFinish(id: String) {
        val write = shares.remove(id) ?: return
        runCatching { write.stream.close() }
        webView.post { onFile?.invoke(write.mode, write.file, write.mime, write.name) }
    }

    @JavascriptInterface
    fun kilnTool(id: String, name: String, argsJson: String): String = runTool(id, name, argsJson)

    @JavascriptInterface
    fun tool(id: String, name: String, argsJson: String): String = runTool(id, name, argsJson)

    private fun runTool(id: String, name: String, argsJson: String): String {
        if (!ID.matches(id)) return fail("That request is not valid.")
        if (name.length > 40 || argsJson.length > 2000) return reject(id, "That request is not valid.")
        val args = runCatching { JSONObject(argsJson.ifBlank { "{}" }) }.getOrElse {
            return reject(id, "That request is not valid.")
        }
        return when (name) {
            "get_device_info" -> runCatching { deviceInfo() }.getOrElse { fail("The phone could not run that request.") }
            "get_clipboard" -> onMain { clipboard() }
            "list_files" -> {
                listFiles(id, args)
                ""
            }
            "get_location" -> {
                webView.post {
                    if (!only(args, setOf("accuracy")) || dirty(args)) reply(id, fail("That request was rejected."))
                    else onLocation?.invoke(id, args.optString("accuracy") == "precise") ?: reply(id, fail("Location is not available."))
                }
                ""
            }
            "pick_image" -> {
                webView.post {
                    if (!plain(args)) reply(id, fail("That request was rejected."))
                    else onCapture?.invoke(id, false) ?: reply(id, fail("The photo picker is not available."))
                }
                ""
            }
            "take_photo" -> {
                webView.post {
                    if (!plain(args)) reply(id, fail("That request was rejected."))
                    else onCapture?.invoke(id, true) ?: reply(id, fail("The camera is not available."))
                }
                ""
            }
            else -> reject(id, "That tool is not available.")
        }
    }

    private fun reject(id: String, message: String): String {
        val error = fail(message)
        reply(id, error)
        return error
    }

    private fun onMain(block: () -> String): String {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return runCatching { block() }.getOrElse { fail("The phone could not run that request.") }
        }
        val gate = CountDownLatch(1)
        val box = arrayOf("")
        webView.post {
            box[0] = runCatching { block() }.getOrElse { fail("The phone could not run that request.") }
            gate.countDown()
        }
        if (!gate.await(2, TimeUnit.SECONDS)) return fail("That request timed out.")
        return box[0].ifBlank { fail("That request timed out.") }
    }

    fun replyTool(id: String, json: String) = reply(id, json)

    fun replyError(id: String, message: String) = reply(id, fail(message))

    fun readImage(id: String, uri: Uri) {
        pool.execute {
            reply(id, runCatching { jpegJson(uri) }.getOrElse { fail("Couldn't read that photo.") })
        }
    }

    fun locate(id: String, precise: Boolean) {
        pool.execute {
            reply(id, runCatching { placeNow(precise) }.getOrElse { fail("Couldn't read the location.") })
        }
    }

    private fun reply(id: String, json: String) {
        if (!ID.matches(id)) return
        val body = if (json.length > 360_000) fail("That result is too large for this phone.") else json
        val encoded = Base64.encodeToString(body.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        webView.post {
            runCatching { webView.evaluateJavascript("window.__kilnTool&&window.__kilnTool(${js(id)},${js(encoded)})", null) }
        }
    }

    private fun fail(message: String): String {
        return JSONObject().put("ok", false).put("error", message.take(180)).toString()
    }

    private fun plain(args: JSONObject): Boolean = args.length() == 0 && !dirty(args)

    private fun only(args: JSONObject, allowed: Set<String>): Boolean {
        val keys = args.keys()
        while (keys.hasNext()) if (keys.next() !in allowed) return false
        return true
    }

    private fun dirty(args: JSONObject): Boolean {
        val raw = args.toString()
        return raw.contains("..") || raw.contains("content:") || raw.contains("file:") || raw.contains("/data/") || raw.contains("sms:")
    }

    private fun deviceInfo(): String {
        val ctx = webView.context
        val battery = ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        val percent = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val stat = StatFs(Environment.getDataDirectory().path)
        val info = JSONObject()
            .put("ok", true)
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(60))
            .put("android", Build.VERSION.RELEASE.take(16))
            .put("sdk", Build.VERSION.SDK_INT)
            .put("freeBytes", stat.availableBytes.coerceAtLeast(0))
        if (percent in 0..100) info.put("battery", percent)
        return info.toString()
    }

    private fun clipboard(): String {
        val manager = webView.context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = runCatching { manager.primaryClip }.getOrNull()
        val text = if (clip == null || clip.itemCount == 0) "" else clip.getItemAt(0).text?.toString().orEmpty()
        val info = JSONObject().put("ok", true).put("text", text.take(4000))
        if (text.length > 4000) info.put("truncated", true)
        if (text.isEmpty()) info.put("note", "Clipboard has no plain text.")
        return info.toString()
    }

    private fun listFiles(id: String, args: JSONObject) {
        val folder = args.optString("folder", "both")
        if (!only(args, setOf("folder")) || dirty(args) || (folder != "downloads" && folder != "documents" && folder != "both")) {
            reply(id, fail("That folder is not available."))
            return
        }
        if (Build.VERSION.SDK_INT <= 32) {
            webView.post {
                onPermit?.invoke(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)) { granted ->
                    if (!granted) reply(id, fail("Storage permission was denied."))
                    else pool.execute { reply(id, runCatching { queryFiles(folder) }.getOrElse { fail("Couldn't list those files.") }) }
                } ?: reply(id, fail("Storage is not available."))
            }
            return
        }
        pool.execute { reply(id, runCatching { queryFiles(folder) }.getOrElse { fail("Couldn't list those files.") }) }
    }

    private fun queryFiles(folder: String): String {
        val items = JSONArray()
        val resolver = webView.context.contentResolver
        if (folder == "downloads" || folder == "both") runCatching { readRows(resolver, downloadUri(), null, null, items) }
        if ((folder == "documents" || folder == "both") && items.length() < 50) runCatching { readRows(resolver, documentUri(), documentSelection(), documentArgs(), items) }
        val info = JSONObject().put("ok", true).put("folder", folder).put("files", items)
        if (items.length() == 0) info.put("note", "No files were shared from that folder.")
        return info.toString()
    }

    private fun downloadUri(): Uri {
        return if (Build.VERSION.SDK_INT >= 29) MediaStore.Downloads.EXTERNAL_CONTENT_URI else MediaStore.Files.getContentUri("external")
    }

    private fun documentUri(): Uri = MediaStore.Files.getContentUri(if (Build.VERSION.SDK_INT >= 29) MediaStore.VOLUME_EXTERNAL else "external")

    private fun documentSelection(): String {
        return if (Build.VERSION.SDK_INT >= 29) "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?" else "${MediaStore.MediaColumns.DATA} LIKE ?"
    }

    private fun documentArgs(): Array<String> = arrayOf(if (Build.VERSION.SDK_INT >= 29) "Documents/%" else "%/Documents/%")

    private fun readRows(resolver: android.content.ContentResolver, uri: Uri, selection: String?, selectionArgs: Array<String>?, items: JSONArray) {
        val columns = arrayOf(MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.MIME_TYPE)
        val order = "${MediaStore.MediaColumns.DATE_MODIFIED} DESC"
        val query = if (Build.VERSION.SDK_INT < 29 && uri == MediaStore.Files.getContentUri("external") && selection == null) {
            resolver.query(uri, columns, "${MediaStore.MediaColumns.DATA} LIKE ?", arrayOf("%/Download/%"), order)
        } else {
            resolver.query(uri, columns, selection, selectionArgs, order)
        }
        query?.use { cursor ->
            val nameIndex = cursor.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
            val sizeIndex = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE)
            val mimeIndex = cursor.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE)
            while (cursor.moveToNext() && items.length() < 50) {
                val name = if (nameIndex >= 0) cursor.getString(nameIndex) else null
                if (name.isNullOrBlank() || name.contains('/') || name.contains('\\') || name.contains("..")) continue
                items.put(
                    JSONObject()
                        .put("name", name.replace("\n", " ").take(80))
                        .put("size", if (sizeIndex >= 0) cursor.getLong(sizeIndex).coerceAtLeast(0) else 0)
                        .put("mime", ((if (mimeIndex >= 0) cursor.getString(mimeIndex) else null) ?: "application/octet-stream").take(80)),
                )
            }
        }
    }

    @android.annotation.SuppressLint("MissingPermission")
    private fun placeNow(precise: Boolean): String {
        val ctx = webView.context
        val fine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (precise && !fine) return fail("Precise location was denied.")
        if (!fine && !coarse) return fail("Location permission was denied.")
        val manager = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val provider = if (precise) {
            if (!manager.isProviderEnabled(LocationManager.GPS_PROVIDER)) return fail("Precise location is turned off.")
            LocationManager.GPS_PROVIDER
        } else if (manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            LocationManager.NETWORK_PROVIDER
        } else if (manager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            LocationManager.GPS_PROVIDER
        } else {
            return fail("Location is turned off.")
        }
        val current = awaitFix(manager, provider) ?: manager.getLastKnownLocation(provider) ?: return fail("Couldn't read the location.")
        val exact = precise && fine
        val lat = if (exact) roundTo(current.latitude, 6) else roundTo(current.latitude, 2)
        val lon = if (exact) roundTo(current.longitude, 6) else roundTo(current.longitude, 2)
        return JSONObject()
            .put("ok", true)
            .put("accuracy", if (exact) "precise" else "approximate")
            .put("lat", lat)
            .put("lon", lon)
            .put("meters", current.accuracy.toInt().coerceAtLeast(0))
            .toString()
    }

    @Suppress("DEPRECATION")
    private fun awaitFix(manager: LocationManager, provider: String): Location? {
        if (Build.VERSION.SDK_INT >= 30) {
            val gate = CountDownLatch(1)
            var found: Location? = null
            val signal = CancellationSignal()
            runCatching {
                manager.getCurrentLocation(provider, signal, { command -> webView.post(command) }) { place ->
                    found = place
                    gate.countDown()
                }
            }.onFailure { gate.countDown() }
            gate.await(8, TimeUnit.SECONDS)
            signal.cancel()
            return found
        }
        val gate = CountDownLatch(1)
        var found: Location? = null
        val listener = object : LocationListener {
            override fun onLocationChanged(place: Location) {
                found = place
                gate.countDown()
            }
        }
        runCatching { manager.requestSingleUpdate(provider, listener, Looper.getMainLooper()) }.onFailure { return null }
        gate.await(8, TimeUnit.SECONDS)
        runCatching { manager.removeUpdates(listener) }
        return found
    }

    private fun roundTo(value: Double, places: Int): Double {
        val scale = Math.pow(10.0, places.toDouble())
        return Math.round(value * scale) / scale
    }

    private fun jpegJson(uri: Uri): String {
        val resolver = webView.context.contentResolver
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return fail("Couldn't read that photo.")
        var sample = 1
        val edge = maxOf(bounds.outWidth, bounds.outHeight)
        while (edge / sample > 1024) sample *= 2
        val bitmap = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
        } ?: return fail("Couldn't read that photo.")
        try {
            var quality = 72
            var bytes: ByteArray
            do {
                val stream = ByteArrayOutputStream()
                bitmap.compress(Bitmap.CompressFormat.JPEG, quality, stream)
                bytes = stream.toByteArray()
                quality -= 10
            } while (bytes.size > 120_000 && quality >= 42)
            if (bytes.size > 150_000) return fail("That photo is too large for this phone.")
            val data = Base64.encodeToString(bytes, Base64.NO_WRAP)
            return JSONObject().put("ok", true).put("mime", "image/jpeg").put("data", data).toString()
        } finally {
            bitmap.recycle()
        }
    }

    @JavascriptInterface
    fun cancel(id: String) {
        if (!ID.matches(id)) return
        calls.remove(id)?.cancel()
    }

    @JavascriptInterface
    fun request(id: String, method: String, url: String, headersJson: String, bodyBase64: String) {
        if (!ID.matches(id)) return
        pool.execute {
            try {
                perform(id, method, url, headersJson, bodyBase64)
            } catch (error: Exception) {
                end(id, "The network request failed.")
            }
        }
    }

    private fun perform(id: String, method: String, url: String, headersJson: String, bodyBase64: String) {
        val verb = method.uppercase()
        if (verb != "GET" && verb != "POST") {
            end(id, "That request is not allowed.")
            return
        }
        val parsed = url.toHttpUrlOrNull()
        if (parsed == null || parsed.scheme != "https" || blocked(parsed.host)) {
            end(id, "That address is not allowed.")
            return
        }
        if (headersJson.length > 16_000) {
            end(id, "That request is too large for this phone.")
            return
        }
        val headers = runCatching {
            org.json.JSONObject(headersJson.ifBlank { "{}" })
        }.getOrElse {
            end(id, "That request is not allowed.")
            return
        }
        val bytes = if (bodyBase64.isBlank()) {
            ByteArray(0)
        } else {
            runCatching { Base64.decode(bodyBase64, Base64.DEFAULT) }.getOrElse {
                end(id, "That request is not allowed.")
                return
            }
        }
        if (bytes.size > 600_000) {
            end(id, "That upload is too large for this phone.")
            return
        }
        var contentType = "application/octet-stream"
        val builder = Request.Builder().url(parsed)
        val keys = headers.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val lower = key.lowercase()
            if (lower !in ALLOWED_HEADERS) continue
            val value = headers.optString(key)
            if (value.isBlank() || value.length > 4000) continue
            if (lower == "content-type") contentType = value
            builder.header(key, value)
        }
        if (verb == "POST") {
            builder.post(bytes.toRequestBody(contentType.toMediaTypeOrNull()))
        } else {
            builder.get()
        }
        val call = client.newCall(builder.build())
        calls[id] = call
        val response = try {
            call.execute()
        } catch (error: Exception) {
            calls.remove(id)
            if (!call.isCanceled()) end(id, "The network request failed.")
            return
        }
        response.use {
            val ctype = it.header("Content-Type") ?: "application/octet-stream"
            val head = org.json.JSONObject().put("content-type", ctype).toString()
            emit("window.__kilnHead&&window.__kilnHead(${js(id)},${it.code},${js(b64(head))})")
            val source = it.body?.byteStream()
            if (source == null) {
                calls.remove(id)
                end(id, "")
                return
            }
            val buf = ByteArray(8192)
            var total = 0
            source.use { input ->
                while (true) {
                    if (call.isCanceled()) return
                    val n = input.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > 4_000_000) {
                        call.cancel()
                        calls.remove(id)
                        end(id, "That response was too large for this phone.")
                        return
                    }
                    val slice = buf.copyOf(n)
                    val payload = Base64.encodeToString(slice, Base64.NO_WRAP)
                    emit("window.__kilnChunk&&window.__kilnChunk(${js(id)},${js(payload)})")
                }
            }
            calls.remove(id)
            end(id, "")
        }
    }

    private fun end(id: String, message: String) {
        calls.remove(id)
        val encoded = if (message.isEmpty()) "" else b64(message)
        emit("window.__kilnEnd&&window.__kilnEnd(${js(id)},${js(encoded)})")
    }

    private fun emit(script: String) {
        webView.post {
            runCatching { webView.evaluateJavascript(script, null) }
        }
    }

    private fun blocked(host: String): Boolean {
        val name = host.lowercase().trim().removePrefix("[").removeSuffix("]")
        if (name.isBlank() || name == "localhost" || name.endsWith(".local") || name.endsWith(".internal")) return true
        if (name in KNOWN) return false
        if (name == "0.0.0.0" || name == "::1" || name == "::") return true
        val literal = name.matches(IPV4) || name.contains(":")
        val address = if (literal) {
            runCatching { InetAddress.getByName(name) }.getOrNull() ?: return true
        } else {
            runCatching { InetAddress.getByName(name) }.getOrNull() ?: return true
        }
        return address.isAnyLocalAddress || address.isLoopbackAddress || address.isLinkLocalAddress || address.isSiteLocalAddress
    }

    private fun b64(value: String): String = Base64.encodeToString(value.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)

    private fun js(value: String): String = "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"

    companion object {
        private val ID = Regex("^[A-Za-z0-9]{6,40}$")
        private val FILE_ID = Regex("^[A-Za-z0-9-]{8,80}$")
        private val IPV4 = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")
        private val ALLOWED_HEADERS = setOf(
            "authorization",
            "content-type",
            "accept",
            "x-api-key",
            "anthropic-version",
            "x-goog-api-key",
            "model",
            "http-referer",
            "x-title",
            "x-rapidapi-key",
            "x-rapidapi-host",
            "xi-api-key",
        )
        private val KNOWN = setOf(
            unveil("xNXMi8rVwMvEzIvGysg="),
            unveil("xNXMi8TL0c3XytXMxovGysg="),
            unveil("wsDLwNfE0czTwMnEy8LQxMLAi8LKysLJwMTVzNaLxsrI"),
            unveil("xNXMi8LXytSLxsrI"),
            unveil("xNXMi8HAwNXWwMDOi8bKyA=="),
            unveil("xNXMi92LxMw="),
            unveil("xNXMi8jM1tHXxMmLxMw="),
            unveil("ytXAy9fK0NHA14vEzA=="),
            unveil("xNXMi8DJwNPAy8nEx9aLzMo="),
            unveil("xNXMi8PM1s2LxNDBzMo="),
            unveil("xNXMi8TVzMPci8bKyA=="),
            unveil("1cnE0cPK18iL18TVzMHE1cyLxsrI"),
            unveil("wsrKwsnAiNHXxMvWycTRwJSL1YvXxNXMwcTVzIvGysg="),
            unveil("0srXwdbE1czTlIvVi9fE1czBxNXMi8bKyA=="),
        )
    }

    private class ShareWrite(
        val file: File,
        val stream: FileOutputStream,
        val mime: String,
        val name: String,
        val mode: String,
        var size: Long = 0,
    )
}
