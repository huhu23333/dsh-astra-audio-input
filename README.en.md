# Astra audio input for DeepSeek Harness

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)

Send original audio alongside text and images to GPT-6.3 Astra in the DeepSeek Harness (DSH) Web composer. Ask about changes in pitch, compare recordings, or attach an image of a score alongside a performance. Astra can also listen to its own renders with `read_audio`. No transcription service or microphone is required.

## Agent listening (0.2.0 and later)

Select `gpt-6.3-astra` in a writable local workspace. Ask Astra to listen to a render and compare it with a previous version. The tool attaches audio to the next model request and returns file names, ranges, sizes and snapshot paths.

```json
{ "file_path": "output/song.wav", "start_seconds": 30, "duration_seconds": 15 }
```

- Omit both times for a whole file. Relative paths use the session's working directory. All paths must resolve inside the workspace.
- Use `file_paths` for up to eight paths sharing a time range, or `files` for separate ranges using objects like the example. Choose exactly one input form.
- Full WAV and MP3 files pass through directly. Excerpts, FLAC, AAC, Opus and additional supported formats on Chat routes use FFmpeg on the host PATH to produce 44.1 kHz stereo PCM WAV. Defaults are 100 MiB per source (`maxSourceBytes`) and 600 seconds per explicit duration (`maxClipSeconds`). The entire payload must still fit `maxBytes`. Use short excerpts for long recordings.

## Workspace snapshots

The tool saves the audio actually sent, including just the selected excerpt when clipping, to `.dsh/astra-audio/<SHA-256>.<format>` under the workspace root and to DSH attachment storage. Identical bytes and format reuse a snapshot. Renaming, replacing or deleting a source leaves earlier audio intact. Call the tool again to hear an updated render. Marked manual uploads also get a best-effort mirror when sent. In read-only mode the tool refuses writes and uploads continue via DSH storage.

Replay checks the length and digest before using a snapshot and falls back to the DSH attachment if necessary. After budget eviction or context compaction, use the returned snapshot path to listen again. Provider prompt cache hits cannot be guaranteed. Snapshots contain actual audio, are shared across sessions in the workspace and do not expire. A local Git ignore rule is created in the cache directory. Remove it with its contents when old versions are no longer needed. DSH retains its attachments separately.

## Install

Configure an audio-capable `gpt-6.3-astra` route in DSH. The plugin uses the selected provider and needs no separate key or build step. Tested with DSH `0.2.1-rc.3` and pi-ai `1.3.0`.

For `read_audio`, install this checkout with `dsh plugin --profile web add .` or install the local 0.2.0 package. Ensure `dsh` and `pnpm` are on your PATH. Check the version when installing from npm. Version 0.1.0 only supports manual uploads.

```sh
dsh plugin --profile web add dsh-astra-audio-input
```

Alternatively, install the tagged GitHub release.

```sh
dsh plugin --profile web add github:huhu23333/dsh-astra-audio-input#v0.1.0
```

For local development, clone or extract the project and run the following from its root.

```sh
dsh plugin --profile web add .
```

Alternatively, install the absolute path to the project directory in the DSH plugin manager. Keep the directory in place for a linked install. Installation applies to every session in that profile. Use the plugin manager to disable or remove the plugin.

## Try it

1. Select `gpt-6.3-astra` in a regular Web session and click the waveform button on the left of the composer.
2. Pick one or more audio files. Wait for uploads to finish. Add images if desired.
3. Send a question. For a quick check, use the [2.17-second synthetic sample](astra-check.wav) and the following prompt.

> How many notes do you hear? Describe the pitch changes and tell me which note lasts the longest. Answer by listening without file analysis tools.

<details>
<summary>Expected result</summary>

Three notes. The pitch rises and then falls. The frequencies are 440 Hz, 880 Hz, and 330 Hz. The third note is longest.

</details>

The waveform picker adds `.astra` to the uploaded copy only. You can also name a copy `demo.astra.wav` and use the standard Web file picker. Unmarked files, pasted paths, and `@` references keep DSH's usual behavior. The plugin adds audio blocks only for the exact model ID above.

## Formats and limits

| pi-ai protocol | Audio formats | Fields sent in an `input_audio` part |
| --- | --- | --- |
| OpenAI Responses | WAV, MP3, M4A, WebM, Ogg | `audio_url` containing an inline data URL |
| OpenAI Chat Completions | WAV, MP3 | `input_audio.format` and `input_audio.data` |

- Gateway support varies. Start with the short WAV sample when troubleshooting. The plugin checks container headers only. Use playable audio-only files. Live calls and audio output are outside the scope of this release.
- The default **20 MiB** limit counts original bytes across the entire request, including audio in history. Adjust `config.maxBytes` on the `astra-audio-input` entry to change it. Base64 increases the request size, and DSH's context estimate may undercount audio.
- The latest user message takes priority. Invalid, oversized, or unreadable audio in that message stops the request. Older unavailable clips are marked as omitted. Title and compaction requests exclude audio. Attach the recording again if compaction removes it from context.

## Privacy and compatibility

Picking a file uploads it to DSH attachment storage. Sending the message shares the original audio with your Astra provider. Marked clips in context may be sent again during retries, subsequent turns, tool follow-ups, or after switching to another provider serving the same model ID. Check the provider before using sensitive recordings and consider a separate session.

The plugin matches durable user attachments to DSH file descriptions by message ID and block position. It adds audio at pi-ai's `onPayload` stage and restores the adapter method on unload. It relies on internal DSH methods including `registration`, `streamWithSnapshot`, `modelDirectories`, and draft operations. After upgrading DSH, rerun the checks in [Contributing](CONTRIBUTING.md).

This community plugin is distributed under the [MIT license](LICENSE).
