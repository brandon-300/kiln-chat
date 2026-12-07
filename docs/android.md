# Android app

Kiln for the phone is an APK, not a store listing. It is a single WebView plus a small network bridge. There is no extra background service, and the app does not request a large memory heap.

The bridge only sends HTTPS requests, refuses private network addresses, and stops a response at 4 MB. Chat text is streamed in small pieces instead of being held all at once. That is so a phone like the Infinix Hot 50i (Helio G81, about 4 GB of RAM, 720p) is not pushed into a reboot.

## Install

1. Download [Kiln.apk](https://github.com/brandon-300/kiln-chat/releases/download/v1.1.3/Kiln.apk).
2. Open the file in the Files or Downloads app.
3. If Android asks, allow this install. Install over the existing Kiln app. The build is signed so the phone can update it later with the same signature.
4. Open Kiln. Paste a key, tap Test key, and it is saved only if the check succeeds. Keys stay on the phone. RapidAPI.com and Apify.com have their own sections and use the same check.

Chats, models, and settings slide in instead of popping onto the screen.

The speaker under a reply reads it with the voice provider selected in Settings, including Fish Audio.

The plus button attaches a photo from the camera or gallery, or a text file or PDF. The file shows in the message box right away, so you can write with it, remove it, or add another. Photos are scaled down on the phone before they are sent, and only the latest photos stay in the request so a long chat does not grow into a large upload. The model has to accept images. A text-only model still receives the file name.

Back closes the open menu or returns from a conversation to the start screen. On the start screen, press back again to leave Kiln. The keyboard closes first if it is open.

Keys and chats are stored in the app's private storage. Uninstalling Kiln deletes them.
