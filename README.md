# ziq

A self-hosted audio library for a household: paste a YouTube link (a video or a whole playlist) and the server stores the audio, then streams it to an installable web app on your phone or computer.

## Why

I wanted my music and podcasts on my own disk, playable offline, without an account on a streaming service. A small Express server around yt-dlp and ffmpeg, with a no-build PWA front-end, does the job and fits on any machine.

## Demo

![ziq: per-person sign-in screen of the PWA](docs/screenshot.png)

## Stack

Node.js 20+, Express 4, @libsql/client (local SQLite or remote Turso), vanilla JS PWA with a service worker, yt-dlp, ffmpeg, Docker, GitHub Actions (lint + 64 tests).

## Run it

Requires Node.js 20.12+, [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases) and ffmpeg on your PATH.

```bash
git clone https://github.com/lucasquinty/ziq && cd ziq
npm install
npm start   # then open http://localhost:3100
```

## Results and limitations

**What works**
- Single videos and full playlists. Audio is stored as the original stream (about 3.8 MB for 4 minutes) or as MP3, de-duplicated on disk: two users who own the same video share one file.
- Streaming with HTTP Range requests, offline playback through the service worker, per-user libraries, playlists, favourites and podcasts.
- Downloads run in a sequential in-memory queue. 64 `node:test` tests and ESLint run in CI, and there is a Docker image.
- Security basics: the server listens on 127.0.0.1 by default, a password is required before exposing it on the network, a strict CSP is set, and DNS rebinding is blocked.

**What does not work**
- There is one password for the whole household. After login, each person just says who they are, without a credential of their own, so libraries are separated but not protected from each other.
- The job queue lives in memory: a restart loses queued downloads.
- The app depends on yt-dlp keeping up with YouTube changes. Spotify import only reads public or shared playlists.
- Quiet tracks are not normalised on iOS, because Web Audio is restricted while the screen is locked.

**What I would do differently**
- Add per-user credentials on top of the existing server-side sessions, and keep the job queue in a SQLite table from day one.

Detailed French documentation (configuration, API, security notes): [docs/GUIDE-fr.md](docs/GUIDE-fr.md).

For personal use only: respect YouTube's terms of service and the rights of content owners.
