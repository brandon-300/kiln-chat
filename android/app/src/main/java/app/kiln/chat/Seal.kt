package app.kiln.chat

import android.util.Base64

internal fun unveil(packed: String): String {
    val raw = Base64.decode(packed, Base64.NO_WRAP)
    for (index in raw.indices) {
        raw[index] = (raw[index].toInt() xor 0xA5).toByte()
    }
    return String(raw, Charsets.UTF_8)
}
