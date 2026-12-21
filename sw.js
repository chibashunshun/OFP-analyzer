/* ============================================================================
 * OFP Performance Analyzer — Offline-First Service Worker (PWA)
 * ============================================================================
 * - すべてのアプリ資産を端末内 Cache Storage へ事前キャッシュします。
 * - 機内モード・完全オフラインでもホーム画面アイコンから即座に起動可能です。
 * - ユーザーが読み込む OFP PDF データはメモリ内処理のみで、一切ネットワーク通信しません。
 */
"use strict";

const CACHE_VERSION = "ofp-analyzer-pwa-v1.0.0";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png",
  "./icon.svg"
];

// 任意配置のローカル PDF.js があれば併せてキャッシュ（存在しなくてもインストール成功）
const OPTIONAL_ASSETS = [
  "./pdf.min.js",
  "./pdf.worker.min.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    await cache.addAll(CORE_ASSETS);
    for (const opt of OPTIONAL_ASSETS) {
      try {
        const resp = await fetch(opt, { cache: "no-store" });
        if (resp && resp.ok) await cache.put(opt, resp);
      } catch (_) {
        // Optional file not present; ignore
      }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith("ofp-analyzer-pwa-") && k !== CACHE_VERSION)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // 同一オリジンのアプリ資産のみ Cache-First で処理
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);

    // 1) まずはキャッシュから即座に返却（機内モード・オフライン最優先）
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) {
      // オンライン時はバックグラウンドで最新化を試みる (Stale-While-Revalidate)
      event.waitUntil((async () => {
        try {
          const fresh = await fetch(req, { cache: "no-cache" });
          if (fresh && fresh.ok && fresh.type === "basic") {
            await cache.put(req, fresh.clone());
          }
        } catch (_) {
          // Offline: silently keep cached version
        }
      })());
      return cached;
    }

    // 2) キャッシュ未ヒット時はネットワーク取得を試み、成功すればキャッシュ
    try {
      const resp = await fetch(req);
      if (resp && resp.ok && resp.type === "basic") {
        await cache.put(req, resp.clone());
      }
      return resp;
    } catch (_) {
      // ナビゲーションリクエストのオフラインフォールバック
      if (req.mode === "navigate") {
        const fallback = await cache.match("./index.html");
        if (fallback) return fallback;
      }
      return new Response("Offline - キャッシュにファイルがありません。", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (data.type === "GET_CACHE_STATUS") {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_VERSION);
      const keys = await cache.keys();
      const reply = {
        type: "CACHE_STATUS",
        version: CACHE_VERSION,
        count: keys.length,
        ready: keys.length >= 2
      };
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage(reply);
      } else if (event.source) {
        event.source.postMessage(reply);
      }
    })());
  } else if (data.type === "REFRESH_CACHE") {
    event.waitUntil((async () => {
      try {
        const cache = await caches.open(CACHE_VERSION);
        for (const asset of CORE_ASSETS) {
          const resp = await fetch(asset, { cache: "reload" });
          if (resp && resp.ok) await cache.put(asset, resp);
        }
        const reply = { type: "REFRESH_RESULT", ok: true, version: CACHE_VERSION };
        if (event.ports && event.ports[0]) event.ports[0].postMessage(reply);
      } catch (err) {
        const reply = { type: "REFRESH_RESULT", ok: false, error: String(err) };
        if (event.ports && event.ports[0]) event.ports[0].postMessage(reply);
      }
    })());
  }
});
