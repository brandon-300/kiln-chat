package app.kiln.chat

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.MediaStore
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.security.MessageDigest

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private lateinit var bridge: KilnBridge
    private var pendingPermission: PermissionRequest? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null
    private var backBusy = false
    private var lastExit = 0L
    private val micPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = pendingPermission
        pendingPermission = null
        if (request == null) return@registerForActivityResult
        if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
    }
    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            if (!openCamera()) launchPicker(null)
        } else {
            finishFile(null)
        }
    }
    private val cameraShot = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val uri = cameraUri
        cameraUri = null
        if (result.resultCode == Activity.RESULT_OK && uri != null) finishFile(arrayOf(uri)) else finishFile(null)
    }
    private var pendingSave: File? = null
    private var permitDone: ((Boolean) -> Unit)? = null
    private var locationId: String? = null
    private var locationPrecise = false
    private var toolId: String? = null
    private var toolShot: Uri? = null
    private val toolPerms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        val done = permitDone
        permitDone = null
        done?.invoke(result.values.all { it })
    }
    private val locationPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val id = locationId
        val precise = locationPrecise
        locationId = null
        if (id == null) return@registerForActivityResult
        if (!granted) bridge.replyError(id, "Location permission was denied.") else bridge.locate(id, precise)
    }
    private val toolCameraPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val id = toolId
        if (id == null) return@registerForActivityResult
        if (!granted) {
            toolId = null
            bridge.replyError(id, "Camera permission was denied.")
            return@registerForActivityResult
        }
        if (!openToolCamera()) {
            toolId = null
            bridge.replyError(id, "The camera is not available.")
        }
    }
    private val toolShotResult = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val id = toolId
        val uri = toolShot
        toolId = null
        toolShot = null
        if (id == null) return@registerForActivityResult
        if (result.resultCode == Activity.RESULT_OK && uri != null) bridge.readImage(id, uri) else bridge.replyError(id, "The photo was cancelled.")
    }
    private val toolPickResult = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val id = toolId
        toolId = null
        if (id == null) return@registerForActivityResult
        val uri = result.data?.data
        if (result.resultCode == Activity.RESULT_OK && uri != null) bridge.readImage(id, uri) else bridge.replyError(id, "The photo was cancelled.")
    }
    private val picker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        finishFile(chosenUris(result.resultCode, result.data))
    }
    private val createDoc = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val src = pendingSave
        pendingSave = null
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || src == null || uri == null) return@registerForActivityResult
        runCatching {
            contentResolver.openOutputStream(uri)?.use { out -> src.inputStream().use { input -> input.copyTo(out) } }
        }
        runCatching { src.delete() }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!trusted()) {
            finish()
            return
        }
        WebView.setWebContentsDebuggingEnabled(false)
        val loader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        webView = WebView(this)
        setContentView(webView)
        bridge = KilnBridge(webView)
        bridge.onFile = { mode, file, mime, name -> handoff(mode, file, mime, name) }
        bridge.onPermit = permit@{ perms, done ->
            val known = setOf(
                Manifest.permission.READ_EXTERNAL_STORAGE,
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.CAMERA,
            )
            if (perms.isEmpty() || perms.any { it !in known }) {
                done(false)
                return@permit
            }
            if (perms.all { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }) {
                done(true)
                return@permit
            }
            permitDone = done
            toolPerms.launch(perms)
        }
        bridge.onCapture = capture@{ id, camera ->
            if (toolId != null) {
                bridge.replyError(id, "Another photo request is already open.")
                return@capture
            }
            toolId = id
            if (!camera) {
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                }
                runCatching { toolPickResult.launch(intent) }.onFailure {
                    toolId = null
                    bridge.replyError(id, "The photo picker is not available.")
                }
                return@capture
            }
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                if (!openToolCamera()) {
                    toolId = null
                    bridge.replyError(id, "The camera is not available.")
                }
            } else {
                toolCameraPerm.launch(Manifest.permission.CAMERA)
            }
        }
        bridge.onLocation = { id, precise ->
            val perm = if (precise) Manifest.permission.ACCESS_FINE_LOCATION else Manifest.permission.ACCESS_COARSE_LOCATION
            val granted = ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED
            if (granted) bridge.locate(id, precise)
            else {
                locationId = id
                locationPrecise = precise
                locationPerm.launch(perm)
            }
        }
        webView.setBackgroundColor(0xFF0F0E0C.toInt())
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
        }
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            allowFileAccess = false
            allowContentAccess = true
            setSupportMultipleWindows(false)
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = false
            textZoom = 100
        }
        webView.addJavascriptInterface(bridge, "KilnNative")
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                if (!request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                    request.deny()
                    return
                }
                if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } else {
                    pendingPermission = request
                    micPermission.launch(Manifest.permission.RECORD_AUDIO)
                }
            }

            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?,
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                val capture = params?.isCaptureEnabled == true
                val accept = params?.acceptTypes?.joinToString(" ").orEmpty()
                if (capture && (accept.isBlank() || accept.contains("image"))) {
                    val allowed = ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                    if (!allowed) {
                        cameraPermission.launch(Manifest.permission.CAMERA)
                        return true
                    }
                    if (openCamera()) return true
                }
                launchPicker(params)
                return true
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val uri = request.url ?: return null
                if (uri.scheme != "https" || uri.host != "appassets.androidplatform.net") return null
                val raw = uri.path ?: "/"
                val mapped = when {
                    raw == "/" || raw == "/index.html" -> "/assets/index.html"
                    raw.startsWith("/assets/") -> raw
                    else -> "/assets$raw"
                }
                return loader.shouldInterceptRequest(uri.buildUpon().path(mapped).build())
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url ?: return true
                if (url.host == "appassets.androidplatform.net") return false
                if (request.hasGesture() && url.scheme == "https") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                }
                return true
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!this@MainActivity::webView.isInitialized) return
                if (keyboardOpen()) {
                    hideKeyboard()
                    return
                }
                if (backBusy) return
                backBusy = true
                webView.evaluateJavascript("(function(){try{return !!(window.__kilnBack&&window.__kilnBack())}catch(e){return false}})()") { result ->
                    backBusy = false
                    if (result == "true") return@evaluateJavascript
                    val now = SystemClock.elapsedRealtime()
                    if (now - lastExit < 1600L) finish() else {
                        lastExit = now
                        Toast.makeText(this@MainActivity, "Press back again to leave", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        })
        if (savedInstanceState == null) {
            val prefs = getPreferences(MODE_PRIVATE)
            if (prefs.getInt("shell", 0) != 11) {
                webView.clearCache(true)
                prefs.edit().putInt("shell", 11).apply()
            }
            webView.loadUrl("https://appassets.androidplatform.net/")
        } else {
            webView.restoreState(savedInstanceState)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            webView.clearCache(false)
        }
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onDestroy() {
        finishFile(null)
        if (this::bridge.isInitialized) bridge.shutdown()
        webView.apply {
            stopLoading()
            webChromeClient = null
            removeAllViews()
            destroy()
        }
        super.onDestroy()
    }

    private fun keyboardOpen(): Boolean {
        if (!this::webView.isInitialized) return false
        val insets = ViewCompat.getRootWindowInsets(webView) ?: return false
        return insets.isVisible(WindowInsetsCompat.Type.ime())
    }

    private fun hideKeyboard() {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(webView.windowToken, 0)
        webView.clearFocus()
    }

    private fun handoff(mode: String, file: File, mime: String, name: String) {
        if (!file.exists() || file.length() <= 0L) return
        if (mode == "save") {
            pendingSave = file
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mime
                putExtra(Intent.EXTRA_TITLE, name)
            }
            runCatching { createDoc.launch(intent) }.onFailure { shareSheet(file, mime, name) }
            return
        }
        shareSheet(file, mime, name)
    }

    private fun shareSheet(file: File, mime: String, name: String) {
        val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newRawUri(name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(send, "Share")
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        runCatching { startActivity(chooser) }
    }

    private fun finishFile(uris: Array<Uri>?) {
        val callback = fileCallback
        fileCallback = null
        callback?.onReceiveValue(uris)
    }

    private fun openToolCamera(): Boolean {
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
        val uri = runCatching { createTempImageUri() }.getOrNull() ?: return false
        if (intent.resolveActivity(packageManager) == null) return false
        toolShot = uri
        intent.putExtra(MediaStore.EXTRA_OUTPUT, uri)
        intent.clipData = ClipData.newUri(contentResolver, "photo", uri)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        val resolved = packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        for (info in resolved) {
            grantUriPermission(info.activityInfo.packageName, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        }
        return runCatching {
            toolShotResult.launch(intent)
            true
        }.getOrElse {
            toolShot = null
            false
        }
    }

    private fun openCamera(): Boolean {
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
        val uri = runCatching { createTempImageUri() }.getOrNull() ?: return false
        if (intent.resolveActivity(packageManager) == null) return false
        cameraUri = uri
        intent.putExtra(MediaStore.EXTRA_OUTPUT, uri)
        intent.clipData = ClipData.newUri(contentResolver, "photo", uri)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        val resolved = packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        for (info in resolved) {
            grantUriPermission(
                info.activityInfo.packageName,
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        }
        return runCatching {
            cameraShot.launch(intent)
            true
        }.getOrElse {
            cameraUri = null
            false
        }
    }

    private fun launchPicker(params: WebChromeClient.FileChooserParams?) {
        val accept = params?.acceptTypes?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
        val openAny = accept.isEmpty() || accept.any { it == "*/*" || it == "*" }
        val intent = if (openAny) {
            Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        } else {
            runCatching { params?.createIntent() }.getOrNull() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = accept.first()
                if (accept.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, accept.toTypedArray())
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
            }
        }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        runCatching { picker.launch(intent) }.onFailure { finishFile(null) }
    }

    private fun chosenUris(resultCode: Int, data: Intent?): Array<Uri>? {
        if (resultCode != Activity.RESULT_OK || data == null) return null
        val parsed = WebChromeClient.FileChooserParams.parseResult(resultCode, data)
        if (parsed != null && parsed.isNotEmpty()) return parsed
        val clip = data.clipData
        if (clip != null && clip.itemCount > 0) {
            return Array(clip.itemCount) { index -> clip.getItemAt(index).uri }
        }
        return data.data?.let { arrayOf(it) }
    }

    private fun createTempImageUri(): Uri {
        val dir = File(cacheDir, "camera").apply { mkdirs() }
        val cutoff = System.currentTimeMillis() - 60_000
        dir.listFiles()?.forEach { file -> if (file.lastModified() < cutoff) file.delete() }
        val file = File(dir, "shot-${System.currentTimeMillis()}.jpg")
        file.createNewFile()
        return FileProvider.getUriForFile(this, "$packageName.files", file)
    }

    private fun trusted(): Boolean {
        return runCatching {
            val expected = unveil(PIN).toByteArray(Charsets.UTF_8)
            val digest = MessageDigest.getInstance("SHA-256")
            signatures().any { sign ->
                val got = digest.digest(sign.toByteArray()).joinToString("") { byte ->
                    "%02x".format(byte.toInt() and 0xff)
                }.toByteArray(Charsets.UTF_8)
                MessageDigest.isEqual(got, expected)
            }
        }.getOrDefault(false)
    }

    private fun signatures(): List<android.content.pm.Signature> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val info = packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            val signing = info.signingInfo ?: return emptyList()
            val found = ArrayList<android.content.pm.Signature>()
            signing.apkContentsSigners?.let { found.addAll(it) }
            signing.signingCertificateHistory?.let { found.addAll(it) }
            return found
        }
        @Suppress("DEPRECATION")
        val info = packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNATURES)
        @Suppress("DEPRECATION")
        return info.signatures?.toList() ?: emptyList()
    }

    companion object {
        private const val PIN = "k5LGlJTBlJOXwMSWlJOWncDAkpDAw8bAkpeWw5OWnZGWnJDAwMCQx5SWx8DEnZzHl5zDw8PBlZLGxMTBkZSWlw=="
    }
}
