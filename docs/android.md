# Android app

Kiln for the phone is an APK, not a store listing. It is a single WebView plus a small network bridge. There is no extra background service, and the app does not request a large memory heap.

The bridge only sends HTTPS requests, refuses private network addresses, and stops a response at 4 MB. Chat text is streamed in small pieces instead of being held all at once. That is so a phone like the Infinix Hot 50i (Helio G81, about 4 GB of RAM, 720p) is not pushed into a reboot.

## Install

1. Download [Kiln.apk](https://github.com/brandon-300/kiln-chat/releases/download/v1.1.8/Kiln.apk).
2. Open the file in the Files or Downloads app.
3. If Android asks, allow this install. Install over the existing Kiln app. The build is signed so the phone can update it later with the same signature.
4. Open Kiln. Paste a key, tap Test key, and it is saved only if the check succeeds. Keys stay on the phone. RapidAPI.com and Apify.com have their own sections and use the same check.

Chats, models, and settings slide in instead of popping onto the screen.

The speaker under a reply reads it with the voice provider selected in Settings, including Fish Audio.

The plus button attaches a photo, a video, a zip, or a text file such as HTML or JavaScript. It shows in the message box right away. Tap a sent photo, video, or file to open it. Download saves it on the phone. Share hands it to another app. Photos are scaled down before they are sent. A video or zip stays on the phone and is not uploaded with the chat. The model has to accept images. A text-only model still receives the file name and any text inside.

Back closes the open menu or returns from a conversation to the start screen. On the start screen, press back again to leave Kiln. The keyboard closes first if it is open.

Keys and chats are stored in the app's private storage. Uninstalling Kiln deletes them.

Settings has a Device tools switch. When it is on, a model that supports tools can ask for the phone model and battery, the clipboard text, names in Downloads and Documents, one photo, or the current location. Kiln shows the request and runs it only after Allow. The result is returned to the chat immediately. Deny, or Back, cancels it. Gemini keeps the signature from each request so the next reply can use the result. The model does not get contacts, messages, a shell, or background location. Turn the switch off to stop offering the tools. A short list of recent allows and denials stays on the phone.

The release build is obfuscated. The phone code is renamed and shrunk, and the chat script shipped inside the app hides its text. That does not change how Kiln works. A copy of the APK signed with a different key will not open.
